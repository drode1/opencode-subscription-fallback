import type { PriorityAccount, PriorityOption } from "./settings-ui.js";
import type { SubscriptionProvider } from "./settings.js";
interface Location {
    directory: string;
}
interface TuiContext {
    location?: Location;
    data: {
        location: {
            default(): Location;
        };
    };
    client: {
        rpc(contract: unknown): {
            providers(input: object, options: {
                location: Location;
            }): Promise<{
                provider: SubscriptionProvider;
                title: string;
            }[]>;
            get(input: {
                provider: SubscriptionProvider;
            }, options: {
                location: Location;
            }): Promise<{
                order: readonly string[];
                connected: readonly PriorityAccount[];
                ambiguousLegacy: boolean;
                ready: boolean;
                routing: boolean;
            }>;
            save(input: {
                provider: SubscriptionProvider;
                order: unknown;
            }, options: {
                location: Location;
            }): Promise<{
                saved: true;
            }>;
        };
    };
    ui: {
        dialog: {
            alert(input: {
                title: string;
                message: string;
            }): Promise<void>;
            select(input: {
                title: string;
                options: readonly PriorityOption[];
            }): Promise<string | undefined>;
        };
        toast: {
            show(input: {
                message: string;
            }): void;
        };
    };
    keymap: {
        layer(factory: () => {
            mode: "global";
            commands: {
                id: string;
                title: string;
                palette: boolean;
                slash: {
                    name: string;
                };
                run(): Promise<void>;
            }[];
        }): unknown;
    };
}
declare const _default: {
    id: string;
    setup(ctx: TuiContext): void;
};
export default _default;
