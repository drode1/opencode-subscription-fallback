import assert from "node:assert/strict";
import test from "node:test";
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
