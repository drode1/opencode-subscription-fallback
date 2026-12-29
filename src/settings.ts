export type SubscriptionProvider = "codex" | "go" | `provider:${string}`;

export interface PriorityStorage {
  read(key: string, provider: SubscriptionProvider): Promise<unknown>;
  write(key: string, value: readonly string[], provider: SubscriptionProvider): Promise<void>;
}

export interface PrioritySettings {
  get(provider: SubscriptionProvider): Promise<readonly string[]>;
  save(provider: SubscriptionProvider, order: unknown): Promise<void>;
}

function storageKey(provider: SubscriptionProvider): string {
  switch (provider) {
    case "codex":
    case "go":
      return `subscription-fallback.priority.${provider}.v1`;
    default:
      if (/^provider:[a-zA-Z0-9_.-]+$/.test(provider)) return `subscription-fallback.priority.${provider}.v1`;
      throw new Error("Неизвестный провайдер подписки.");
  }
}

function validateOrder(value: unknown): string[] {
  if (!Array.isArray(value)) {
    throw new Error("Приоритет должен быть списком стабильных ID подключений.");
  }

  const ids = new Set<string>();
  const order: string[] = [];
  for (const valueEntry of value as unknown[]) {
    if (typeof valueEntry !== "string" || !valueEntry.trim() || /[\x00-\x1f]/.test(valueEntry)) {
      throw new Error("ID подключения должен быть непустой строкой.");
    }
    if (ids.has(valueEntry)) {
      throw new Error("В приоритете повторяется ID подключения.");
    }
    ids.add(valueEntry);
    order.push(valueEntry);
  }
  return order;
}

export function createPrioritySettings(storage: PriorityStorage): PrioritySettings {
  return {
    async get(provider) {
      const saved = await storage.read(storageKey(provider), provider);
      return saved === undefined ? [] : validateOrder(saved);
    },
    async save(provider, order) {
      const key = storageKey(provider);
      await storage.write(key, validateOrder(order), provider);
    },
  };
}

export interface LegacyConnection {
  id: string;
  label: string;
}

export function migrateLegacyOrder(value: unknown, connections: readonly LegacyConnection[]): string[] | undefined {
  if (!Array.isArray(value) || !value.length) {
    return;
  }
  const result: string[] = [];
  const used = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== "string") {
      return;
    }
    const legacy = entry.trim().toLowerCase();
    if (!legacy) {
      return;
    }
    const exactLabels = connections.filter(({ label }) => label.trim().toLowerCase() === legacy);
    const matches = exactLabels.length ? exactLabels : connections.filter(({ label }) => {
      const key = label.trim().toLowerCase();
      return !legacy.includes("@") && key.startsWith(`${legacy}@`);
    });
    const exact = connections.filter((connection) => connection.id === entry);
    if (exact.length === 1) {
      if (matches.some((connection) => connection.id !== exact[0].id)) {
        return;
      }
      if (used.has(exact[0].id)) return;
      used.add(exact[0].id);
      result.push(exact[0].id);
      continue;
    }
    if (exact.length > 1) {
      return;
    }
    if (matches.length !== 1) {
      return;
    }
    if (used.has(matches[0].id)) return;
    used.add(matches[0].id);
    result.push(matches[0].id);
  }
  try {
    return validateOrder(result);
  } catch {
    return;
  }
}
