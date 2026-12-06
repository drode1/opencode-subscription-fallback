import { Rpc } from "@opencode/plugin/rpc";
const provider = { type: "string", pattern: "^(codex|go|provider:[a-zA-Z0-9_.-]+)$" };
const order = { type: "array", items: { type: "string" } };
export const PriorityRpc = Rpc.define({
    id: "subscription-fallback-priority",
    methods: {
        providers: {
            input: { type: "object", properties: {}, additionalProperties: false },
            output: { type: "array", items: { type: "object", properties: { provider, title: { type: "string" } }, required: ["provider", "title"], additionalProperties: false } },
        },
        get: {
            input: { type: "object", properties: { provider }, required: ["provider"], additionalProperties: false },
            output: {
                type: "object", properties: {
                    order, connected: order, plans: { type: "object", additionalProperties: { type: "string" } }, ambiguousLegacy: { type: "boolean" },
                    ready: { type: "boolean" }, routing: { type: "boolean" },
                },
                required: ["order", "connected", "ambiguousLegacy", "ready", "routing"], additionalProperties: false,
            },
        },
        save: {
            input: { type: "object", properties: { provider, order }, required: ["provider", "order"], additionalProperties: false },
            output: { type: "object", properties: { saved: { const: true } }, required: ["saved"], additionalProperties: false },
        },
    },
    events: {},
});
