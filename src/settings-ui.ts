import type { PrioritySettings, SubscriptionProvider } from "./settings.js";

export interface PriorityOption {
  title: string;
  value: string;
}

export interface PriorityDialog {
  select(title: string, options: readonly PriorityOption[]): Promise<string | undefined>;
}

export interface PriorityAccount {
  id: string;
  label: string;
}

type PriorityAccountInput = PriorityAccount | string;

function accountTitle(account: PriorityAccount): string {
  return account.label === account.id ? account.label : `${account.label} [${account.id}]`;
}

export async function editSubscriptionPriority(
  provider: SubscriptionProvider,
  settings: PrioritySettings,
  dialog: PriorityDialog,
  connected: readonly PriorityAccountInput[] = [],
): Promise<void> {
  const order = [...await settings.get(provider)];
  const accountsDirectory = connected.map((account) => typeof account === "string" ? { id: account, label: account } : account);
  const byID = new Map(accountsDirectory.map((account) => [account.id, account]));
  const title = provider === "go" ? "Приоритет OpenCode Go" : provider === "codex" ? "Приоритет Codex" : `Приоритет ${provider.slice(9)}`;

  while (true) {
    const accounts = order.map((id, index) => ({ title: accountTitle(byID.get(id) ?? { id, label: id }), value: String(index) }));
    const available = accountsDirectory.filter(({ id }) => !order.includes(id));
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
      const choice = await dialog.select("Выберите подписку для добавления", available.map((account) => ({ title: accountTitle(account), value: account.id })));
      if (choice && available.some(({ id }) => id === choice)) order.push(choice);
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
