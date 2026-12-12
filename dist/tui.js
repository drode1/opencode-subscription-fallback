import { Plugin } from "@opencode/plugin/tui";
import { PriorityRpc } from "./rpc.js";
import { editSubscriptionPriority } from "./settings-ui.js";
export default Plugin.define({
    id: "local.opencode-subscription-fallback-tui",
    setup(ctx) {
        const dialog = { select: (title, options) => ctx.ui.dialog.select({ title, options }) };
        ctx.keymap.layer(() => ({
            mode: "global",
            commands: [{
                    id: "subscription-fallback.priority",
                    title: "Приоритет подписок",
                    palette: true,
                    slash: { name: "subscription-priority" },
                    async run() {
                        const client = ctx.client.rpc(PriorityRpc);
                        const options = { location: ctx.location ?? ctx.data.location.default() };
                        try {
                            const providers = await client.providers({}, options);
                            const choice = await dialog.select("Приоритет подписок", providers.map(p => ({ title: p.title, value: p.provider })));
                            const provider = providers.find(p => p.provider === choice)?.provider;
                            if (!provider)
                                return;
                            const { order, connected, ambiguousLegacy } = await client.get({ provider }, options);
                            if (!connected.length || ambiguousLegacy) {
                                await ctx.ui.dialog.alert({
                                    title: "Приоритет подписок",
                                    message: connected.length
                                        ? "Старый порядок неоднозначен. Выберите порядок по полным email."
                                        : "Нет однозначных подключений с полным email в метке.",
                                });
                                if (!connected.length)
                                    return;
                            }
                            await editSubscriptionPriority(provider, {
                                get: async () => order,
                                async save(_, value) {
                                    await client.save({ provider, order: value }, options);
                                    const { ready } = await client.get({ provider }, options);
                                    ctx.ui.toast.show({ message: ready ? "Приоритет подписок сохранён и готов к переключению." : "Приоритет сохранён. Для переключения нужны две подписки." });
                                },
                            }, dialog, connected);
                        }
                        catch {
                            await ctx.ui.dialog.alert({
                                title: "Приоритет подписок",
                                message: "Не удалось прочитать или сохранить порядок. Проверьте подключение и повторите.",
                            });
                        }
                    },
                }],
        }));
    },
});
