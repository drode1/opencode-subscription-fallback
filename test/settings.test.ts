import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readlinkSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readConfigOrder, saveConfigOrder } from "../dist/config.js";
import { createPrioritySettings } from "../dist/settings.js";
import { editSubscriptionPriority } from "../dist/settings-ui.js";

const goKey = "subscription-fallback.priority.go.v1";
const firstID = "connection-1";
const secondID = "connection-2";

function fixture(values = new Map<string, unknown>()) {
  const writes: string[] = [];
  const storage = {
    async read(key: string) {
      return values.get(key);
    },
    async write(key: string, value: readonly string[]) {
      values.set(key, [...value]);
      writes.push(key);
    },
  };
  return { storage, writes };
}

test("Диалог сохраняет стабильные ID отдельно для каждого провайдера", async () => {
  const { storage, writes } = fixture(new Map([[goKey, [firstID, secondID]]]));
  const settings = createPrioritySettings(storage);
  await settings.save("codex", [firstID]);
  const selections = ["1", "0", "save"];
  const displayed = [];

  await editSubscriptionPriority("go", settings, {
    async select(_title, options) {
      displayed.push(options.map(({ title }) => title));
      return selections.shift();
    },
  });

  assert.deepEqual(displayed, [
    [firstID, secondID, "Сохранить"],
    [`1. ${firstID}`, `2. ${secondID}`],
    [secondID, firstID, "Сохранить"],
  ]);
  const reopened = createPrioritySettings(storage);
  assert.deepEqual(await reopened.get("go"), [secondID, firstID]);
  assert.deepEqual(await reopened.get("codex"), [firstID]);
  assert.deepEqual(writes, ["subscription-fallback.priority.codex.v1", goKey]);
});

test("Закрытие диалога после перестановки не сохраняет черновик", async () => {
  const { storage, writes } = fixture(new Map([[goKey, [firstID, secondID]]]));
  const settings = createPrioritySettings(storage);
  const selections = ["1", "0"];

  await editSubscriptionPriority("go", settings, {
    async select() {
      return selections.shift();
    },
  });

  assert.deepEqual(await settings.get("go"), [firstID, secondID]);
  assert.deepEqual(writes, []);
});

test("Пустой и повторяющийся ID отклоняются до записи", async () => {
  const { storage, writes } = fixture(new Map([[goKey, [firstID, secondID]]]));
  const settings = createPrioritySettings(storage);

  await assert.rejects(settings.save("go", [firstID, ""]), /непустой строкой/);
  await assert.rejects(settings.save("go", [firstID, firstID]), /повторяется ID/);
  assert.deepEqual(await settings.get("go"), [firstID, secondID]);
  assert.deepEqual(writes, []);
});

test("Пустой сохранённый ID отклоняется при чтении", async () => {
  const { storage, writes } = fixture(new Map([[goKey, [""]]]));
  const settings = createPrioritySettings(storage);

  await assert.rejects(settings.get("go"), /непустой строкой/);
  assert.deepEqual(await storage.read(goKey), [""]);
  assert.deepEqual(writes, []);
});

test("Новое подключение попадает в сохранённый порядок только после явного добавления", async () => {
  const { storage, writes } = fixture(new Map([[goKey, [firstID]]]));
  const settings = createPrioritySettings(storage);
  const actions = ["add", secondID, "1", "0", "save"];
  await editSubscriptionPriority("go", settings, {
    async select(_title, options) {
      const action = actions.shift();
      assert.ok(options.some(({ value }) => value === action), `${action} отсутствует в диалоге`);
      return action;
    },
  }, [firstID, secondID]);
  assert.deepEqual(await settings.get("go"), [secondID, firstID]);
  assert.deepEqual(writes, [goKey]);
});

test("Отмена после добавления нового подключения сохраняет прежний порядок", async () => {
  const { storage, writes } = fixture(new Map([[goKey, [firstID]]]));
  const settings = createPrioritySettings(storage);
  const actions = ["add", secondID];
  await editSubscriptionPriority("go", settings, {
    async select() { return actions.shift(); },
  }, [firstID, secondID]);
  assert.deepEqual(await settings.get("go"), [firstID]);
  assert.deepEqual(writes, []);
});

test("Чтение видит смену цели симлинка, сохранение меняет только текущую цель", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "fallback-order-"));
  const previous = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = previous;
  });
  const folder = join(dir, "opencode");
  mkdirSync(folder);
  const path = join(folder, "opencode.json");
  await assert.rejects(readConfigOrder("codex"), { code: "ENOENT" });
  const order = [firstID, secondID];
  const reversed = [secondID, firstID];
  const config = (codex: string[]) => JSON.stringify({
    plugins: [{ package: "opencode-subscription-fallback", options: { accountOrder: { codex } } }],
  });
  const first = join(folder, "first.json");
  const second = join(folder, "second.json");
  writeFileSync(first, config(order));
  writeFileSync(second, config(reversed));
  symlinkSync("first.json", path);
  assert.deepEqual(await readConfigOrder("codex"), order);
  const replacement = join(folder, "replacement");
  symlinkSync("second.json", replacement);
  renameSync(replacement, path);
  assert.deepEqual(await readConfigOrder("codex"), reversed);
  await saveConfigOrder("codex", order);
  assert.equal(readlinkSync(path), "second.json");
  assert.equal(readFileSync(first, "utf8"), config(order));
  assert.deepEqual(await readConfigOrder("codex"), order);
});

test("opencode.json с комментариями и висячими запятыми читается и сохраняется без потери комментариев", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "fallback-jsonc-"));
  const previous = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = previous;
  });
  mkdirSync(join(dir, "opencode"));
  const path = join(dir, "opencode", "opencode.json");
  const text = `\uFEFF{
  // Отключённые плагины
  "plugins": [
    // { "package": "opencode-other" },
    { "package": "opencode-other-2", "options": { "url": "http://x//y", "note": "/* not a comment */" } },
    {
      "package": "opencode-subscription-fallback", /* закреплённая версия */
      "options": {
        "accountOrder": { "go": ["${firstID}", "${secondID}",], },
      },
    },
  ],
}
`;
  writeFileSync(path, text);
  assert.deepEqual(await readConfigOrder("go"), [firstID, secondID]);
  await saveConfigOrder("codex", [secondID, firstID]);
  const saved = readFileSync(path, "utf8");
  for (const part of ["// Отключённые плагины", '// { "package": "opencode-other" },', "/* закреплённая версия */", '"/* not a comment */"', "http://x//y"]) {
    assert.ok(saved.includes(part), part);
  }
  assert.deepEqual(await readConfigOrder("go"), [firstID, secondID]);
  assert.deepEqual(await readConfigOrder("codex"), [secondID, firstID]);

  writeFileSync(path, `{
  "plugins": [
    {
      "package": "opencode-subscription-fallback" // без options
    }, // запятая
  ]
}
`);
  await saveConfigOrder("go", [firstID, secondID]);
  const inserted = readFileSync(path, "utf8");
  assert.ok(inserted.includes("// без options") && inserted.includes("// запятая"));
  assert.deepEqual(await readConfigOrder("go"), [firstID, secondID]);

  writeFileSync(path, '{"plugins":[{"package":"opencode-subscription-fallback"}]}');
  await saveConfigOrder("go", [firstID]);
  assert.deepEqual(await readConfigOrder("go"), [firstID]);
});
