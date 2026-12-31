import type { PrioritySettings, SubscriptionProvider } from "./settings.js";
import type { Integrations, RequestEvent, RetryEvent, WebSocketEvent } from "./subscription-fallback.js";
export declare function nativePriority(provider: SubscriptionProvider, settings: PrioritySettings, integrations: Integrations, activate: (id: string) => Promise<void>, warn?: (message: string) => void): {
    forget(sessionID: string): void;
    prepare(event: WebSocketEvent): Promise<void>;
    request(event: RequestEvent): Promise<void>;
    response(event: RequestEvent & {
        response: Response;
    }): Promise<void>;
    retry(event: RetryEvent): Promise<void>;
};
