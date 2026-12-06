const LOCAL_ATOM = /^[a-z0-9!#$%&'*+\/=?^_`{|}~-]+$/i;
const DOMAIN_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
function storageKey(provider) {
    switch (provider) {
        case "codex":
        case "go":
            return `subscription-fallback.priority.${provider}.v1`;
        default:
            throw new Error("Неизвестный провайдер подписки.");
    }
}
export function emailKey(label) {
    const error = "Укажите полный email в метке подключения.";
    if (typeof label !== "string" || label.length > 254) {
        throw new Error(error);
    }
    const parts = label.split("@");
    if (parts.length !== 2) {
        throw new Error(error);
    }
    const [local, domain] = parts;
    const domainLabels = domain.split(".");
    if (local.length > 64 ||
        !local.split(".").every((part) => LOCAL_ATOM.test(part)) ||
        domainLabels.length < 2 ||
        !domainLabels.every((part) => DOMAIN_LABEL.test(part))) {
        throw new Error(error);
    }
    return `${local}@${domain.toLowerCase()}`;
}
function validateOrder(value) {
    if (!Array.isArray(value)) {
        throw new Error("Приоритет должен быть списком полных email.");
    }
    const keys = new Set();
    const order = [];
    for (const label of value) {
        const key = emailKey(label);
        if (keys.has(key)) {
            throw new Error("В приоритете повторяется email.");
        }
        keys.add(key);
        order.push(label);
    }
    return order;
}
export function createPrioritySettings(storage) {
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
export function migrateLegacyOrder(value, labels) {
    if (!Array.isArray(value) || !value.length) {
        return;
    }
    const result = [];
    for (const entry of value) {
        if (typeof entry !== "string") {
            return;
        }
        const legacy = entry.trim().toLowerCase();
        if (!legacy) {
            return;
        }
        const matches = labels.filter((label) => {
            const key = label.trim().toLowerCase();
            return key === legacy || (!legacy.includes("@") && key.startsWith(`${legacy}@`));
        });
        if (matches.length !== 1) {
            return;
        }
        result.push(matches[0]);
    }
    try {
        return validateOrder(result);
    }
    catch {
        return;
    }
}
