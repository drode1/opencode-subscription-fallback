import { migrateLegacyOrder } from "./settings.js";
import { accountDirectory, minimumCooldown, retryDelay } from "./subscription-fallback.js";
// Use the provider's own authentication implementation, including OAuth refresh and signed requests.
export function nativePriority(provider, settings, integrations, activate) {
    const integrationID = provider.slice(9);
    const until = new Map();
    const requests = new WeakMap();
    const attempts = new Map();
    let pending = Promise.resolve();
    async function select() {
        const { byID } = await accountDirectory(integrations, provider);
        const saved = await settings.get(provider);
        const order = migrateLegacyOrder(saved, [...byID.values()]) ?? saved;
        if (order.length < 2)
            return;
        for (const id of order) {
            const connection = byID.get(id);
            if (!connection || (until.get(connection.id) ?? 0) > Date.now())
                continue;
            const active = await integrations.connection.active(integrationID);
            if (active?.id !== connection.id)
                await activate(connection.id);
            return connection.id;
        }
    }
    function serializedSelect() {
        const selected = pending.then(select);
        pending = selected.then(() => { }, () => { });
        return selected;
    }
    return {
        forget(sessionID) { attempts.delete(sessionID); },
        async prepare(event) {
            if (event.kind !== "primary")
                return;
            const id = await serializedSelect();
            attempts.delete(event.sessionID);
            if (id)
                attempts.set(event.sessionID, { id, model: event.model.id, agent: event.agent, limited: false });
        },
        async request(event) {
            if (event.kind !== "primary")
                return;
            const attempt = attempts.get(event.sessionID);
            if (!attempt || attempt.model !== event.model.id || attempt.agent !== event.agent)
                return;
            const active = await integrations.connection.active(integrationID);
            if (active?.id === attempt.id && attempts.get(event.sessionID) === attempt)
                requests.set(event.request, attempt);
        },
        async response(event) {
            const sent = requests.get(event.request);
            requests.delete(event.request);
            if (!sent)
                return;
            const id = sent.id;
            const attempt = attempts.get(event.sessionID);
            if (event.response.status === 429) {
                const now = Date.now();
                until.set(id, Math.max(until.get(id) ?? 0, now + retryDelay(event.response, now)));
                if (attempt === sent)
                    sent.limited = true;
            }
            else if (attempt === sent && event.response.status < 400) {
                attempts.delete(event.sessionID);
            }
        },
        async retry(event) {
            const attempt = attempts.get(event.sessionID);
            if (!attempt || attempt.model !== event.model.id || attempt.agent !== event.agent)
                return;
            if (!attempt.limited) {
                if (!["provider.rate-limit", "provider.quota"].includes(event.error.type) && event.error.status !== 429)
                    return;
                until.set(attempt.id, Math.max(until.get(attempt.id) ?? 0, Date.now() + minimumCooldown));
                if (!event.decision.retry)
                    return;
            }
            else if (!["provider.rate-limit", "provider.quota"].includes(event.error.type) && event.error.status !== 429) {
                return;
            }
            attempts.delete(event.sessionID);
            const alternative = await serializedSelect();
            event.decision = alternative ? { retry: true, delay: 0 } : { retry: false };
        },
    };
}
