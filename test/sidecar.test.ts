import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { resolveSubscriptionSidecarPath, subscriptionCoreCodexReset, subscriptionCoreMinimumCooldown, subscriptionCoreRetryDelay, subscriptionCoreRoute } from "../dist/sidecar.js";

test("packaged runtime invokes the Rust subscription policy sidecar", () => {
  const path = resolveSubscriptionSidecarPath();
  assert.equal(existsSync(path), true);
  assert.equal(subscriptionCoreMinimumCooldown(), 1_800_000);
  assert.equal(subscriptionCoreRoute({ providerID: "opencode-go", transport: "http", kind: "primary", method: "POST", url: "https://opencode.ai/inference/go/v1/messages" }), "go");
  assert.equal(subscriptionCoreRoute({ providerID: "openai", transport: "http", kind: "primary", method: "POST", url: "https://chatgpt.com/backend-api/codex/responses" }), "codex");
  assert.equal(subscriptionCoreRoute({ providerID: "openai", transport: "http", kind: "primary", method: "POST", url: "https://chatgpt.com/backend-api/codex/responses?x=1" }), undefined);
  assert.equal(subscriptionCoreRetryDelay(new Response(null, { headers: { "retry-after-ms": "4000000" } }), 1_800_000_000_000), 4_030_000);
  assert.equal(subscriptionCoreCodexReset(1_800_000_000_000, { resets_at: 1_800_007_200 }, new Headers()), 1_800_007_200_000);
});
