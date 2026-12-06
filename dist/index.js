import { accountDirectory, codexPlan, createSubscriptionRouter } from "./subscription-fallback.js";
import { createPrioritySettings, emailKey, migrateLegacyOrder } from "./settings.js";
import { readConfigOrder, saveConfigOrder } from "./config.js";
import { PriorityRpc } from "./rpc.js";
export { createPrioritySettings } from "./settings.js";
export { editSubscriptionPriority } from "./settings-ui.js";
export default {
    id: "local.opencode-subscription-fallback",
    async setup(ctx) {
        const settings = createPrioritySettings({
            read: async (key, provider) => (await readConfigOrder(provider)) ?? ctx.options.accountOrder?.[provider] ?? ctx.storage.get(key),
            write: async (_key, value, provider) => {
                await saveConfigOrder(provider, value);
            },
        });
        const router = createSubscriptionRouter(settings, ctx.integration);
        const enabled = new Set();
        const controller = new AbortController();
        async function activate(provider) {
            if (enabled.has(provider))
                return;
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
                const types = ["session.execution.failed", "session.execution.succeeded", "session.execution.interrupted", "session.deleted"];
                void (async () => { for await (const event of ctx.event.subscribe({ types, signal: controller.signal }))
                    router.forget(event.data.sessionID); })().catch(() => undefined);
            }
        }
        for (const provider of ctx.options.enabledProviders ?? [])
            if (await router.ready(provider, await settings.get(provider)))
                await activate(provider);
        await ctx.rpc.register(PriorityRpc, {
            async get({ provider }) {
                const { byEmail, migrationLabels } = await accountDirectory(ctx.integration, provider);
                const labels = [...byEmail.values()].map(({ label }) => label).sort();
                const plans = {};
                for (const connection of byEmail.values()) {
                    if (provider === "go") {
                        plans[connection.label] = "OpenCode Go";
                        continue;
                    }
                    const cred = await ctx.integration.connection.resolve(connection).catch(() => undefined);
                    const plan = codexPlan(cred);
                    if (plan)
                        plans[connection.label] = plan;
                }
                const saved = await settings.get(provider);
                if (saved.length) {
                    const order = saved.flatMap((email) => {
                        const entry = byEmail.get(emailKey(email));
                        return entry ? [entry.label] : [];
                    });
                    return {
                        order, connected: labels, plans, ambiguousLegacy: false,
                        ready: await router.ready(provider, saved, byEmail), routing: enabled.has(provider),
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
                const { byEmail } = await accountDirectory(ctx.integration, provider);
                if (!order.every((email) => byEmail.has(emailKey(email)))) {
                    throw new Error("Метка подключения отсутствует или неоднозначна.");
                }
                await settings.save(provider, order);
                if (await router.ready(provider, order, byEmail))
                    await activate(provider);
                return { saved: true };
            },
        });
        return () => controller.abort();
    },
};
