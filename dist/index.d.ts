import type { Integrations, RequestEvent, RetryEvent, WebSocketEvent } from "./subscription-fallback.js";
import type { SubscriptionProvider } from "./settings.js";
interface Context {
    options: {
        accountOrder?: Partial<Record<SubscriptionProvider, string[]>>;
        legacyCodexAccountOrder?: unknown;
        enabledProviders?: readonly SubscriptionProvider[];
    };
    integration: Integrations;
    provider: {
        list(): Promise<{
            data: {
                id: string;
                integrationID?: string;
            }[];
        }>;
    };
    credential: {
        activate(input: {
            credentialID: string;
        }): Promise<void>;
    };
    storage: {
        get(key: string): Promise<unknown>;
        set(key: string, value: readonly string[]): Promise<void>;
    };
    session: {
        hook<K extends keyof HttpHooks>(name: K, handler: HttpHooks[K], options: {
            providerID: string;
        }): Promise<unknown>;
    };
    event: {
        subscribe(options: {
            types: readonly string[];
            signal: AbortSignal;
        }): AsyncIterable<{
            type: string;
            data: {
                sessionID: string;
            };
        }>;
    };
    rpc: {
        register(contract: unknown, methods: {
            providers(input: object): Promise<{
                provider: SubscriptionProvider;
                title: string;
            }[]>;
            get(input: {
                provider: SubscriptionProvider;
            }): Promise<{
                order: readonly string[];
                connected: readonly {
                    id: string;
                    label: string;
                }[];
                plans?: Record<string, string>;
                ambiguousLegacy: boolean;
                ready: boolean;
                routing: boolean;
            }>;
            save(input: {
                provider: SubscriptionProvider;
                order: readonly string[];
            }): Promise<{
                saved: true;
            }>;
        }): Promise<unknown>;
    };
}
interface HttpHooks {
    "experimental.model.resolve": (event: WebSocketEvent) => Promise<void>;
    "http.request": (event: RequestEvent) => Promise<void>;
    "http.response": (event: RequestEvent & {
        response: Response;
    }) => void | Promise<void>;
    "experimental.ws.handshake": (event: WebSocketEvent & {
        url: string;
        headers: Record<string, string>;
    }) => Promise<void>;
    "experimental.ws.send": (event: WebSocketEvent & {
        frame: string;
    }) => void;
    "experimental.ws.receive": (event: WebSocketEvent & {
        frame: string;
    }) => void | Promise<void>;
    "retry": (event: RetryEvent) => Promise<void>;
}
export { createPrioritySettings } from "./settings.js";
export { editSubscriptionPriority } from "./settings-ui.js";
declare const _default: {
    id: string;
    setup(ctx: Context): Promise<() => void>;
};
export default _default;
