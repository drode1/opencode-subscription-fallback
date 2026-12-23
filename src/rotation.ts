import type { RetryEvent } from "./subscription-fallback.js";

export type Rotate = (event: RetryEvent) => Promise<boolean>;

// Shared by every plugin in the OpenCode process: other plugins call these before they change the model.
export const rotators: Set<Rotate> = ((globalThis as { [key: symbol]: unknown })[Symbol.for("eremezov.opencode.account-rotation")] ??= new Set<Rotate>()) as Set<Rotate>;

/** Wraps a retry hook so that it runs once per event, whoever calls first. True when another account takes over. */
export function rotation(providerIDs: readonly string[], retry: (event: RetryEvent) => Promise<void>): Rotate {
  const handled = new WeakMap<RetryEvent, Promise<boolean>>();
  return (event) => {
    if (!providerIDs.includes(event.model.providerID)) return Promise.resolve(false);
    let result = handled.get(event);
    if (!result) {
      const before = event.decision;
      result = retry(event).then(() => event.decision !== before && event.decision.retry);
      handled.set(event, result);
    }
    return result;
  };
}
