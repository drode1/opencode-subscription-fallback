import type { PrioritySettings, SubscriptionProvider } from "./settings.js";

export interface PriorityOption {
  title: string;
  value: string;
}

export interface PriorityDialog {
  select(title: string, options: readonly PriorityOption[]): Promise<string | undefined>;
}

export async function editSubscriptionPriority(
  provider: SubscriptionProvider,
  settings: PrioritySettings,
  dialog: PriorityDialog,
  connected: readonly string[] = [],
): Promise<void> {
  const order = [...await settings.get(provider)];
  const title = provider === "go" ? "Приоритет OpenCode Go" : provider === "codex" ? "Приоритет Codex" : `Приоритет ${provider.slice(9)}`;

  while (true) {
    const accounts = order.map((email, index) => ({ title: email, value: String(index) }));
    const available = connected.filter((email) => !order.includes(email));
    const action = await dialog.select(title, [
      ...accounts,
      ...(available.length ? [{ title: "Добавить подписку", value: "add" }] : []),
      { title: "Сохранить", value: "save" },
    ]);
    if (action === undefined) {
      return;
    }
    if (action === "save") {
      await settings.save(provider, order);
      return;
    }
    if (action === "add" && available.length) {
      const choice = await dialog.select("Выберите подписку для добавления", available.map((email) => ({ title: email, value: email })));
      if (choice && available.includes(choice)) order.push(choice);
      continue;
    }

    const from = accounts.findIndex(({ value }) => value === action);
    if (from === -1) {
      throw new Error("Неизвестная позиция подписки.");
    }

    const positions = accounts.map(({ title, value }, index) => ({
      title: `${index + 1}. ${title}`,
      value,
    }));
    const destination = await dialog.select("Выберите новую позицию", positions);
    if (destination === undefined) {
      continue;
    }

    const to = positions.findIndex(({ value }) => value === destination);
    if (to === -1) {
      throw new Error("Неизвестная позиция подписки.");
    }

    const [email] = order.splice(from, 1);
    order.splice(to, 0, email);
  }
}
