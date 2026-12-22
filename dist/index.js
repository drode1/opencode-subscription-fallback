import { accountDirectory, codexPlan, openCodePlan, createSubscriptionRouter } from "./subscription-fallback.js";
import { createPrioritySettings, accountKey, migrateLegacyOrder } from "./settings.js";
import { readConfigOrder, saveConfigOrder } from "./config.js";
import { nativePriority } from "./native-priority.js";
import { PriorityRpc } from "./rpc.js";
export { createPrioritySettings } from "./settings.js";
export { editSubscriptionPriority } from "./settings-ui.js";
export default {
    id: "subscription-fallback",
    async setup(ctx) {
        const settings = createPrioritySettings({
            read: async (key, provider) => (await readConfigOrder(provider).catch(error => {
                if (error instanceof SyntaxError)
                    return undefined; // Host options already include JSONC comments and trailing commas.
                throw error;
            })) ?? ctx.options.accountOrder?.[provider] ?? ctx.storage.get(key),
            write: async (_key, value, provider) => {
                await saveConfigOrder(provider, value);
            },
        });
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
        const router = createSubscriptionRouter(settings, integrations);
        const enabled = new Set();
        const controller = new AbortController();
        const cleanup = new Set();
        const activating = new Map();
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
            const byEmail = directory ?? (await accountDirectory(integrations, provider)).byEmail;
            return order.every(label => byEmail.has(label));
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
                const hooks = nativePriority(provider, settings, ctx.integration, id => ctx.credential.activate({ credentialID: id }));
                cleanup.add(hooks.forget);
                for (const providerID of ids) {
                    await ctx.session.hook("experimental.model.resolve", hooks.prepare, { providerID });
                    await ctx.session.hook("http.request", hooks.request, { providerID });
                    await ctx.session.hook("http.response", hooks.response, { providerID });
                    await ctx.session.hook("retry", hooks.retry, { providerID });
                }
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
                await ctx.session.hook("retry", router.retry, { providerID });
            }
            enabled.add(provider);
            if (provider === "codex") {
                cleanup.add(router.forget);
            }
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
        for (const provider of ctx.options.enabledProviders ?? []) {
            if (await ready(provider, await settings.get(provider)).catch(() => false))
                await activate(provider);
        }
        await ctx.rpc.register(PriorityRpc, {
            providers,
            async get({ provider }) {
                const { byEmail, migrationLabels } = await accountDirectory(integrations, provider);
                const labels = [...byEmail.values()].map(({ label }) => label).sort();
                const plans = {};
                await Promise.all([...byEmail.values()].map(async (connection) => {
                    if (provider === "go") {
                        plans[connection.label] = "OpenCode Go";
                        return;
                    }
                    if (provider !== "codex" && provider !== "provider:opencode")
                        return;
                    const cred = await ctx.integration.connection.resolve(connection).catch(() => undefined);
                    const plan = provider === "codex" ? codexPlan(cred) : await openCodePlan(cred, controller.signal);
                    if (plan)
                        plans[connection.label] = plan;
                }));
                const saved = await settings.get(provider);
                if (saved.length) {
                    const order = saved.flatMap((email) => {
                        const entry = byEmail.get(accountKey(provider, email));
                        return entry ? [entry.label] : [];
                    });
                    return {
                        order, connected: labels, plans, ambiguousLegacy: false,
                        ready: await ready(provider, saved, byEmail), routing: enabled.has(provider),
                    };
                }
                const legacy = provider === "codex" ? ctx.options.legacyCodexAccountOrder : undefined;
                const proposed = migrateLegacyOrder(legacy, migrationLabels);
                return {
                    order: proposed ?? [], connected: labels, plans, ambiguousLegacy: legacy !== undefined && proposed === undefined,
                    ready: false, routing: enabled.has(provider),
                };
            },
            async save({ provider, order }) {
                const { byEmail } = await accountDirectory(integrations, provider);
                if (!order.every((email) => byEmail.has(accountKey(provider, email)))) {
                    throw new Error("Метка подключения отсутствует или неоднозначна.");
                }
                await settings.save(provider, order);
                if (await ready(provider, order, byEmail))
                    await activate(provider);
                return { saved: true };
            },
        });
        return () => controller.abort();
    },
};
