import type { RetryEvent } from "./subscription-fallback.js";
export type Rotate = (event: RetryEvent) => Promise<boolean>;
export declare const rotators: Set<Rotate>;
/** Wraps a retry hook so that it runs once per event, whoever calls first. True when another account takes over. */
export declare function rotation(providerIDs: readonly string[], retry: (event: RetryEvent) => Promise<void>): Rotate;
