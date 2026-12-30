import { execFileSync } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const PROTOCOL = "v1";
const MAX_OUTPUT_BYTES = 64 * 1024;
let selectedSidecar;
function packageRoot() { return dirname(dirname(fileURLToPath(import.meta.url))); }
function executableName() {
    return process.platform === "win32" ? "subscription-fallback-sidecar.exe" : "subscription-fallback-sidecar";
}
function localSidecarPath() {
    const root = packageRoot();
    const executable = executableName();
    for (const profile of ["release", "debug"]) {
        const candidate = join(root, "dist", "sidecar", `${process.platform}-${process.arch}`, executable);
        const local = join(root, "rust", "subscription-fallback-core", "target", profile, executable);
        for (const path of [candidate, local]) {
            try {
                accessSync(path, constants.X_OK);
                return path;
            }
            catch { /* try the next path */ }
        }
    }
}
export function resolveSubscriptionSidecarPath() {
    if (selectedSidecar)
        return selectedSidecar;
    const configured = process.env.OPENCODE_SUBSCRIPTION_FALLBACK_SIDECAR?.trim();
    if (configured)
        return (selectedSidecar = configured);
    const path = localSidecarPath();
    if (!path)
        throw new Error("Subscription Fallback Rust sidecar is unavailable; install a package containing the platform binary");
    return (selectedSidecar = path);
}
function call(command, fields = []) {
    const request = [PROTOCOL, command, ...fields].join("\t") + "\n";
    let output;
    try {
        output = execFileSync(resolveSubscriptionSidecarPath(), [], {
            input: request, encoding: "utf8", maxBuffer: MAX_OUTPUT_BYTES, timeout: 2_000,
            windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
        });
    }
    catch (error) {
        throw new Error("Subscription Fallback Rust sidecar failed to execute", { cause: error });
    }
    const lines = output.trim().split(/\r?\n/).filter(Boolean);
    if (lines.length !== 1)
        throw new Error("Subscription Fallback Rust sidecar returned an invalid response");
    const response = lines[0].split("\t");
    if (response[0] !== PROTOCOL)
        throw new Error("Subscription Fallback Rust sidecar returned an unsupported protocol");
    if (response[1] === "error")
        throw new Error(response[3] ?? "Subscription Fallback Rust sidecar rejected the request");
    if ((response[1] !== "ok" && response[1] !== "none") || response[2] !== command) {
        throw new Error("Subscription Fallback Rust sidecar returned an invalid response status");
    }
    return response;
}
export function subscriptionCoreMinimumCooldown() {
    const response = call("ping");
    if (response.length !== 4)
        throw new Error("Subscription Fallback Rust sidecar returned an invalid ping");
    const value = Number(response[3]);
    if (!Number.isSafeInteger(value) || value <= 0)
        throw new Error("Subscription Fallback Rust sidecar returned an invalid cooldown");
    return value;
}
export function subscriptionCoreRoute(input) {
    const url = new URL(input.url);
    const response = call("route", [
        input.providerID, input.transport, input.kind, input.method, url.origin, url.pathname,
        url.search ? "1" : "0", url.username || url.password ? "1" : "0",
    ]);
    if (response[1] === "none")
        return;
    if (response.length !== 4)
        throw new Error("Subscription Fallback Rust sidecar returned an invalid route");
    return response[3];
}
function field(value) { return value === null || value === undefined || value === "" ? "-" : String(value); }
export function subscriptionCoreRetryDelay(response, now) {
    const retryAfter = response.headers.get("retry-after");
    const numericRetryAfter = retryAfter && Number.isFinite(Number(retryAfter)) ? retryAfter : null;
    const dateRetryAfter = retryAfter && !numericRetryAfter ? Date.parse(retryAfter) : NaN;
    const result = call("retry-delay", [
        String(now), field(numericRetryAfter), field(response.headers.get("retry-after-ms")),
        field(Number.isFinite(dateRetryAfter) ? dateRetryAfter : null),
        field(response.headers.get("x-ratelimit-reset")), field(response.headers.get("x-ratelimit-reset-ms")),
    ]);
    const value = Number(result[3]);
    if (!Number.isSafeInteger(value) || value < 0)
        throw new Error("Subscription Fallback Rust sidecar returned an invalid retry delay");
    return value;
}
export function subscriptionCoreCodexReset(now, error, headers) {
    const result = call("codex-reset", [
        String(now), field(typeof error?.resets_at === "number" ? error.resets_at : null),
        field(typeof error?.resets_in_seconds === "number" ? error.resets_in_seconds : null),
        field(headers?.get("x-codex-primary-used-percent")), field(headers?.get("x-codex-primary-reset-at")),
        field(headers?.get("x-codex-secondary-used-percent")), field(headers?.get("x-codex-secondary-reset-at")),
    ]);
    const value = Number(result[3]);
    if (!Number.isSafeInteger(value) || value < now)
        throw new Error("Subscription Fallback Rust sidecar returned an invalid reset time");
    return value;
}
export function subscriptionCoreCall(command, fields = []) { return call(command, fields); }
