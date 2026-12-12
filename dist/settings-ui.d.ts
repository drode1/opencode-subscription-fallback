import type { PrioritySettings, SubscriptionProvider } from "./settings.js";
export interface PriorityOption {
    title: string;
    value: string;
}
export interface PriorityDialog {
    select(title: string, options: readonly PriorityOption[]): Promise<string | undefined>;
}
export declare function editSubscriptionPriority(provider: SubscriptionProvider, settings: PrioritySettings, dialog: PriorityDialog, connected?: readonly string[]): Promise<void>;
