import { Rpc } from "@opencode/plugin/rpc";
const provider = { type: "string", enum: ["codex", "go"] };
const order = { type: "array", items: { type: "string" } };
export const PriorityRpc = Rpc.define({
    id: "subscription-fallback-priority",
    methods: {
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
