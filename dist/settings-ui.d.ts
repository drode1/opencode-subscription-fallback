import type { PrioritySettings, SubscriptionProvider } from "./settings.js";
export interface PriorityOption {
    title: string;
    value: string;
}
export interface PriorityDialog {
    select(title: string, options: readonly PriorityOption[]): Promise<string | undefined>;
}
export interface PriorityAccount {
    id: string;
    label: string;
}
type PriorityAccountInput = PriorityAccount | string;
export declare function editSubscriptionPriority(provider: SubscriptionProvider, settings: PrioritySettings, dialog: PriorityDialog, connected?: readonly PriorityAccountInput[]): Promise<void>;
export {};
