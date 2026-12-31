import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { nativePriority } from "../dist/native-priority.js";
import { releaseSubscriptionSidecar, resolveSubscriptionSidecarPath, subscriptionCoreCodexReset, subscriptionCoreRetryDelay, subscriptionCoreRoute } from "../dist/sidecar.js";
import { createSubscriptionRouter } from "../dist/subscription-fallback.js";

const now = 1_800_000_000_000;
const real = resolveSubscriptionSidecarPath();

/** Ставит на место sidecar сценарий shell. `$0.log` хранит по строке на каждый запуск. */
function standIn(t, script: string) {
  const folder = mkdtempSync(join(tmpdir(), "fallback-sidecar-"));
  const path = join(folder, "sidecar");
  writeFileSync(path, `#!/bin/sh\necho start >> "$0.log"\n${script}\n`);
  chmodSync(path, 0o755);
  releaseSubscriptionSidecar();
  process.env.OPENCODE_SUBSCRIPTION_FALLBACK_SIDECAR = path;
  t.after(() => {
    releaseSubscriptionSidecar();
    delete process.env.OPENCODE_SUBSCRIPTION_FALLBACK_SIDECAR;
    rmSync(folder, { recursive: true, force: true });
  });
  return { starts: () => readFileSync(`${path}.log`, "utf8").trim().split("\n").length };
}

const integrations = {
  list: async () => ({ data: [] }),
  get: async () => ({ data: { connections: ["a", "b"].map((id) => ({ id, label: id, type: "credential", method: "key" })) } }),
  connection: { active: async () => undefined, resolve: async ({ id }) => ({ type: "key" as const, key: id }) },
};
const settings = { get: async () => ["a", "b"], save: async () => {} };

function goRequest() {
  return {
    agent: "build", sessionID: "session", kind: "primary", model: { providerID: "opencode-go", id: "model" },
    request: new Request("https://opencode.ai/inference/go/v1/messages", { method: "POST", headers: { authorization: "Bearer native" } }),
  };
}
const account = (event) => event.request.headers.get("authorization");

test("Один процесс отвечает на одновременные запросы, каждому своё", async (t) => {
  const { starts } = standIn(t, `exec "${real}"`);
  const go = "https://opencode.ai/inference/go/v1/messages";
  const codex = "https://chatgpt.com/backend-api/codex/responses";
  const route = (providerID: string, url: string) =>
    subscriptionCoreRoute({ providerID, transport: "http", kind: "primary", method: "POST", url });
  assert.deepEqual(await Promise.all([
    route("opencode-go", go), route("openai", go), route("openai", codex), route("openai", `${codex}?x=1`),
    route("openai", codex.replace("//", "//user:pass@")),
    subscriptionCoreRetryDelay(new Response(null, { headers: { "retry-after-ms": "4000000" } }), now),
    subscriptionCoreCodexReset(now, { resets_at: 1_800_007_200 }, new Headers()),
    subscriptionCoreCodexReset(now, { resets_at: 1e13 }),
  ]), ["go", undefined, "codex", undefined, undefined, 4_030_000, 1_800_007_200_000, now + 1_800_000]);
  assert.equal(starts(), 1);
});

test("После сбоя sidecar запрос уходит с аккаунтом OpenCode, а следующий снова выбирается", async (t) => {
  const { starts } = standIn(t, `if mkdir "$0.once" 2>/dev/null; then read line; exit 1; fi\nexec "${real}"`);
  const warnings: string[] = [];
  const router = createSubscriptionRouter(settings, integrations, (text) => warnings.push(text));
  const failed = goRequest();
  await router.request(failed);
  assert.equal(account(failed), "Bearer native");
  assert.equal(warnings.length, 1);
  const next = goRequest();
  await router.request(next);
  assert.equal(account(next), "Bearer a");
  assert.equal(starts(), 2);
});

test("Лимит, для которого не посчитана пауза, не вызывает мгновенный повтор на том же аккаунте", async (t) => {
  // Отвечает на первый запрос, выбор маршрута, и падает на расчёте паузы.
  standIn(t, `read line; printf 'v1\\tok\\troute\\tgo\\n'; read line; exit 1`);
  const router = createSubscriptionRouter(settings, integrations);
  const event = goRequest();
  await router.request(event);
  assert.equal(account(event), "Bearer a");
  await router.response({ ...event, response: new Response(null, { status: 429 }) });
  const retry = { ...event, error: { type: "provider.rate-limit", status: 429 }, decision: { retry: true, delay: 9 } as const };
  await router.retry(retry);
  assert.deepEqual(retry.decision, { retry: true, delay: 9 });

  const activated: string[] = [];
  const hooks = nativePriority("provider:third", settings, integrations, async (id) => { activated.push(id); });
  await hooks.prepare(event);
  await hooks.retry(retry);
  assert.deepEqual(retry.decision, { retry: true, delay: 9 });
  assert.deepEqual(activated, ["a"]);
});
