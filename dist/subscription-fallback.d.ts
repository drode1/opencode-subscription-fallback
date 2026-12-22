import type { PrioritySettings, SubscriptionProvider } from "./settings.js";
export interface Connection {
    id: string;
    label: string;
    type: string;
    method?: string;
    status?: {
        status: string;
    };
}
type Credential = {
    type: "key";
    key: string;
    metadata?: Record<string, unknown>;
} | {
    type: "oauth";
    methodID: string;
    access: string;
    expires: number;
    metadata?: Record<string, unknown>;
} | {
    type: "external";
};
export interface Integrations {
    list(): Promise<{
        data: readonly {
            id: string;
            name: string;
            connections: readonly Connection[];
        }[];
    }>;
    connection: {
        active(id: string): Promise<Connection | undefined>;
        resolve(connection: Connection): Promise<Credential | undefined>;
    };
    get(input: {
        integrationID: string;
    }): Promise<{
        data: {
            connections: readonly Connection[];
        };
    }>;
}
interface Model {
    providerID: string;
    id: string;
    variant?: string;
}
export interface RequestEvent extends WebSocketEvent {
    request: Request;
}
export interface WebSocketEvent {
    agent: string;
    sessionID: string;
    kind: string;
    model: Model;
}
export interface RetryEvent {
    agent: string;
    sessionID: string;
    model: Model;
    error: {
        type: string;
        status?: number;
        message?: string;
    };
    decision: {
        retry: false;
    } | {
        retry: true;
        delay: number;
    };
}
export declare function accountDirectory(integrations: Integrations, provider: SubscriptionProvider): Promise<{
    byEmail: Map<string, Connection>;
    migrationLabels: string[];
}>;
export declare function openCodePlan(credential: Credential | undefined, signal: AbortSignal): Promise<"OpenCode Go" | undefined>;
export declare function codexPlan(credential: Credential | undefined): string | undefined;
export declare const minimumCooldown: number;
export declare function retryDelay(response: Response, now: number): number;
export declare function createSubscriptionRouter(settings: PrioritySettings, integrations: Integrations, warn?: (message: string) => void): {
    ready(provider: SubscriptionProvider, order: readonly string[], byEmail?: ReadonlyMap<string, Connection>): Promise<boolean>;
    request(event: RequestEvent): Promise<void>;
    response(event: RequestEvent & {
        response: Response;
    }): Promise<void>;
    handshake(event: WebSocketEvent & {
        url: string;
        headers: Record<string, string>;
    }): Promise<void>;
    send(event: WebSocketEvent & {
        frame: string;
    }): void;
    receive(event: WebSocketEvent & {
        frame: string;
    }): void;
    retry(event: RetryEvent): Promise<void>;
    removeSocket(sessionID: string): void;
    forget(sessionID: string): void;
};
export {};
