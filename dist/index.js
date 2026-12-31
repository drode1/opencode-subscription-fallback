import { accountDirectory, codexPlan, openCodePlan, createSubscriptionRouter } from "./subscription-fallback.js";
import { createPrioritySettings, migrateLegacyOrder } from "./settings.js";
import { readConfigOrder, saveConfigOrder } from "./config.js";
import { nativePriority } from "./native-priority.js";
import { PriorityRpc } from "./rpc.js";
import { releaseSubscriptionSidecar, subscriptionCoreRetryDelay } from "./sidecar.js";
import { rotation, rotators } from "./rotation.js";
export { createPrioritySettings } from "./settings.js";
export { editSubscriptionPriority } from "./settings-ui.js";
export default {
    id: "subscription-fallback",
    async setup(ctx) {
        // Without the Rust core no limit is counted, so the plugin says so instead of loading without effect.
        await subscriptionCoreRetryDelay(new Response(), Date.now());
        const warned = new Set();
        function warn(message, error) {
            const text = error === undefined ? message : `${message} (${error instanceof SyntaxError ? "invalid configuration" : "unavailable"})`;
            if (warned.has(text))
                return;
            warned.add(text);
            console.warn(`[subscription-fallback] ${text}`);
        }
        async function configOrder(provider) {
            try {
                return await readConfigOrder(provider);
            }
            catch (error) {
                // A broken or missing global config must not stop the plugin: OpenCode's own options still apply.
                if (error?.code !== "ENOENT")
                    warn("Cannot read the account order from opencode.json, using plugin options", error);
            }
        }
        // Some catalogs bind OpenCode Go to the same integration as OpenCode.
        let goID;
        async function goIntegration() {
            if (!goID)
                goID = (await ctx.provider?.list())?.data.find(row => row.id === "opencode-go")?.integrationID ?? "opencode-go";
            return goID;
        }
        const integrations = {
            list: () => ctx.integration.list(),
            get: async ({ integrationID }) => ctx.integration.get({ integrationID: integrationID === "opencode-go" ? await goIntegration() : integrationID }),
            connection: ctx.integration.connection,
        };
        function sameOrder(value, order) {
            return Array.isArray(value) && value.length === order.length && value.every((entry, index) => entry === order[index]);
        }
        const settings = createPrioritySettings({
            read: async (key, provider) => {
                const configured = await configOrder(provider);
                const optionOrder = ctx.options.accountOrder?.[provider];
                const source = configured ?? optionOrder ?? await ctx.storage.get(key);
                if (!Array.isArray(source) || !source.length)
                    return source;
                const directory = await accountDirectory(integrations, provider).catch(() => undefined);
                const migrated = directory && migrateLegacyOrder(source, directory.connections);
                if (!migrated)
                    return source;
                if (!sameOrder(source, migrated)) {
                    if (configured !== undefined || optionOrder !== undefined) {
                        try {
                            await saveConfigOrder(provider, migrated);
                            return migrated;
                        }
                        catch (error) {
                            warn("Cannot migrate the saved account order", error);
                        }
                    }
                    if (typeof ctx.storage.set === "function") {
                        try {
                            await ctx.storage.set(key, migrated);
                        }
                        catch (error) {
                            warn("Cannot persist the migrated account order", error);
                        }
                    }
                }
                return migrated;
            },
            write: async (_key, value, provider) => {
                await saveConfigOrder(provider, value);
            },
        });
        const router = createSubscriptionRouter(settings, integrations, warn);
        const enabled = new Set();
        const controller = new AbortController();
        const cleanup = new Set();
        const activating = new Map();
        const registered = new Set();
        async function registerRetry(providerIDs, retry) {
            const rotate = rotation(providerIDs, retry);
            for (const providerID of providerIDs)
                await ctx.session.hook("retry", async (event) => { await rotate(event); }, { providerID });
            registered.add(rotate);
            rotators.add(rotate);
        }
        async function providers() {
            const [{ data }, goID] = await Promise.all([ctx.integration.list(), goIntegration()]);
            const groups = [];
            for (const item of data) {
                const connections = item.connections.filter(c => c.type === "credential" && c.status?.status !== "needs_auth");
                if (connections.length < 2)
                    continue;
                if (item.id === goID && connections.filter(c => !c.method || c.method === "key").length >= 2) {
                    groups.push({ provider: "go", title: "OpenCode Go" });
                }
                if (item.id === "opencode-go")
                    continue;
                if (item.id === "openai") {
                    const oauth = connections.filter(c => c.method === "oauth" || c.method === undefined);
                    if (oauth.length >= 2)
                        groups.push({ provider: "codex", title: "Codex" });
                    if (oauth.length !== connections.length)
                        groups.push({ provider: "provider:openai", title: item.name });
                }
                else {
                    groups.push({ provider: `provider:${item.id}`, title: item.name || item.id });
                }
            }
            return groups;
        }
        async function ready(provider, order, directory) {
            if (!provider.startsWith("provider:"))
                return router.ready(provider, order, directory);
            if (order.length < 2)
                return false;
            const byID = directory ?? (await accountDirectory(integrations, provider)).byID;
            const present = order.filter(id => byID.has(id)).length;
            if (present < order.length)
                warn(`${provider}: ${order.length - present} of ${order.length} accounts are not connected and are skipped`);
            return present >= 2;
        }
        function activate(provider) {
            let task = activating.get(provider);
            if (!task) {
                task = register(provider).finally(() => activating.delete(provider));
                activating.set(provider, task);
            }
            return task;
        }
        async function register(provider) {
            if (enabled.has(provider))
                return;
            if (provider.startsWith("provider:")) {
                const integrationID = provider.slice(9);
                const inventory = await ctx.provider.list();
                const ids = inventory.data.filter(item => (item.integrationID ?? item.id) === integrationID && item.id !== "opencode-go").map(item => item.id);
                if (!ids.length)
                    ids.push(integrationID);
                const hooks = nativePriority(provider, settings, ctx.integration, id => ctx.credential.activate({ credentialID: id }), warn);
                cleanup.add(hooks.forget);
                for (const providerID of ids) {
                    await ctx.session.hook("experimental.model.resolve", hooks.prepare, { providerID });
                    await ctx.session.hook("http.request", hooks.request, { providerID });
                    await ctx.session.hook("http.response", hooks.response, { providerID });
                }
                await registerRetry(ids, hooks.retry);
                enabled.add(provider);
                return;
            }
            const providerID = provider === "codex" ? "openai" : "opencode-go";
            await ctx.session.hook("http.request", router.request, { providerID });
            await ctx.session.hook("http.response", router.response, { providerID });
            if (provider === "codex") {
                await ctx.session.hook("experimental.ws.handshake", router.handshake, { providerID });
                await ctx.session.hook("experimental.ws.send", router.send, { providerID });
                await ctx.session.hook("experimental.ws.receive", router.receive, { providerID });
            }
            await registerRetry([providerID], router.retry);
            cleanup.add(router.forget);
            enabled.add(provider);
        }
        const types = ["session.execution.failed", "session.execution.succeeded", "session.execution.interrupted", "session.deleted"];
        void (async () => {
            for await (const event of ctx.event.subscribe({ types, signal: controller.signal })) {
                for (const forget of cleanup)
                    forget(event.data.sessionID);
                if (event.type === "session.deleted")
                    router.removeSocket(event.data.sessionID);
            }
        })().catch(() => undefined);
        // Providers are independent: check them together, and never let one failure stop the plugin from loading.
        await Promise.all((ctx.options.enabledProviders ?? []).map(async (provider) => {
            try {
                if (await ready(provider, await settings.get(provider)))
                    await activate(provider);
            }
            catch (error) {
                warn(`Cannot enable account switching for ${provider}`, error);
            }
        }));
        await ctx.rpc.register(PriorityRpc, {
            providers,
            async get({ provider }) {
                const { connections, byID } = await accountDirectory(integrations, provider);
                const connected = connections
                    .map(({ id, label }) => ({ id, label }))
                    .sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
                const plans = {};
                await Promise.all(connections.map(async (connection) => {
                    if (provider === "go") {
                        plans[connection.id] = "OpenCode Go";
                        return;
                    }
                    if (provider !== "codex" && provider !== "provider:opencode")
                        return;
                    const cred = await ctx.integration.connection.resolve(connection).catch(() => undefined);
                    const plan = provider === "codex" ? codexPlan(cred) : await openCodePlan(cred, controller.signal);
                    if (plan)
                        plans[connection.id] = plan;
                }));
                const saved = await settings.get(provider);
                if (saved.length) {
                    const order = saved.filter((id) => byID.has(id));
                    return {
                        order, connected, plans, ambiguousLegacy: order.length !== saved.length,
                        ready: await ready(provider, order, byID), routing: enabled.has(provider),
                    };
                }
                const legacy = provider === "codex" ? ctx.options.legacyCodexAccountOrder : undefined;
                const proposed = migrateLegacyOrder(legacy, connections);
                return {
                    order: proposed ?? [], connected, plans, ambiguousLegacy: Array.isArray(legacy) && legacy.length > 0 && proposed === undefined,
                    ready: false, routing: enabled.has(provider),
                };
            },
            async save({ provider, order }) {
                const { byID } = await accountDirectory(integrations, provider);
                if (!order.every((id) => byID.has(id))) {
                    throw new Error("ID подключения отсутствует или неоднозначен.");
                }
                await settings.save(provider, order);
                if (await ready(provider, order, byID))
                    await activate(provider);
                return { saved: true };
            },
        });
        return () => {
            controller.abort();
            for (const rotate of registered)
                rotators.delete(rotate);
            releaseSubscriptionSidecar();
        };
    },
};
