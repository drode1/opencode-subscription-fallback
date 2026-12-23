// Shared by every plugin in the OpenCode process: other plugins call these before they change the model.
export const rotators = (globalThis[Symbol.for("eremezov.opencode.account-rotation")] ??= new Set());
/** Wraps a retry hook so that it runs once per event, whoever calls first. True when another account takes over. */
export function rotation(providerIDs, retry) {
    const handled = new WeakMap();
    return (event) => {
        if (!providerIDs.includes(event.model.providerID))
            return Promise.resolve(false);
        let result = handled.get(event);
        if (!result) {
            const before = event.decision;
            result = retry(event).then(() => event.decision !== before && event.decision.retry);
            handled.set(event, result);
        }
        return result;
    };
}
