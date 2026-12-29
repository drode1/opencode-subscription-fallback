export type SubscriptionProvider = "codex" | "go" | `provider:${string}`;
export interface PriorityStorage {
    read(key: string, provider: SubscriptionProvider): Promise<unknown>;
    write(key: string, value: readonly string[], provider: SubscriptionProvider): Promise<void>;
}
export interface PrioritySettings {
    get(provider: SubscriptionProvider): Promise<readonly string[]>;
    save(provider: SubscriptionProvider, order: unknown): Promise<void>;
}
export declare function createPrioritySettings(storage: PriorityStorage): PrioritySettings;
export interface LegacyConnection {
    id: string;
    label: string;
}
export declare function migrateLegacyOrder(value: unknown, connections: readonly LegacyConnection[]): string[] | undefined;
