export declare function resolveSubscriptionSidecarPath(): string;
/** Stops the process of a plugin that is being unloaded. Another folder that still works starts its own. */
export declare function releaseSubscriptionSidecar(): void;
export declare function subscriptionCoreRoute(input: {
    providerID: string;
    transport: "http" | "ws";
    kind: string;
    method: string;
    url: string;
}): Promise<string | undefined>;
export declare function subscriptionCoreRetryDelay({ headers }: Pick<Response, "headers">, now: number): Promise<number>;
export declare function subscriptionCoreCodexReset(now: number, error?: {
    resets_at?: unknown;
    resets_in_seconds?: unknown;
} | null, headers?: Headers): Promise<number>;
