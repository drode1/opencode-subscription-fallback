import { accountDirectory, createSubscriptionRouter } from "./subscription-fallback.js";
import type { Integrations, RequestEvent, RetryEvent, WebSocketEvent } from "./subscription-fallback.js";
import { createPrioritySettings, emailKey, migrateLegacyOrder } from "./settings.js";
import type { SubscriptionProvider } from "./settings.js";
import { PriorityRpc } from "./rpc.js";

interface Context {
  options: { legacyCodexAccountOrder?: unknown; enabledProviders?: readonly SubscriptionProvider[] };
  integration: Integrations;
  storage: {
    get(key: string): Promise<unknown>;
    set(key: string, value: readonly string[]): Promise<void>;
  };
  session: {
    hook<K extends keyof HttpHooks>(name: K, handler: HttpHooks[K], options: { providerID: string }): Promise<unknown>;
  };
  event: {
    subscribe(options: { types: readonly string[]; signal: AbortSignal }): AsyncIterable<{ data: { sessionID: string } }>;
  };
  rpc: { register(contract: unknown, methods: {
    get(input: { provider: SubscriptionProvider }): Promise<{
      order: readonly string[]; connected: readonly string[]; ambiguousLegacy: boolean; ready: boolean; routing: boolean;
    }>;
    save(input: { provider: SubscriptionProvider; order: readonly string[] }): Promise<{ saved: true }>;
  }): Promise<unknown> };
}

interface HttpHooks {
  "http.request": (event: RequestEvent) => Promise<void>;
  "http.response": (event: RequestEvent & { response: Response }) => void | Promise<void>;
  "experimental.ws.handshake": (event: WebSocketEvent & { url: string; headers: Record<string, string> }) => Promise<void>;
  "experimental.ws.send": (event: WebSocketEvent & { frame: string }) => void;
  "experimental.ws.receive": (event: WebSocketEvent & { frame: string }) => void;
  "retry": (event: RetryEvent) => Promise<void>;
}

export { createPrioritySettings } from "./settings.js";
export { editSubscriptionPriority } from "./settings-ui.js";

export default {
  id: "local.opencode-subscription-fallback",
  async setup(ctx: Context) {
    const settings = createPrioritySettings({
      read: (key) => ctx.storage.get(key),
      write: (key, value) => ctx.storage.set(key, value),
    });
    const router = createSubscriptionRouter(settings, ctx.integration);
    const enabled = new Set<SubscriptionProvider>();
    for (const provider of ["codex", "go"] as const) {
      if (!ctx.options.enabledProviders?.includes(provider)) continue;
      const saved = await settings.get(provider);
      if (!await router.ready(provider, saved)) continue;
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
    }
    await ctx.rpc.register(PriorityRpc, {
      async get({ provider }) {
        const { byEmail, migrationLabels } = await accountDirectory(ctx.integration, provider);
        const labels = [...byEmail.values()].map(({ label }) => label).sort();
        const saved = await settings.get(provider);
        if (saved.length) {
          const order = saved.flatMap((email) => {
            const entry = byEmail.get(emailKey(email));
            return entry ? [entry.label] : [];
          });
          return {
            order, connected: labels, ambiguousLegacy: false,
            ready: await router.ready(provider, saved, byEmail), routing: enabled.has(provider),
          };
        }
        const legacy = provider === "codex" ? ctx.options.legacyCodexAccountOrder : undefined;
        const proposed = migrateLegacyOrder(legacy, migrationLabels);
        return {
          order: proposed ?? [], connected: labels, ambiguousLegacy: legacy !== undefined && proposed === undefined,
          ready: false, routing: enabled.has(provider),
        };
      },
      async save({ provider, order }) {
        const { byEmail } = await accountDirectory(ctx.integration, provider);
        if (!order.every((email) => byEmail.has(emailKey(email)))) {
          throw new Error("Метка подключения отсутствует или неоднозначна.");
        }
        await settings.save(provider, order);
        return { saved: true };
      },
    });
    if (enabled.has("codex")) {
      const controller = new AbortController();
      const types = ["session.execution.failed", "session.execution.succeeded", "session.execution.interrupted", "session.deleted"];
      void (async () => {
        for await (const event of ctx.event.subscribe({ types, signal: controller.signal })) router.forget(event.data.sessionID);
      })().catch(() => undefined);
      return () => controller.abort();
    }
  },
};
