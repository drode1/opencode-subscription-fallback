import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { createPrioritySettings, migrateLegacyOrder } from "../dist/settings.js";
import { nativePriority } from "../dist/native-priority.js";
import { subscriptionCoreRetryDelay as retryDelay } from "../dist/sidecar.js";
import { accountDirectory, openCodePlan, createSubscriptionRouter } from "../dist/subscription-fallback.js";

const alpha = "0";
const beta = "1";
const alphaLabel = "same@one.invalid";
const betaLabel = "same@two.invalid";
const goUrl = "https://opencode.ai/inference/go/openai/v1/chat/completions";

function event(url = goUrl, providerID = "opencode-go", kind = "primary") {
  return {
    kind,
    model: { providerID, id: "fixture-model", variant: "max" },
    request: new Request(url, {
      method: "POST",
      body: "immutable model request",
      headers: { authorization: "Bearer native", "x-opencode-session": "fixture" },
    }),
  };
}

async function fixture(oauth = (credential) => credential, labels = [alphaLabel, betaLabel]) {
  const state = new Map();
  const settings = createPrioritySettings({
    async read(key) { return state.get(key); },
    async write(key, value) { state.set(key, value); },
  });
  await settings.save("go", [alpha, beta]);
  await settings.save("codex", [alpha, beta]);
  const accounts = labels.map((label, id) => ({ label, id: String(id), type: "credential" }));
  const integrations = {
    async get({ integrationID }) {
      return { data: { connections: accounts.map((row) => ({
        ...row, method: integrationID === "openai" ? "oauth" : "key",
      })) } };
    },
    connection: {
      async resolve(row) {
        return row.method === "key"
          ? { type: "key", key: `go-${row.id}` }
          : oauth({ type: "oauth", methodID: "chatgpt-browser", access: `codex-${row.id}`,
            expires: Date.now() + 10000, metadata: { accountId: `account-${row.id}` } });
      },
    },
  };
  return createSubscriptionRouter(settings, integrations);
}

test("Серверный Codex HTTP повторяет provider.quota на резерве до сброса квоты", async (t) => {
  const loader = registerHooks({
    resolve(name, context, next) {
      if (name !== "@opencode/plugin/rpc") return next(name, context);
      return { shortCircuit: true, url: "data:text/javascript,export const Rpc = { define: x => x }" };
    },
  });
  t.after(() => loader.deregister());
  const dir = mkdtempSync(join(tmpdir(),"fallback-config-"));
  mkdirSync(join(dir,"opencode"));
  writeFileSync(join(dir,"opencode","opencode.json"), "// Disabled plugins\n" + JSON.stringify({plugins:[{package:"opencode-subscription-fallback"}]}));
  const previous=process.env.XDG_CONFIG_HOME; process.env.XDG_CONFIG_HOME=dir;
  t.after(()=>{if(previous===undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME=previous;});
  const { default: plugin } = await import("../dist/index.js");
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const order = ["chatgpt@example.invalid", "gpt20@example.invalid"];
  const accounts = order.map(label => ({ type: "credential", label, id: label.split("@")[0] }));
  const hooks = new Map();
  const dispose = await plugin.setup({
    options: { enabledProviders: ["codex"] },
    storage: { async get(key) { return key === "subscription-fallback.priority.codex.v1" ? [...order] : undefined; } },
    integration: {
      async get() { return { data: { connections: [...accounts].reverse() } }; },
      connection: { async resolve({ id }) {
        return { type: "oauth", methodID: "chatgpt-headless", access: `token-${id}`,
          expires: now + 60000, metadata: { accountId: id } };
      } },
    },
    session: { async hook(name, handler, { providerID }) { if (providerID === "openai") hooks.set(name, handler); } },
    rpc: { async register() {} },
    event: { async *subscribe() {} },
  });
  t.after(dispose);
  const request = async (account) => {
    const input = { ...event("https://chatgpt.com/backend-api/codex/responses", "openai"),
      sessionID: "headless", agent: "build", model: { providerID: "openai", id: "gpt-6.2-sol", variant: "high" } };
    await hooks.get("http.request")(input);
    assert.equal(input.request.headers.get("authorization"), `Bearer token-${account}`);
    assert.equal(input.request.headers.get("chatgpt-account-id"), account);
    return input;
  };
  const first = await request("chatgpt");
  const quota = () => Response.json({ error: { type: "usage_limit_reached", resets_in_seconds: 346941 } }, { status: 429 });
  await hooks.get("http.response")({ ...first, response: quota() });
  const retry = { ...first, error: { type: "provider.quota" }, decision: { retry: false } };
  await hooks.get("retry")(retry);
  assert.deepEqual(retry.decision, { retry: true, delay: 0 });
  const reserve = await request("gpt20");
  await hooks.get("http.response")({ ...reserve, response: new Response() });
  now += 346941000 - 1;
  const last = await request("gpt20");
  await hooks.get("http.response")({ ...last, response: quota() });
  // OpenCode builds a new event for every retry.
  const again = { ...retry, decision: { retry: true, delay: 5 } };
  await hooks.get("retry")(again);
  assert.deepEqual(again.decision, { retry: false });
  now++;
  await request("chatgpt");
});

test("Go меняет аккаунт до смены модели только после подтверждённого HTTP 429", async t => {
  const { default: plugin } = await import("../dist/index.js");
  const { rotators } = await import("../dist/rotation.js");
  const hooks = new Map();
  const dispose = await plugin.setup({
    options: { enabledProviders: ["go"], accountOrder: { go: [alpha, beta] } },
    integration: {
      async get() { return { data: { connections: [alpha, beta].map((label, id) =>
        ({ type: "credential", method: "key", label, id: String(id) })) } }; },
      connection: { async resolve({ id }) { return { type: "key", key: `go-${id}` }; } },
    },
    session: { async hook(name, handler, { providerID }) { if (providerID === "opencode-go") hooks.set(name, handler); } },
    rpc: { async register() {} },
    event: { async *subscribe() {} },
  });
  t.after(dispose);
  const request = () => ({ ...event(), agent: "build", sessionID: "go" });
  const retry = () => ({ ...request(), error: { type: "provider.quota" }, decision: { retry: false } });
  const first = request();
  await hooks.get("http.request")(first);
  const early = retry();
  await hooks.get("retry")(early);
  assert.deepEqual(early.decision, { retry: false });
  await hooks.get("http.response")({ ...first, response: new Response(null, { status: 429 }) });
  const next = retry();
  assert.ok((await Promise.all([...rotators].map(rotate => rotate(next)))).includes(true));
  assert.deepEqual(next.decision, { retry: true, delay: 0 });
  const second = request();
  await hooks.get("http.request")(second);
  assert.equal(second.request.headers.get("authorization"), "Bearer go-1");
  await hooks.get("http.response")({ ...second, response: new Response(null, { status: 429 }) });
  const exhausted = retry();
  await hooks.get("retry")(exhausted);
  assert.deepEqual(exhausted.decision, { retry: false });
});

test("HTTP учитывает наибольшую задержку провайдера и пропускает некорректные значения", async () => {
  const now = 1800000000000;
  for (const headers of [
    { "retry-after": "3600.5", "retry-after-ms": "4000000" },
    { "retry-after": new Date(now + 4000000).toUTCString() },
    { "x-ratelimit-reset": "4000" },
    { "x-ratelimit-reset-ms": "4000000" },
    { "x-ratelimit-reset": "1800004000" },
    { "x-ratelimit-reset-ms": "1800004000000", "retry-after": "1" },
  ]) {
    assert.equal(await retryDelay(new Response(null, { headers }), now), 4030000);
  }
  const headers = { "retry-after": "bad", "retry-after-ms": "1e100", "x-ratelimit-reset": "1799999999" };
  assert.equal(await retryDelay(new Response(null, { headers }), now), 1800000);
});

test("Codex HTTP и WS ждут до сброса исчерпанной квоты, не затрагивая Spark", async t => {
  const start = 1800000000000;
  let now = start;
  t.mock.method(Date, "now", () => now);
  for (const transport of ["http", "ws", "windows", "invalid"]) {
    now = start;
    const router = await fixture();
    const request = () => event("https://chatgpt.com/backend-api/codex/responses", "openai");
    const error = { code: "usage_limit_reached", resets_at: 1800007200, resets_in_seconds: 3600 };
    if (transport === "ws") {
      const route = { ...request(), sessionID: "ws", agent: "build" };
      await router.handshake({ ...route, url: "wss://chatgpt.com/backend-api/codex/responses", headers: {} });
      router.send({ ...route, frame: JSON.stringify({ type: "response.create", model: route.model.id }) });
      await router.receive({ ...route, frame: JSON.stringify({ type: "error", error }) });
    } else {
      const first = request();
      await router.request(first);
      const headers = {
        "x-codex-primary-used-percent": transport === "windows" ? "100" : "75",
        "x-codex-primary-reset-at": "1800007200",
        "x-codex-secondary-used-percent": transport === "windows" ? "100" : "99",
        "x-codex-secondary-reset-at": transport === "windows" ? "1800003600" : "1800090000",
      };
      const body = transport === "http" ? { error } : { error: { resets_in_seconds: 1e100, resets_at: -1 } };
      await router.response({ ...first, response: Response.json(body, { status: 429, headers }) });
    }
    now += (transport === "invalid" ? 1800000 : 7200000) - 1;
    const before = request();
    await router.request(before);
    assert.equal(before.request.headers.get("authorization"), "Bearer codex-1", transport);
    const spark = request();
    spark.model.id += "-spark";
    await router.request(spark);
    assert.equal(spark.request.headers.get("authorization"), "Bearer codex-0");
    now++;
    const after = request();
    await router.request(after);
    assert.equal(after.request.headers.get("authorization"), "Bearer codex-0", transport);
  }
});

test("Запоздалый HTTP 429 не разрешает повтор другой попытки Codex", async () => {
  for (const expired of [false, true]) {
    const router = await fixture();
    const request = () => ({ ...event("https://chatgpt.com/backend-api/codex/responses", "openai"),
      agent: "build", sessionID: "overlap" });
    const first = request();
    await router.request(first);
    if (expired) router.forget(first.sessionID);
    const current = request();
    await router.request(current);
    await router.response({ ...first, response: new Response(null, { status: 429 }) });
    const retry = { ...current, error: { type: "provider.quota" }, decision: { retry: false } };
    await router.retry(retry);
    assert.deepEqual(retry.decision, { retry: false });
  }
});

test("Исключение дубликата из TUI не делает короткую метку однозначной для миграции", async () => {
  const integrations = {
    async get() {
      return { data: { connections: [alphaLabel, alphaLabel, betaLabel].map((label, id) => ({
        label, id: String(id), type: "credential", method: "oauth",
      })) } };
    },
  };
  const { byID, connections } = await accountDirectory(integrations, "codex");
  assert.deepEqual([...byID.values()].map(({ label }) => label), [alphaLabel, alphaLabel, betaLabel]);
  assert.equal(migrateLegacyOrder(["same"], connections), undefined);
  assert.equal(migrateLegacyOrder([alphaLabel], connections), undefined);
  assert.deepEqual(migrateLegacyOrder([betaLabel], connections), ["2"]);
});

test("Коллизия старой метки и ID требует ручного выбора", () => {
  const connections = [
    { id: "user@example.invalid", label: "Team A" },
    { id: "b", label: "user@example.invalid" },
  ];
  assert.equal(migrateLegacyOrder(["user@example.invalid"], connections), undefined);
});

test("Однозначная короткая метка мигрирует в стабильный ID", async () => {
  const full = "primary@example.invalid";
  const integrations = {
    async get() {
      return { data: { connections: [" Primary ", full].map((label, id) => ({
        label, id: String(id), type: "credential", method: "oauth",
      })) } };
    },
  };
  const { byID, connections } = await accountDirectory(integrations, "codex");
  assert.deepEqual([...byID.values()].map(({ label }) => label), [" Primary ", full]);
  assert.deepEqual(migrateLegacyOrder(["primary"], connections), ["0"]);
  assert.deepEqual(migrateLegacyOrder([full], connections), ["1"]);
});

test("Готовность и маршрутизация одинаково отклоняют непригодный Codex OAuth", async () => {
  const url = "https://chatgpt.com/backend-api/codex/responses";
  for (const invalid of [
    { expires: 0 },
    { methodID: "chatgpt-token-sharing" },
    { access: "" },
    { metadata: { accountId: "invalid id" } },
  ]) {
    const router = await fixture((credential) => ({ ...credential, ...invalid }));
    assert.equal(await router.ready("codex", [alpha, beta]), false);
    const request = event(url, "openai");
    await router.request(request);
    assert.equal(request.request.headers.get("authorization"), "Bearer native");
  }
  assert.equal(await (await fixture()).ready("codex", [alpha, beta]), true);
});

test("Просроченный OAuth не выключает две действующие подписки", async () => {
  const labels = [alphaLabel, betaLabel, "third@three.invalid"];
  const order = [alpha, beta, "2"];
  const router = await fixture(c => c.access === "codex-0" ? { ...c, expires: 0 } : c, labels);
  assert.equal(await router.ready("codex", order), true);
  const item = event("https://chatgpt.com/backend-api/codex/responses", "openai");
  await router.request(item);
  assert.equal(item.request.headers.get("authorization"), "Bearer codex-1");
});

test("Две метки одного Codex OAuth-аккаунта не считаются резервом", async () => {
  const router = await fixture((credential) => ({ ...credential, metadata: { accountId: "same-account" } }));
  assert.equal(await router.ready("codex", [alpha, beta]), false);
  const codex = () => event("https://chatgpt.com/backend-api/codex/responses", "openai");
  const first = codex();
  await router.request(first);
  assert.equal(first.request.headers.get("authorization"), "Bearer codex-0");
  await router.response({ ...first, response: new Response(null, { status: 429 }) });
  const next = codex();
  await router.request(next);
  assert.equal(next.request.headers.get("authorization"), "Bearer native");
});

test("Параллельный и запоздалый 429 охлаждает только аккаунт исходного Request", async () => {
  const router = await fixture();
  const first = event();
  const late = event();
  await Promise.all([router.request(first), router.request(late)]);
  assert.equal(first.request.headers.get("authorization"), "Bearer go-0");
  assert.equal(late.request.headers.get("authorization"), "Bearer go-0");
  const unaffiliated = event();
  await router.response({ ...unaffiliated, response: new Response(null, { status: 429 }) });
  const unaffected = event();
  await router.request(unaffected);
  assert.equal(unaffected.request.headers.get("authorization"), "Bearer go-0");

  await router.response({ ...first, response: new Response(null, { status: 429 }) });
  const next = event();
  await router.request(next);
  assert.equal(next.request.headers.get("authorization"), "Bearer go-1");
  await router.response({ ...late, response: new Response(null, { status: 429 }) });
  const another = event();
  await router.request(another);
  assert.equal(another.request.headers.get("authorization"), "Bearer go-1");
  assert.equal(another.request.headers.get("x-opencode-session"), "fixture");
  assert.equal(await another.request.text(), "immutable model request");
  assert.deepEqual(another.model, { providerID: "opencode-go", id: "fixture-model", variant: "max" });
});

test("HTTP-маршрут не подставляет учётные данные в чужой URL или служебный запрос", async () => {
  const router = await fixture();
  for (const item of [
    event("https://opencode.ai.invalid/inference/go/openai/v1/chat/completions"),
    event("http://opencode.ai/inference/go/openai/v1/chat/completions"),
    event("https://opencode.ai/inference/go/v1/usage"),
    event(goUrl, "other"),
    event(goUrl, "opencode-go", "title"),
  ]) {
    await router.request(item);
    assert.equal(item.request.headers.get("authorization"), "Bearer native");
  }
});

test("Штатный повтор после Retry-After использует резервное подключение", async (context) => {
  let now = Date.now();
  context.mock.method(Date, "now", () => now);
  const router = await fixture();
  const first = event();
  await router.request(first);
  await router.response({
    ...first,
    response: new Response(null, { status: 429, headers: { "retry-after": "2" } }),
  });
  now += 30 * 60_000 - 1;
  const retry = event();
  await router.request(retry);
  assert.equal(retry.request.headers.get("authorization"), "Bearer go-1");
});

test("Codex меняет OAuth и account id вместе, лимит Go его не затрагивает", async () => {
  const router = await fixture();
  const go = event();
  await router.request(go);
  await router.response({ ...go, response: new Response(null, { status: 429 }) });
  const codex = event("https://chatgpt.com/backend-api/codex/responses", "openai");
  await router.request(codex);
  assert.equal(codex.request.headers.get("authorization"), "Bearer codex-0");
  assert.equal(codex.request.headers.get("chatgpt-account-id"), "account-0");
  await router.response({ ...codex, response: new Response(null, { status: 429 }) });
  const retry = event("https://chatgpt.com/backend-api/codex/responses", "openai");
  await router.request(retry);
  assert.equal(retry.request.headers.get("authorization"), "Bearer codex-1");
  assert.equal(retry.request.headers.get("chatgpt-account-id"), "account-1");
});

test("Миграция короткой метки требует единственного полного совпадения", () => {
  const connections = [
    { id: alpha, label: alphaLabel },
    { id: beta, label: betaLabel },
    { id: "2", label: "other@one.invalid" },
  ];
  assert.equal(migrateLegacyOrder(["same"], connections), undefined);
  assert.deepEqual(migrateLegacyOrder([alphaLabel, "other@one.invalid"], connections), [
    alpha, "2",
  ]);
  assert.deepEqual(migrateLegacyOrder([beta, alpha], connections), [beta, alpha]);
  assert.equal(migrateLegacyOrder(["unknown"], connections), undefined);
});

test("Codex повторяет отказ в модели на резерве по HTTP и WebSocket", async (context) => {
  for (const transport of ["http", "ws"]) {
    await context.test(transport, async () => {
      const router = await fixture();
      const model = { providerID: "openai", id: "fixture-model", variant: "high" };
      const metadata = { agent: "build", sessionID: "model-test", kind: "primary" };
      const error = {
        code: "model_not_found",
        message: "The 'fixture-model' model is not supported when using Codex with a ChatGPT account.",
      };
      const send = async (ref = model) => {
        if (transport === "http") {
          const item = { ...event("https://chatgpt.com/backend-api/codex/responses", "openai"), ...metadata, model: ref };
          await router.request(item);
          return { item, auth: item.request.headers.get("authorization") };
        }
        const item = { ...metadata, model: ref, url: "wss://chatgpt.com/backend-api/codex/responses", headers: {} };
        await router.handshake(item);
        router.send({ ...item, frame: JSON.stringify({ type: "response.create", model: ref.id }) });
        return { item, auth: item.headers.authorization };
      };
      const reject = async ({ item }) => {
        if (transport === "http") await router.response({ ...item, response: Response.json({ error }, { status: 400 }) });
        else await router.receive({ ...item, frame: JSON.stringify({ type: "error", error }) });
      };
      const retry = async (message) => {
        const call = { ...metadata, model, error: { type: "provider.error", status: 400, message }, decision: { retry: false } };
        await router.retry(call);
        return call.decision;
      };
      const first = await send();
      assert.equal(first.auth, "Bearer codex-0");
      await reject(first);
      assert.deepEqual(await retry("Ordinary bad request"), { retry: false });
      assert.deepEqual(await retry(error.message), { retry: true, delay: 0 });
      const reserve = await send();
      assert.equal(reserve.auth, "Bearer codex-1");
      assert.deepEqual(reserve.item.model, model);
      await reject(reserve);
      assert.deepEqual(await retry(error.message), { retry: false });
      assert.equal((await send({ ...model, id: "other-model" })).auth, "Bearer codex-0");

      router.forget(metadata.sessionID);
      const concurrentFirst = await send();
      const concurrentSecond = await send();
      await reject(concurrentSecond);
      await reject(concurrentFirst);
      assert.deepEqual(await retry(error.message), { retry: false });
    });
  }
});

test("Codex WebSocket повторяет отказавший primary с резервным аккаунтом", async () => {
  const router = await fixture();
  const model = { providerID: "openai", id: "fixture-model", variant: "high" };
  const context = { sessionID: "first", agent: "build", kind: "primary", model };
  const handshake = () => ({
    ...context, url: "wss://chatgpt.com/backend-api/codex/responses",
    headers: { Authorization: "Bearer native" },
  });
  const initial = handshake();
  initial.headers["chatgpt-account-id"] = "account-0";
  initial.headers["X-Client-Request-ID"] = "native-id";
  await router.handshake(initial);
  assert.equal(initial.headers["x-client-request-id"], "native-id");
  router.send({ ...context, frame: JSON.stringify({ type: "response.create", model: model.id }) });
  await router.receive({ ...context, frame: JSON.stringify({ type: "response.completed" }) });
  router.forget(context.sessionID);
  const again = handshake();
  again.headers["x-client-request-id"] = "different-native-id";
  await router.handshake(again);
  assert.equal(again.headers["x-client-request-id"], "native-id");
  assert.equal(initial.headers.authorization, "Bearer codex-0");
  router.send({ ...context, frame: JSON.stringify({ type: "response.create", model: model.id }) });
  await router.receive({ ...context, kind: "title", frame: JSON.stringify({ type: "error", status: 429 }) });
  const unrelated = {
    ...context, sessionID: "another", attempt: 1,
    error: { type: "provider.rate-limit", status: 429 },
    decision: { retry: false },
  };
  await router.retry(unrelated);
  assert.deepEqual(unrelated.decision, { retry: false });
  await router.receive({ ...context, frame: JSON.stringify({ type: "error", status: 429, error: { code: "usage_limit_reached" } }) });
  const retry = { ...unrelated, sessionID: context.sessionID };
  await router.retry(retry);
  assert.deepEqual(retry.decision, { retry: true, delay: 0 });
  const reserve = handshake();
  await router.handshake(reserve);
  assert.equal(reserve.headers.authorization, "Bearer codex-1");
  assert.equal(reserve.headers["chatgpt-account-id"], "account-1");
  assert.notEqual(reserve.headers["x-client-request-id"], initial.headers["x-client-request-id"]);
  assert.deepEqual(reserve.model, initial.model);
  router.forget(context.sessionID);
  const nextTurn = handshake();
  await router.handshake(nextTurn);
  assert.equal(nextTurn.headers["x-client-request-id"], reserve.headers["x-client-request-id"]);
  router.forget(context.sessionID);
  router.removeSocket(context.sessionID);
  const recreated = handshake();
  recreated.headers["chatgpt-account-id"] = "account-1";
  recreated.headers["x-client-request-id"] = "new-session-id";
  await router.handshake(recreated);
  assert.equal(recreated.headers["x-client-request-id"], "new-session-id");
});

test("Codex WebSocket повторяет подтверждённый лимит своего ответа только до вывода", async (context) => {
  for (const [name, frames, output, shouldRetry] of [
    ["после response.created", [], [], true],
    ["после запоздалого отказа другого ответа", [
      { type: "response.failed", response: { id: "old", error: { code: "usage_limit_reached" }, output: [] } },
    ], [], true],
    ["после начала tool call", [
      { type: "response.output_item.added", item: { type: "function_call" } },
    ], [], false],
    ["после текстовой дельты", [
      { type: "response.output_text.delta", delta: "partial output" },
    ], [], false],
    ["при выводе в самом кадре отказа", [], [{ type: "message" }], false],
  ]) {
    await context.test(name, async () => {
      const router = await fixture();
      const route = {
        sessionID: "created", agent: "build", kind: "primary",
        model: { providerID: "openai", id: "fixture-model", variant: "high" },
      };
      const handshake = () => ({
        ...route, url: "wss://chatgpt.com/backend-api/codex/responses",
        headers: { authorization: "Bearer native" },
      });
      const retry = () => ({ ...route, error: { type: "provider.rate-limit", status: 429 }, decision: { retry: false } });
      const receive = (frame) => router.receive({ ...route, frame: JSON.stringify(frame) });
      await router.handshake(handshake());
      router.send({ ...route, frame: JSON.stringify({ type: "response.create", model: route.model.id }) });
      await receive({ type: "response.created", response: { id: "current", output: [] } });
      for (const frame of frames) {
        await receive(frame);
        if (frame.type === "response.failed") {
          const stale = retry();
          await router.retry(stale);
          assert.deepEqual(stale.decision, { retry: false });
        }
      }
      await receive({ type: "response.failed", response: { id: "current", error: { code: "usage_limit_reached" }, output } });
      const next = retry();
      await router.retry(next);
      assert.deepEqual(next.decision, shouldRetry ? { retry: true, delay: 0 } : { retry: false });
      const reserve = handshake();
      await router.handshake(reserve);
      assert.equal(reserve.headers.authorization, shouldRetry ? "Bearer codex-1" : "Bearer codex-0");
    });
  }
});

test("Пересекающиеся попытки одной сессии не переключают чужой запрос по запоздалому лимиту", async () => {
  const router = await fixture();
  const context = {
    sessionID: "overlap", agent: "build", kind: "primary",
    model: { providerID: "openai", id: "fixture-model", variant: "high" },
  };
  const handshake = (sessionID = context.sessionID) => ({
    ...context, sessionID, url: "wss://chatgpt.com/backend-api/codex/responses",
    headers: { authorization: "Bearer native" },
  });
  const first = handshake();
  await router.handshake(first);
  router.send({ ...context, frame: JSON.stringify({ type: "response.create", model: context.model.id }) });
  const overlapping = handshake();
  await router.handshake(overlapping);
  assert.equal(overlapping.headers.authorization, "Bearer native");
  await router.receive({ ...context, frame: JSON.stringify({ type: "error", status: 429 }) });
  const retry = { ...context, error: { type: "provider.rate-limit", status: 429 }, decision: { retry: false } };
  await router.retry(retry);
  assert.deepEqual(retry.decision, { retry: false });
  const other = handshake("independent");
  await router.handshake(other);
  assert.equal(other.headers.authorization, "Bearer codex-0");
});

test("Новый провайдер: нативный выбор подключения по метке без email и пауза до границы TTL", async t => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const connections = ["team", "personal"].map((label,i) => ({label,id:String(i),type:"credential",method:i ? "key" : "oauth"}));
  let active = connections[0];
  const activations = [];
  const hooks = nativePriority("provider:third", {get:async()=>["team","personal"]}, {
    get: async({integrationID})=>{ assert.equal(integrationID,"third"); return {data:{connections}} },
    connection:{active:async()=>active}
  }, async id=>{ active=connections.find(c=>c.id===id); activations.push(id); });
  const first = {...event(),agent:"test",sessionID:"first"};
  await hooks.prepare(first);
  await hooks.request(first);
  await hooks.response({...first,response:new Response(null,{status:429})});
  const retry = {...first,error:{type:"provider.rate-limit"},decision:{retry:false}};
  await hooks.retry(retry);
  assert.deepEqual(retry.decision,{retry:true,delay:0});
  for (const ms of [30_000, 30 * 60_000 - 30_001]) {
    now += ms;
    await hooks.prepare({...first,sessionID:"another"});
    assert.equal(active.id,"1");
  }
  now++;
  await hooks.prepare(first);
  assert.deepEqual(activations,["1","0"]);
});

test("Обычный Codex WebSocket 429 не возвращает аккаунт до конца 30 минут", async t => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const router = await fixture();
  const event = {sessionID:"start",agent:"test",kind:"primary",model:{providerID:"openai",id:"fixture"}};
  async function pick(sessionID) {
    const call = {...event,sessionID,url:"wss://chatgpt.com/backend-api/codex/responses",headers:{}};
    await router.handshake(call);
    return call.headers["chatgpt-account-id"];
  }
  assert.equal(await pick("start"),"account-0");
  router.send({...event,frame:JSON.stringify({type:"response.create",model:"fixture"})});
  await router.receive({...event,frame:JSON.stringify({type:"error",status:429,error:{code:"rate_limit_exceeded"}})});
  now+=30*60_000-1;
  assert.equal(await pick("before"),"account-1");
  now++;
  assert.equal(await pick("after"),"account-0");
});

test("Панель определяет Go отдельно по ключу и OAuth в общей группе OpenCode", async t => {
  const loader = registerHooks({
    resolve(name, context, next) {
      if (name !== "@opencode/plugin/rpc") return next(name, context);
      return { shortCircuit: true, url: "data:text/javascript,export const Rpc = { define: x => x }" };
    },
  });
  t.after(() => loader.deregister());
  const { default: plugin } = await import("../dist/index.js");
  const previous = process.env.XDG_CONFIG_HOME;
  const dir = mkdtempSync(join(tmpdir(), "fallback-go-"));
  mkdirSync(join(dir, "opencode"));
  writeFileSync(join(dir, "opencode", "opencode.json"), JSON.stringify({ plugins: [{ package: "opencode-subscription-fallback" }] }));
  process.env.XDG_CONFIG_HOME = dir;
  t.after(() => { if (previous === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = previous; });
  const connections = [alpha, beta].map((label, i) => ({
    label, id: String(i), method: i ? "oauth" : "key", type: "credential",
  }));
  const provider = "provider:opencode";
  let rpc;
  const dispose = await plugin.setup({
    options: { accountOrder: { [provider]: [beta, alpha] } },
    storage: { async get() {} },
    provider: { async list() { return { data: [{ id: "opencode-go", integrationID: "opencode" }] }; } },
    integration: {
      async list() { return { data: [{ id: "opencode", name: "OpenCode", connections }] }; },
      async get() { return { data: { connections } }; },
      connection: { async resolve({ method }) {
        return method === "key" ? { type: "key", key: "demo-key" } :
          { type: "oauth", access: "demo-oauth", expires: Date.now() + 60000, metadata: { orgID: "demo" } };
      } },
    },
    event: { async *subscribe() {} },
    rpc: { async register(_, methods) { rpc = methods; } },
  });
  t.after(dispose);
  let denied = false;
  const requests = t.mock.method(globalThis, "fetch", async (_, { headers }) => {
    if (headers.Authorization === "Bearer demo-key") {
      if (denied) return new Response(null, { status: 403 });
      return Response.json({ usage: { rolling: { status: "ok", percent: 0 } } });
    }
    return Response.json({ usage: { weekly: { status: "rate-limited" } } });
  });
  assert.deepEqual(await rpc.providers({}), [{ provider, title: "OpenCode" }]);
  const result = await rpc.get({ provider });
  assert.deepEqual(result.plans, { [alpha]: "OpenCode Go", [beta]: "OpenCode Go" });
  assert.deepEqual(result.order, [beta, alpha]);
  assert.equal(result.routing, false);
  assert.deepEqual(requests.mock.calls.map(({ arguments: [url, opts] }) =>
    [url, opts.redirect, opts.headers.Authorization, opts.headers["x-opencode-org-id"]]), [
    ["https://opencode.ai/zen/go/v1/usage", "error", "Bearer demo-key", undefined],
    ["https://opencode.ai/zen/go/v1/usage", "error", "Bearer demo-oauth", "demo"],
  ]);
  denied = true;
  assert.deepEqual((await rpc.get({ provider })).plans, { [beta]: "OpenCode Go" });
  assert.deepEqual((await rpc.get({ provider: "provider:other" })).plans, {});
  assert.equal(requests.mock.callCount(), 4);
});

test("Go пропускает частный Console, просроченный OAuth и неподтверждённые квоты", async t => {
  const signal = new AbortController().signal;
  const request = t.mock.method(globalThis, "fetch", async () => Response.json({ usage: {} }));
  const key = { type: "key", key: "demo" };
  assert.equal(await openCodePlan({ ...key, metadata: { server: "https://console.example.invalid" } }, signal), undefined);
  assert.equal(await openCodePlan({ type: "oauth", access: "demo", expires: 1, metadata: { orgID: "demo" } }, signal), undefined);
  assert.equal(request.mock.callCount(), 0);
  assert.equal(await openCodePlan(key, signal), undefined);
  request.mock.mockImplementation(async () => { throw Error("offline"); });
  assert.equal(await openCodePlan(key, signal), undefined);
});

test("Истёкший токен одного аккаунта не выключает переключение между остальными", async () => {
  const third = "same@three.invalid";
  const thirdID = "2";
  const state = new Map();
  const settings = createPrioritySettings({
    async read(key) { return state.get(key); },
    async write(key, value) { state.set(key, value); },
  });
  await settings.save("codex", [alpha, thirdID, beta]);
  const accounts = [
    { label: alphaLabel, id: alpha, type: "credential", method: "oauth" },
    { label: third, id: thirdID, type: "credential", method: "oauth" },
    { label: betaLabel, id: beta, type: "credential", method: "oauth" },
  ];
  const warnings = [];
  const router = createSubscriptionRouter(settings, {
    async get() { return { data: { connections: accounts } }; },
    connection: { async resolve(row) {
      return { type: "oauth", methodID: "chatgpt-browser", access: `codex-${row.id}`,
        expires: row.id === thirdID ? 0 : Date.now() + 10000, metadata: { accountId: `account-${row.id}` } };
    } },
  }, message => warnings.push(message));
  assert.equal(await router.ready("codex", [alpha, thirdID, beta]), true);
  assert.equal(warnings.length, 1);
  assert.equal(await router.ready("codex", [alpha, thirdID]), false);
});

test("Codex WebSocket не меняет request id и сокет, пока аккаунт тот же", async () => {
  const router = await fixture();
  const model = { providerID: "openai", id: "fixture-model", variant: "high" };
  const handshake = (sessionID, headers = { Authorization: "Bearer native", "X-Client-Request-Id": "native-id" }) => ({
    sessionID, agent: "build", kind: "primary", model, url: "wss://chatgpt.com/backend-api/codex/responses", headers,
  });
  const done = (event) => router.receive({ ...event, frame: JSON.stringify({ type: "response.completed" }) });
  const send = (event) => router.send({ ...event, frame: JSON.stringify({ type: "response.create", model: model.id }) });
  const first = handshake("same");
  await router.handshake(first);
  assert.equal(first.headers.authorization, "Bearer codex-0");
  assert.equal(first.headers["X-Client-Request-Id"], undefined);
  const id = first.headers["x-client-request-id"];
  assert.ok(id && id !== "native-id");
  send(first);
  await done(first);
  const second = handshake("same");
  await router.handshake(second);
  assert.equal(second.headers["x-client-request-id"], id);
  assert.equal(second.headers.authorization, "Bearer codex-0");

  const native = { authorization: "Bearer codex-0", "chatgpt-account-id": "account-0", "x-client-request-id": "native-id" };
  const untouched = handshake("native", { ...native });
  await router.handshake(untouched);
  assert.deepEqual(untouched.headers, native);
});

test("Ротация аккаунта выполняется один раз на событие, кто бы ни вызвал её первым", async () => {
  const { rotation } = await import("../dist/rotation.js");
  let calls = 0;
  const switched = rotation(["openai"], async event => { calls++; event.decision = { retry: true, delay: 0 }; });
  const event = { model: { providerID: "openai", id: "m" }, decision: { retry: true, delay: 5 } };
  assert.equal(await switched(event), true);
  event.decision = { retry: true, delay: 7 };
  assert.equal(await switched(event), true);
  assert.deepEqual(event.decision, { retry: true, delay: 7 });
  assert.equal(calls, 1);
  assert.equal(await switched({ model: { providerID: "other", id: "m" }, decision: { retry: false } }), false);
  const exhausted = rotation(["openai"], async event => { event.decision = { retry: false }; });
  assert.equal(await exhausted({ model: { providerID: "openai", id: "m" }, decision: { retry: true, delay: 5 } }), false);
  const untouched = rotation(["openai"], async () => {});
  assert.equal(await untouched({ model: { providerID: "openai", id: "m" }, decision: { retry: true, delay: 5 } }), false);
});

test("Нечитаемый opencode.json не ломает загрузку плагина: предупреждение и порядок из параметров", async t => {
  const loader = registerHooks({
    resolve(name, context, next) {
      if (name !== "@opencode/plugin/rpc") return next(name, context);
      return { shortCircuit: true, url: "data:text/javascript,export const Rpc = { define: x => x }" };
    },
  });
  t.after(() => loader.deregister());
  const { default: plugin } = await import("../dist/index.js");
  const previous = process.env.XDG_CONFIG_HOME;
  const dir = mkdtempSync(join(tmpdir(), "fallback-broken-"));
  mkdirSync(join(dir, "opencode"));
  writeFileSync(join(dir, "opencode", "opencode.json"), '{ "plugins": [ { "package": "opencode-subscription-fallback" ');
  process.env.XDG_CONFIG_HOME = dir;
  t.after(() => { if (previous === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = previous; });
  const warnings = t.mock.method(console, "warn", () => {});
  const accounts = [alphaLabel, betaLabel].map((label, id) => ({ label, id: String(id), type: "credential", method: "oauth" }));
  const persisted = [];
  const hooks = new Map();
  const dispose = await plugin.setup({
    options: { enabledProviders: ["codex", "provider:missing"], accountOrder: { codex: [alphaLabel, betaLabel] } },
    storage: { async get() {}, async set(key, value) { persisted.push([key, [...value]]); } },
    provider: { async list() { throw Error("catalog offline"); } },
    integration: {
      async get() { return { data: { connections: accounts } }; },
      connection: { async resolve({ id }) {
        return { type: "oauth", methodID: "chatgpt-browser", access: `token-${id}`, expires: Date.now() + 60000, metadata: { accountId: `account-${id}` } };
      } },
    },
    session: { async hook(name, handler, { providerID }) { if (providerID === "openai") hooks.set(name, handler); } },
    rpc: { async register() {} },
    event: { async *subscribe() {} },
  });
  t.after(dispose);
  assert.ok(hooks.has("http.request"));
  assert.ok(warnings.mock.calls.some(({ arguments: [text] }) => text.includes("opencode.json")));
  assert.deepEqual(persisted, [["subscription-fallback.priority.codex.v1", [alpha, beta]]]);
});
