import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";

test("Боковая панель меняет серверный порядок только после сохранения", async (t) => {
  const loader = registerHooks({ resolve(name, ctx, next) {
    return name === "@opencode/plugin/rpc"
      ? { shortCircuit: true, url: "data:text/javascript,export const Rpc={define:x=>x}" }
      : next(name, ctx);
  } });
  t.after(() => loader.deregister());
  const { default: backend } = await import("../dist/index.js");
  const labels = ["same@one.invalid", "same@two.invalid"];
  const state = new Map(["go", "codex"].map(p => [`subscription-fallback.priority.${p}.v1`, [...labels]]));
  let fail = false;
  let methods, request;
  await backend.setup({
    options: { enabledProviders: ["go"] },
    storage: { get: key => state.get(key), set(key, value) {
      if (fail) throw Error("Bearer private-fixture");
      state.set(key, value);
    } },
    rpc: { register: (_, handlers) => { methods = handlers; } },
    integration: {
      get: () => ({ data: { connections: labels.map((label, i) => ({ label, type: "credential", id: String(i) })) } }),
      connection: { resolve: async ({ id }) => ({ type: "key", key: "fixture-" + id }) },
    },
    session: { hook: (name, fn) => { if (name === "http.request") request = fn; } },
  });
  const module = { exports: null };
  const source = readFileSync(new URL("../plugins/subscription-fallback/init.js", import.meta.url), "utf8");
  Function("require", "module", source)(name => name === "@opencode/ui"
    ? { button: props => props } : { defineWindow: fn => fn }, module);
  let choices, slot;
  const screens = [];
  const services = {
    Sessions: { Routed: () => ({ serverId: "fixture", directory: "/project" }) },
    Server: { async RpcAsync(id, method, input, options) {
      assert.equal(id, "subscription-fallback-priority");
      assert.deepEqual(options, { server: "fixture", directory: "/project" });
      return { ok: true, json: await methods[method](input) };
    } },
    Dialog: { SelectAsync(spec) {
      screens.push(spec);
      const value = choices.shift();
      if (value != null) assert.ok(spec.options.some(option => option.value === value));
      return value;
    }, AlertAsync(spec) { screens.push(spec); } },
  };
  module.exports({ GetService: name => services[name], AddSlot: spec => { slot = spec; } });
  assert.equal(slot.at, "sidebar.section");
  async function open(...answers) {
    choices = answers;
    screens.length = 0;
    await slot.render({}, { server: "fixture" }).onPress();
    assert.equal(choices.length, 0);
    assert.doesNotMatch(JSON.stringify(screens), /same@|one\.invalid|two\.invalid|Bearer|private-fixture/);
  }
  await open("go", "1", "0", null);
  const initial = screens[1].options.slice(0, 2).map(o => o.label);
  assert.notEqual(initial[0], initial[1]);
  assert.deepEqual(state.get("subscription-fallback.priority.go.v1"), labels);
  fail = true;
  await open("go", "1", "0", "save");
  assert.match(screens.at(-1).body, /не удалось/i);
  assert.deepEqual(state.get("subscription-fallback.priority.go.v1"), labels);
  fail = false;
  await open("go", "1", "0", "save");
  await open("go", null);
  assert.deepEqual(screens[1].options.slice(0, 2).map(o => o.label), initial.reverse());
  assert.deepEqual(state.get("subscription-fallback.priority.codex.v1"), labels);
  const event = { kind: "primary", model: { providerID: "opencode-go", id: "fixture" },
    request: new Request("https://opencode.ai/inference/go/openai/v1/chat/completions", {
      method: "POST", headers: { authorization: "Bearer native" },
    }) };
  await request(event);
  assert.equal(event.request.headers.get("authorization"), "Bearer fixture-1");
});
