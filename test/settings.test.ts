import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readlinkSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readConfigOrder, saveConfigOrder } from "../dist/config.js";
import { createPrioritySettings } from "../dist/settings.js";
import { editSubscriptionPriority } from "../dist/settings-ui.js";

const goKey = "subscription-fallback.priority.go.v1";
const firstEmail = "same@example.test";
const secondEmail = "same@example.invalid";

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

test("Диалог сохраняет перестановку полных email отдельно для каждого провайдера", async () => {
  const { storage, writes } = fixture(new Map([[goKey, [firstEmail, secondEmail]]]));
  const settings = createPrioritySettings(storage);
  await settings.save("codex", [firstEmail]);
  const selections = ["1", "0", "save"];
  const displayed = [];

  await editSubscriptionPriority("go", settings, {
    async select(_title, options) {
      displayed.push(options.map(({ title }) => title));
      return selections.shift();
    },
  });

  assert.deepEqual(displayed, [
    [firstEmail, secondEmail, "Сохранить"],
    [`1. ${firstEmail}`, `2. ${secondEmail}`],
    [secondEmail, firstEmail, "Сохранить"],
  ]);
  const reopened = createPrioritySettings(storage);
  assert.deepEqual(await reopened.get("go"), [secondEmail, firstEmail]);
  assert.deepEqual(await reopened.get("codex"), [firstEmail]);
  assert.deepEqual(writes, ["subscription-fallback.priority.codex.v1", goKey]);
});

test("Закрытие диалога после перестановки не сохраняет черновик", async () => {
  const { storage, writes } = fixture(new Map([[goKey, [firstEmail, secondEmail]]]));
  const settings = createPrioritySettings(storage);
  const selections = ["1", "0"];

  await editSubscriptionPriority("go", settings, {
    async select() {
      return selections.shift();
    },
  });

  assert.deepEqual(await settings.get("go"), [firstEmail, secondEmail]);
  assert.deepEqual(writes, []);
});

test("Короткая метка и повтор email отклоняются до записи", async () => {
  const { storage, writes } = fixture(new Map([[goKey, [firstEmail, secondEmail]]]));
  const settings = createPrioritySettings(storage);

  await assert.rejects(settings.save("go", [firstEmail, "same"]), /полный email/);
  await assert.rejects(settings.save("go", [firstEmail, "same@EXAMPLE.TEST"]), /повторяется/);
  assert.deepEqual(await settings.get("go"), [firstEmail, secondEmail]);
  assert.deepEqual(writes, []);
});

test("Сохранённая короткая метка не мигрирует при чтении", async () => {
  const { storage, writes } = fixture(new Map([[goKey, ["same"]]]));
  const settings = createPrioritySettings(storage);

  await assert.rejects(settings.get("go"), /полный email/);
  assert.deepEqual(await storage.read(goKey), ["same"]);
  assert.deepEqual(writes, []);
});

test("Новое подключение попадает в сохранённый порядок только после явного добавления", async () => {
  const { storage, writes } = fixture(new Map([[goKey, [firstEmail]]]));
  const settings = createPrioritySettings(storage);
  const actions = ["add", secondEmail, "1", "0", "save"];
  await editSubscriptionPriority("go", settings, {
    async select(_title, options) {
      const action = actions.shift();
      assert.ok(options.some(({ value }) => value === action), `${action} отсутствует в диалоге`);
      return action;
    },
  }, [firstEmail, secondEmail]);
  assert.deepEqual(await settings.get("go"), [secondEmail, firstEmail]);
  assert.deepEqual(writes, [goKey]);
});

test("Отмена после добавления нового подключения сохраняет прежний порядок", async () => {
  const { storage, writes } = fixture(new Map([[goKey, [firstEmail]]]));
  const settings = createPrioritySettings(storage);
  const actions = ["add", secondEmail];
  await editSubscriptionPriority("go", settings, {
    async select() { return actions.shift(); },
  }, [firstEmail, secondEmail]);
  assert.deepEqual(await settings.get("go"), [firstEmail]);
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
  const order = [firstEmail, secondEmail];
  const reversed = [secondEmail, firstEmail];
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
        "accountOrder": { "go": ["${firstEmail}", "${secondEmail}",], },
      },
    },
  ],
}
`;
  writeFileSync(path, text);
  assert.deepEqual(await readConfigOrder("go"), [firstEmail, secondEmail]);
  await saveConfigOrder("codex", [secondEmail, firstEmail]);
  const saved = readFileSync(path, "utf8");
  for (const part of ["// Отключённые плагины", '// { "package": "opencode-other" },', "/* закреплённая версия */", '"/* not a comment */"', "http://x//y"]) {
    assert.ok(saved.includes(part), part);
  }
  assert.deepEqual(await readConfigOrder("go"), [firstEmail, secondEmail]);
  assert.deepEqual(await readConfigOrder("codex"), [secondEmail, firstEmail]);

  writeFileSync(path, `{
  "plugins": [
    {
      "package": "opencode-subscription-fallback" // без options
    }, // запятая
  ]
}
`);
  await saveConfigOrder("go", [firstEmail, secondEmail]);
  const inserted = readFileSync(path, "utf8");
  assert.ok(inserted.includes("// без options") && inserted.includes("// запятая"));
  assert.deepEqual(await readConfigOrder("go"), [firstEmail, secondEmail]);

  writeFileSync(path, '{"plugins":[{"package":"opencode-subscription-fallback"}]}');
  await saveConfigOrder("go", [firstEmail]);
  assert.deepEqual(await readConfigOrder("go"), [firstEmail]);
});
