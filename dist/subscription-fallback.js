import { emailKey } from "./settings.js";
const integrationIDs = { codex: "openai", go: "opencode-go" };
const goPaths = new Set([
    "/inference/go/v1/chat/completions",
    "/inference/go/v1/messages",
    "/inference/go/openai/v1/chat/completions",
    "/inference/go/openai/v1/responses",
    "/inference/go/anthropic/v1/messages",
]);
const codexPath = "/backend-api/codex/responses";
const limits = new Set(["usage_limit_reached", "rate_limit_exceeded", "insufficient_quota"]);
const retryErrors = new Set(["provider.rate-limit", "provider.quota", "provider.chatgpt-limit", "provider.chatgpt-workspace-limit"]);
function providerFor(event) {
    if (event.kind !== "primary" || event.request.method !== "POST")
        return;
    const url = new URL(event.request.url);
    if (url.username || url.password || url.search)
        return;
    if (event.model.providerID === integrationIDs.go && url.origin === "https://opencode.ai" && goPaths.has(url.pathname)) {
        return "go";
    }
    if (event.model.providerID === integrationIDs.codex && url.origin === "https://chatgpt.com"
        && url.pathname === codexPath) {
        return "codex";
    }
}
export async function accountDirectory(integrations, provider) {
    const { data } = await integrations.get({ integrationID: integrationIDs[provider] });
    const methods = provider === "codex" ? "oauth" : "key";
    const matching = new Map();
    const migrationLabels = [];
    for (const connection of data.connections) {
        if (connection.type !== "credential" || connection.status?.status === "needs_auth"
            || (connection.method !== undefined && connection.method !== methods)
            || typeof connection.label !== "string")
            continue;
        migrationLabels.push(connection.label);
        let email;
        try {
            email = emailKey(connection.label);
        }
        catch {
            continue;
        }
        const group = matching.get(email) ?? [];
        group.push(connection);
        matching.set(email, group);
    }
    const byEmail = new Map();
    for (const [email, connections] of matching) {
        if (connections.length === 1)
            byEmail.set(email, connections[0]);
    }
    return { byEmail, migrationLabels };
}
function codexAccount(credential) {
    let id = credential.metadata?.accountId ?? credential.metadata?.accountID;
    try {
        const payload = credential.access.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
        id = JSON.parse(atob(payload))["https://api.openai.com/auth"]?.chatgpt_account_id ?? id;
    }
    catch {
        // Older OpenCode credentials can carry the workspace ID only in metadata.
    }
    return typeof id === "string" && /^[a-zA-Z0-9_-]+$/.test(id) ? id : undefined;
}
function retryDelay(response, now) {
    const value = response.headers.get("retry-after");
    if (!value)
        return 30_000;
    const delay = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - now;
    // The next native attempt may run after the full Retry-After delay.
    return Number.isFinite(delay) ? Math.max(delay, 0) + 30_000 : 30_000;
}
export function createSubscriptionRouter(settings, integrations) {
    const cooldowns = new Map();
    const selections = new WeakMap();
    const attempts = new Map();
    async function resolve(provider, connection) {
        const credential = await integrations.connection.resolve(connection).catch(() => undefined);
        if (!credential)
            return;
        let token;
        let account;
        if (provider === "go" && credential.type === "key") {
            token = credential.key;
        }
        else if (provider === "codex" && credential.type === "oauth"
            && (credential.methodID === "chatgpt-browser" || credential.methodID === "chatgpt-headless")
            && Number.isFinite(credential.expires) && credential.expires > Date.now()) {
            account = codexAccount(credential);
            if (!account)
                return;
            token = credential.access;
        }
        else {
            return;
        }
        if (typeof token !== "string" || !/^[\x21-\x7e]+$/.test(token))
            return;
        return { authorization: `Bearer ${token}`, account };
    }
    async function select(provider, model) {
        const order = await settings.get(provider).catch(() => []);
        if (!order.length)
            return;
        const accounts = await accountDirectory(integrations, provider).catch(() => undefined);
        if (!accounts)
            return;
        for (const [key, until] of cooldowns) {
            if (until <= Date.now())
                cooldowns.delete(key);
        }
        const pool = provider === "codex" && model.id.endsWith("-spark") ? "spark" : "default";
        for (const email of order) {
            const connection = accounts.byEmail.get(emailKey(email));
            if (!connection)
                continue;
            const credential = await resolve(provider, connection);
            if (!credential)
                continue;
            const bucket = `${provider}:${pool}:${credential.account ?? connection.id}`;
            if (!cooldowns.has(bucket))
                return { bucket, ...credential };
        }
    }
    function cool(bucket, until) {
        cooldowns.set(bucket, Math.max(until, cooldowns.get(bucket) ?? 0));
    }
    function matchingAttempt(event) {
        const attempt = attempts.get(event.sessionID);
        if (attempt && attempt.agent === event.agent && attempt.expires > Date.now()
            && attempt.model.providerID === event.model.providerID && attempt.model.id === event.model.id
            && (attempt.model.variant ?? "default") === (event.model.variant ?? "default"))
            return attempt;
    }
    function websocketFrame(frame) {
        try {
            return JSON.parse(frame) ?? {};
        }
        catch {
            return {};
        }
    }
    return {
        async ready(provider, order, byEmail) {
            if (order.length < 2)
                return false;
            const accounts = byEmail ?? (await accountDirectory(integrations, provider).catch(() => undefined))?.byEmail;
            if (!accounts)
                return false;
            const distinct = new Set();
            for (const email of order) {
                const connection = accounts.get(emailKey(email));
                if (!connection)
                    return false;
                const credential = await resolve(provider, connection);
                if (!credential)
                    return false;
                distinct.add(credential.account ?? connection.id);
            }
            return distinct.size >= 2;
        },
        async request(event) {
            const provider = providerFor(event);
            if (!provider || !event.request.headers.get("authorization")?.startsWith("Bearer "))
                return;
            const selected = await select(provider, event.model);
            if (!selected)
                return;
            event.request.headers.set("authorization", selected.authorization);
            if (selected.account)
                event.request.headers.set("chatgpt-account-id", selected.account);
            selections.set(event.request, selected);
        },
        response(event) {
            const selection = selections.get(event.request);
            selections.delete(event.request);
            if (!selection || !providerFor(event) || event.response.status !== 429
                || event.request.headers.get("authorization") !== selection.authorization)
                return;
            const now = Date.now();
            cool(selection.bucket, now + retryDelay(event.response, now));
        },
        async handshake(event) {
            if (event.model.providerID !== integrationIDs.codex || event.kind !== "primary")
                return;
            const url = new URL(event.url);
            if (url.origin !== "wss://chatgpt.com" || url.pathname !== codexPath || url.username || url.password || url.search)
                return;
            for (const [id, attempt] of attempts) {
                if (attempt.expires <= Date.now())
                    attempts.delete(id);
            }
            const prior = attempts.get(event.sessionID);
            if (prior) {
                prior.stage = "ambiguous";
                return;
            }
            const attempt = { agent: event.agent, model: event.model, stage: "handshake", expires: Date.now() + 600_000 };
            attempts.set(event.sessionID, attempt);
            const selected = await select("codex", event.model);
            if (attempts.get(event.sessionID) !== attempt || attempt.stage !== "handshake")
                return;
            if (!selected?.account) {
                attempts.delete(event.sessionID);
                return;
            }
            attempt.bucket = selected.bucket;
            for (const name of Object.keys(event.headers)) {
                if (["authorization", "chatgpt-account-id", "x-client-request-id"].includes(name.toLowerCase()))
                    delete event.headers[name];
            }
            event.headers.authorization = selected.authorization;
            event.headers["chatgpt-account-id"] = selected.account;
            // Changing the handshake headers makes OpenCode open a new socket before sending this request.
            event.headers["x-client-request-id"] = crypto.randomUUID();
        },
        send(event) {
            if (event.kind !== "primary")
                return;
            const attempt = matchingAttempt(event);
            if (!attempt?.bucket)
                return;
            const frame = websocketFrame(event.frame);
            if (frame.type !== "response.create" || frame.generate === false)
                return;
            attempt.stage = attempt.stage === "handshake" && frame.model === event.model.id ? "sent" : "ambiguous";
        },
        receive(event) {
            if (event.kind !== "primary")
                return;
            const attempt = matchingAttempt(event);
            if (!attempt?.bucket || !["sent", "created", "started"].includes(attempt.stage))
                return;
            const frame = websocketFrame(event.frame);
            const responseID = frame.response?.id;
            if (attempt.responseID && typeof responseID === "string" && responseID !== attempt.responseID)
                return;
            const hasOutput = Array.isArray(frame.response?.output) && frame.response.output.length > 0;
            if (frame.type === "response.completed" || frame.type === "response.done") {
                attempts.delete(event.sessionID);
            }
            else if (frame.type === "error" || frame.type === "response.failed") {
                const error = frame.error ?? frame.response?.error;
                const beforeOutput = attempt.stage === "sent" || (attempt.stage === "created"
                    && frame.type === "response.failed" && responseID === attempt.responseID);
                if (beforeOutput && !hasOutput
                    && (frame.status === 429 || frame.status_code === 429 || limits.has(error?.code) || limits.has(error?.type))) {
                    cool(attempt.bucket, Date.now() + (error?.code === "usage_limit_reached" ? 30 * 60_000 : 30_000));
                    attempt.stage = "limited";
                }
                else {
                    attempts.delete(event.sessionID);
                }
            }
            else if (frame.type === "response.created" || frame.type === "response.in_progress") {
                if (!hasOutput && typeof responseID === "string" && responseID && attempt.stage !== "started") {
                    attempt.responseID = responseID;
                    attempt.stage = "created";
                }
                else {
                    attempt.stage = "started";
                }
            }
            else if (typeof frame.type === "string" && frame.type.startsWith("response.")) {
                // Output events include tool calls and reasoning, not just visible text.
                attempt.stage = "started";
            }
        },
        async retry(event) {
            const attempt = matchingAttempt(event);
            if (attempt?.stage !== "limited" || (!retryErrors.has(event.error.type) && event.error.status !== 429))
                return;
            const alternative = await select("codex", event.model);
            if (attempts.get(event.sessionID) !== attempt || attempt.stage !== "limited")
                return;
            attempts.delete(event.sessionID);
            event.decision = alternative ? { retry: true, delay: 0 } : { retry: false };
        },
        forget(sessionID) {
            attempts.delete(sessionID);
        },
    };
}
