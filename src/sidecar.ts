import { spawn, type ChildProcess } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const PROTOCOL = "v1";
// The core only computes. No answer in this time means it is stuck.
const RESPONSE_LIMIT_MS = 5_000;

function executableName() {
  return process.platform === "win32" ? "subscription-fallback-sidecar.exe" : "subscription-fallback-sidecar";
}

export function resolveSubscriptionSidecarPath(): string {
  const configured = process.env.OPENCODE_SUBSCRIPTION_FALLBACK_SIDECAR?.trim();
  if (configured) return configured;
  const root = dirname(dirname(fileURLToPath(import.meta.url)));
  const target = join(root, "rust", "subscription-fallback-core", "target");
  for (const directory of [
    join(root, "dist", "sidecar", `${process.platform}-${process.arch}`), join(target, "release"), join(target, "debug"),
  ]) {
    const path = join(directory, executableName());
    try { accessSync(path, constants.X_OK); return path; } catch { /* try the next path */ }
  }
  throw new Error("Subscription Fallback Rust sidecar is unavailable; install a package containing the platform binary");
}

interface Pending {
  resolve(line: string): void;
  reject(error: Error): void;
}

/** One process answers all requests in their order. */
class Sidecar {
  private readonly child: ChildProcess = spawn(resolveSubscriptionSidecarPath(), [], {
    stdio: ["pipe", "pipe", "ignore"], windowsHide: true,
  });
  private readonly pending: Pending[] = [];
  private timer: NodeJS.Timeout | undefined;
  private text = "";
  stopped = false;

  constructor() {
    this.child.on("error", () => this.stop("failed to start"));
    this.child.on("close", () => this.stop("stopped"));
    this.child.stdin!.on("error", () => this.stop("stopped reading"));
    this.child.stdout!.setEncoding("utf8").on("data", (chunk: string) => {
      const lines = (this.text + chunk).split("\n");
      this.text = lines.pop()!;
      for (const line of lines) this.pending.shift()?.resolve(line);
      this.watch();
    });
    // An idle process must not keep OpenCode running; while one is asked, the timer does.
    this.child.unref();
    for (const stream of [this.child.stdin, this.child.stdout]) (stream as unknown as { unref?(): void }).unref?.();
  }

  request(line: string): Promise<string> {
    return new Promise((resolve, reject) => {
      this.pending.push({ resolve, reject });
      if (this.pending.length === 1) this.watch();
      this.child.stdin!.write(line + "\n");
    });
  }

  private watch() {
    clearTimeout(this.timer);
    if (this.pending.length) this.timer = setTimeout(() => this.stop("did not answer in time"), RESPONSE_LIMIT_MS);
  }

  /** Lets the process answer what it already has. */
  finish() {
    this.child.stdin!.end();
  }

  private stop(reason: string) {
    if (this.stopped) return;
    this.stopped = true;
    clearTimeout(this.timer);
    this.child.kill("SIGKILL");
    for (const { reject } of this.pending.splice(0)) reject(new Error(`Subscription Fallback Rust sidecar ${reason}`));
  }
}

let sidecar: Sidecar | undefined;

/** Stops the process of a plugin that is being unloaded. Another folder that still works starts its own. */
export function releaseSubscriptionSidecar() {
  sidecar?.finish();
  sidecar = undefined;
}

async function call(command: string, fields: readonly string[]): Promise<string | undefined> {
  if (!sidecar || sidecar.stopped) sidecar = new Sidecar();
  const response = (await sidecar.request([PROTOCOL, command, ...fields].join("\t"))).split("\t");
  if (response[0] === PROTOCOL && response[1] === "none" && response[2] === command) return;
  if (response[0] !== PROTOCOL || response[1] !== "ok" || response[2] !== command || response.length !== 4) {
    throw new Error(`Subscription Fallback Rust sidecar rejected ${command}: ${response.slice(2).join(" ")}`);
  }
  return response[3];
}

async function milliseconds(command: string, fields: readonly string[]): Promise<number> {
  const value = Number(await call(command, fields));
  if (!Number.isSafeInteger(value)) throw new Error(`Subscription Fallback Rust sidecar returned an invalid ${command}`);
  return value;
}

export function subscriptionCoreRoute(input: {
  providerID: string; transport: "http" | "ws"; kind: string; method: string; url: string;
}): Promise<string | undefined> {
  const url = new URL(input.url);
  return call("route", [
    input.providerID, input.transport, input.kind, input.method, url.origin, url.pathname,
    url.search ? "1" : "0", url.username || url.password ? "1" : "0",
  ]);
}

function field(value: unknown) { return value === null || value === undefined || value === "" ? "-" : String(value); }

export function subscriptionCoreRetryDelay({ headers }: Pick<Response, "headers">, now: number): Promise<number> {
  const retryAfter = headers.get("retry-after");
  const seconds = Number.isFinite(Number(retryAfter)) ? retryAfter : null;
  const date = retryAfter && seconds === null ? Date.parse(retryAfter) : NaN;
  return milliseconds("retry-delay", [
    String(now), field(seconds), field(headers.get("retry-after-ms")), field(Number.isFinite(date) ? date : null),
    field(headers.get("x-ratelimit-reset")), field(headers.get("x-ratelimit-reset-ms")),
  ]);
}

export function subscriptionCoreCodexReset(
  now: number, error?: { resets_at?: unknown; resets_in_seconds?: unknown } | null, headers?: Headers,
): Promise<number> {
  const seconds = (value: unknown) => typeof value === "number" ? value : null;
  return milliseconds("codex-reset", [
    String(now), field(seconds(error?.resets_at)), field(seconds(error?.resets_in_seconds)),
    ...["primary", "secondary"].flatMap((window) =>
      [field(headers?.get(`x-codex-${window}-used-percent`)), field(headers?.get(`x-codex-${window}-reset-at`))]),
  ]);
}
