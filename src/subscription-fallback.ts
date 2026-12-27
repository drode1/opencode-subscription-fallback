import { accountKey, emailKey } from "./settings.js";
import type { PrioritySettings, SubscriptionProvider } from "./settings.js";

const integrationIDs = { codex: "openai", go: "opencode-go" } as const;
const goPaths = new Set([
  "/inference/go/v1/chat/completions",
  "/inference/go/v1/messages",
  "/inference/go/openai/v1/chat/completions",
  "/inference/go/openai/v1/responses",
  "/inference/go/anthropic/v1/messages",
]);

export interface Connection {
  id: string;
  label: string;
  type: string;
  method?: string;
  status?: { status: string };
}

type Credential =
  | { type: "key"; key: string; metadata?: Record<string, unknown> }
  | { type: "oauth"; methodID: string; access: string; expires: number; metadata?: Record<string, unknown> }
  | { type: "external" };

export interface Integrations {
  list(): Promise<{ data: readonly { id:string; name:string; connections:readonly Connection[] }[] }>;
  connection: {
    active(id:string):Promise<Connection | undefined>;
    resolve(connection: Connection): Promise<Credential | undefined>;
  };
  get(input: { integrationID: string }): Promise<{ data: { connections: readonly Connection[] } }>;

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
  error: { type: string; status?: number; message?: string };
  decision: { retry: false } | { retry: true; delay: number };
}

interface Selection {
  bucket: string;
  authorization: string;
  account?: string;
  attempt?: Attempt;
}

interface Attempt {
  agent: string;
  model: Model;
  transport: "http" | "ws";
  stage: "handshake" | "sent" | "created" | "started" | "limited" | "unsupported" | "ambiguous";
  responseID?: string;
  bucket?: string;
  expires: number;
}

const codexPath = "/backend-api/codex/responses";
const limits = new Set(["usage_limit_reached", "rate_limit_exceeded", "insufficient_quota"]);
const retryErrors = new Set(["provider.rate-limit", "provider.quota", "provider.chatgpt-limit", "provider.chatgpt-workspace-limit"]);

function accountModelError(message: unknown, model: Model) {
  return typeof message === "string"
    && message.trim().replace(/\.$/, "") === `The '${model.id}' model is not supported when using Codex with a ChatGPT account`;
}

function providerFor(event: RequestEvent): SubscriptionProvider | undefined {
  if (event.kind !== "primary" || event.request.method !== "POST") return;
  const url = new URL(event.request.url);
  if (url.username || url.password || url.search) return;
  if (event.model.providerID === integrationIDs.go && url.origin === "https://opencode.ai" && goPaths.has(url.pathname)) {
    return "go";
  }
  if (event.model.providerID === integrationIDs.codex && url.origin === "https://chatgpt.com"
      && url.pathname === codexPath) {
    return "codex";
  }
}

export async function accountDirectory(integrations: Integrations, provider: SubscriptionProvider) {
  if (provider !== "codex" && provider !== "go" && !/^provider:[a-zA-Z0-9_.-]+$/.test(provider)) throw Error("Неизвестный провайдер подписки.");
  const { data } = await integrations.get({ integrationID: provider === "codex" || provider === "go" ? integrationIDs[provider] : provider.slice(9) });
  const methods = provider === "codex" ? "oauth" : "key";
  const matching = new Map<string, Connection[]>();
  const migrationLabels: string[] = [];
  for (const connection of data.connections) {
    if (connection.type !== "credential" || connection.status?.status === "needs_auth"
        || (!provider.startsWith("provider:") && connection.method !== undefined && connection.method !== methods)
        || typeof connection.label !== "string") continue;
    migrationLabels.push(connection.label);
    let email: string;
    try {
      email = accountKey(provider, connection.label);
    } catch {
      continue;
    }
    const group = matching.get(email) ?? [];
    group.push(connection);
    matching.set(email, group);
  }
  const byEmail = new Map<string, Connection>();
  for (const [email, connections] of matching) {
    if (connections.length === 1) byEmail.set(email, connections[0]);
  }
  return { byEmail, migrationLabels };
}

export async function openCodePlan(credential: Credential | undefined, signal: AbortSignal) {
  if (!credential || credential.type === "external") return;
  const server = credential.metadata?.server;
  // Never forward a private Console's credentials to the public service.
  if (server !== undefined && (typeof server !== "string" ||
      !/^https:\/\/(?:opencode\.ai\/console|console\.opencode\.ai)\/?$/.test(server))) return;
  const org = credential.metadata?.orgID;
  if (credential.type === "oauth" && (typeof org !== "string" || !org || credential.expires <= Date.now())) return;
  const token = credential.type === "oauth" ? credential.access : credential.key;
  if (!token) return;
  const headers: Record<string,string> = { Authorization: `Bearer ${token}`, Accept: "application/json" };
  if (typeof org === "string" && org) headers["x-opencode-org-id"] = org;
  try {
    const response = await fetch("https://opencode.ai/zen/go/v1/usage", {
      headers, redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
    });
    if (!response.ok) return;
    const { usage } = await response.json();
    for (const key of ["rolling", "weekly", "monthly"]) {
      const meter = usage?.[key];
      if (meter?.status === "rate-limited" || Number.isFinite(meter?.percent)) return "OpenCode Go";
    }
  } catch {
    // Keep the priority editor available when quota lookup fails.
    return;
  }
}

function authClaims(credential: Extract<Credential, { type: "oauth" }>): Record<string,unknown> {
  try {
    const payload = credential.access.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(atob(payload))["https://api.openai.com/auth"] ?? {};
  } catch { return {}; }
}

function codexAccount(credential: Extract<Credential, { type: "oauth" }>): string | undefined {
  const id = authClaims(credential).chatgpt_account_id ?? credential.metadata?.accountId ?? credential.metadata?.accountID;
  return typeof id === "string" && /^[a-zA-Z0-9_-]+$/.test(id) ? id : undefined;
}

export function codexPlan(credential: Credential | undefined) {
  if (credential?.type !== "oauth") return;
  const name = authClaims(credential).chatgpt_plan_type ?? credential.metadata?.planType ?? credential.metadata?.plan_type;
  return typeof name === "string" && /^[a-z][a-z0-9 -]{0,31}$/i.test(name) ? name : undefined;
}

export const minimumCooldown = 30 * 60_000;

function resetDelay(value: string | null, unit: number, now: number) {
  const n = Number(value);
  // Providers send either Unix timestamps (in seconds or milliseconds) or relative delays.
  if (n >= 1e12) return n - now;
  if (n >= 1e9) return n * 1000 - now;
  return n * unit;
}

export function retryDelay(response: Response, now: number): number {
  const headers = response.headers;
  const value = headers.get("retry-after");
  const delays = [
    value && !Number.isFinite(Number(value)) ? Date.parse(value) - now : Number(value) * 1000,
    Number(headers.get("retry-after-ms")),
    resetDelay(headers.get("x-ratelimit-reset"), 1000, now),
    resetDelay(headers.get("x-ratelimit-reset-ms"), 1, now),
  ];
  // The next native attempt may run after the full Retry-After delay.
  let delay = minimumCooldown;
  for (const hint of delays) {
    const buffered = Math.ceil(hint) + 30_000;
    if (Number.isSafeInteger(now + buffered)) delay = Math.max(delay, buffered);
  }
  return delay;
}

function codexReset(now: number, error?: { resets_at?: unknown; resets_in_seconds?: unknown }, headers?: Headers) {
  let until = now + minimumCooldown;
  function extend(seconds: unknown, base: number) {
    if (typeof seconds !== "number" || seconds <= 0) return;
    const target = base + Math.ceil(seconds * 1000);
    if (Number.isSafeInteger(target)) until = Math.max(until, target);
  }
  extend(error?.resets_at, 0);
  extend(error?.resets_in_seconds, now);
  // Capacity errors can include snapshots of plan windows that still have quota.
  for (const window of ["primary", "secondary"]) {
    const used = Number(headers?.get(`x-codex-${window}-used-percent`));
    if (used === 100) extend(Number(headers?.get(`x-codex-${window}-reset-at`)), 0);
  }
  return until;
}

export function createSubscriptionRouter(settings: PrioritySettings, integrations: Integrations, warn: (message: string) => void = () => {}) {
  const cooldowns = new Map<string, number>();
  // Last account and request id each session's socket was opened with.
  const sockets = new Map<string, { account: string; requestID?: string }>();
  const selections = new WeakMap<Request, Selection>();
  const attempts = new Map<string, Attempt>();
  const rejectedModels = new Map<string, Set<string>>();

  async function resolve(provider: SubscriptionProvider, connection: Connection) {
    const credential = await integrations.connection.resolve(connection).catch(() => undefined);
    if (!credential) return;
    let token: string;
    let account: string | undefined;
    if (provider === "go" && credential.type === "key") {
      token = credential.key;
    } else if (provider === "codex" && credential.type === "oauth"
        && (credential.methodID === "chatgpt-browser" || credential.methodID === "chatgpt-headless")
        && Number.isFinite(credential.expires) && credential.expires > Date.now()) {
      account = codexAccount(credential);
      if (!account) return;
      token = credential.access;
    } else {
      return;
    }
    if (typeof token !== "string" || !/^[\x21-\x7e]+$/.test(token)) return;
    return { authorization: `Bearer ${token}`, account };
  }

  function modelKey(bucket: string, model: Model) {
    return JSON.stringify([bucket, model.id]);
  }

  async function select(provider: SubscriptionProvider, { model, sessionID }: Pick<WebSocketEvent, "model" | "sessionID">): Promise<Selection | undefined> {
    const order = await settings.get(provider).catch(() => []);
    if (!order.length) return;
    const accounts = await accountDirectory(integrations, provider).catch(() => undefined);
    if (!accounts) return;
    for (const [key, until] of cooldowns) {
      if (until <= Date.now()) cooldowns.delete(key);
    }
    const pool = provider === "codex" && model.id.endsWith("-spark") ? "spark" : "default";
    for (const email of order) {
      const connection = accounts.byEmail.get(emailKey(email));
      if (!connection) continue;
      const credential = await resolve(provider, connection);
      if (!credential) continue;
      const bucket = `${provider}:${pool}:${credential.account ?? connection.id}`;
      if (!cooldowns.has(bucket) && !rejectedModels.get(sessionID)?.has(modelKey(bucket, model))) {
        return { bucket, ...credential };
      }
    }
  }

  function cool(bucket: string, until: number) {
    cooldowns.set(bucket, Math.max(until, cooldowns.get(bucket) ?? 0));
  }

  function matchingAttempt(event: WebSocketEvent | RetryEvent) {
    const attempt = attempts.get(event.sessionID);
    if (attempt && attempt.agent === event.agent && attempt.expires > Date.now()
        && attempt.model.providerID === event.model.providerID && attempt.model.id === event.model.id
        && (attempt.model.variant ?? "default") === (event.model.variant ?? "default")) return attempt;
  }

  function beginAttempt(event: WebSocketEvent, transport: Attempt["transport"]) {
    const now = Date.now();
    for (const [id, attempt] of attempts) {
      if (attempt.expires <= now) {
        attempts.delete(id);
        rejectedModels.delete(id);
      }
    }
    const prior = attempts.get(event.sessionID);
    if (prior) {
      prior.stage = "ambiguous";
      return;
    }
    const attempt: Attempt = {
      agent: event.agent, model: { ...event.model }, transport,
      stage: transport === "http" ? "sent" : "handshake", expires: now + 600_000,
    };
    attempts.set(event.sessionID, attempt);
    return attempt;
  }

  function rejectModel(sessionID: string, attempt: Attempt, bucket: string) {
    const rejected = rejectedModels.get(sessionID) ?? new Set<string>();
    rejected.add(modelKey(bucket, attempt.model));
    rejectedModels.set(sessionID, rejected);
    attempt.stage = "unsupported";
  }

  function websocketFrame(frame: string) {
    try {
      return JSON.parse(frame) ?? {};
    } catch {
      return {};
    }
  }

  return {
    async ready(provider: SubscriptionProvider, order: readonly string[], byEmail?: ReadonlyMap<string, Connection>) {
      if (order.length < 2) return false;
      const accounts = byEmail ?? (await accountDirectory(integrations, provider).catch(() => undefined))?.byEmail;
      if (!accounts) return false;
      // One expired or missing account must not disable switching between the others.
      const distinct = new Set<string>();
      let skipped = 0;
      for (const email of order) {
        const connection = accounts.get(emailKey(email));
        const credential = connection && await resolve(provider, connection);
        if (!connection || !credential) {
          skipped++;
          continue;
        }
        distinct.add(credential.account ?? connection.id);
      }
      if (skipped) warn(`${provider}: ${skipped} of ${order.length} accounts have no usable credential and are skipped`);
      return distinct.size >= 2;
    },
    async request(event: RequestEvent) {
      const provider = providerFor(event);
      if (!provider || !event.request.headers.get("authorization")?.startsWith("Bearer ")) return;
      const attempt = event.sessionID ? beginAttempt(event, "http") : undefined;
      const selected = await select(provider, event);
      if (!selected) {
        if (attempt && attempts.get(event.sessionID) === attempt && attempt.stage === "sent") attempts.delete(event.sessionID);
        return;
      }
      event.request.headers.set("authorization", selected.authorization);
      if (selected.account) event.request.headers.set("chatgpt-account-id", selected.account);
      selections.set(event.request, { ...selected, attempt });
    },
    async response(event: RequestEvent & { response: Response }) {
      const selection = selections.get(event.request);
      selections.delete(event.request);
      const provider = providerFor(event);
      if (!selection || !provider
          || event.request.headers.get("authorization") !== selection.authorization
          || (selection.account && event.request.headers.get("chatgpt-account-id") !== selection.account)) return;
      const attempt = selection.attempt;
      if (event.response.status === 429) {
        const now = Date.now();
        cool(selection.bucket, now + retryDelay(event.response, now));
        if (provider === "codex") {
          const body = await event.response.clone().json().catch(() => null);
          cool(selection.bucket, codexReset(now, body?.error ?? body, event.response.headers));
        }
        if (attempt && matchingAttempt(event) === attempt && attempt.stage === "sent") attempt.stage = "limited";
        return;
      }
      if (!attempt || matchingAttempt(event) !== attempt || attempt.stage !== "sent") return;
      if (provider !== "codex" || event.response.status < 400 || event.response.status >= 500) {
        attempts.delete(event.sessionID);
        return;
      }
      return event.response.clone().json().catch(() => null).then((body) => {
        if (matchingAttempt(event) !== attempt || attempt.stage !== "sent") return;
        const error = body?.error ?? body;
        if (error?.code === "model_not_found" && accountModelError(error.message, event.model)) {
          rejectModel(event.sessionID, attempt, selection.bucket);
        } else {
          attempts.delete(event.sessionID);
        }
      });
    },
    async handshake(event: WebSocketEvent & { url: string; headers: Record<string, string> }) {
      if (event.model.providerID !== integrationIDs.codex || event.kind !== "primary") return;
      const url = new URL(event.url);
      if (url.origin !== "wss://chatgpt.com" || url.pathname !== codexPath || url.username || url.password || url.search) return;
      const attempt = beginAttempt(event, "ws");
      if (!attempt) return;
      const selected = await select("codex", event);
      if (attempts.get(event.sessionID) !== attempt || attempt.stage !== "handshake") return;
      if (!selected?.account) {
        attempts.delete(event.sessionID);
        return;
      }
      attempt.bucket = selected.bucket;
      const header = (name: string) => Object.entries(event.headers).find(([key]) => key.toLowerCase() === name)?.[1];
      const previous = sockets.get(event.sessionID);
      sockets.delete(event.sessionID);
      const sameAccount = header("chatgpt-account-id") === selected.account || (!header("chatgpt-account-id") && header("authorization") === selected.authorization);
      const nativeID = header("x-client-request-id");
      if (!previous && header("authorization") === selected.authorization && header("chatgpt-account-id") === selected.account) {
        if (sockets.size >= 512) sockets.delete(sockets.keys().next().value!);
        sockets.set(event.sessionID, { account: selected.account, requestID: nativeID });
        // OpenCode already uses this account: keep its own headers and socket.
        return;
      }
      for (const name of Object.keys(event.headers)) {
        if (["authorization", "chatgpt-account-id", "x-client-request-id"].includes(name.toLowerCase())) delete event.headers[name];
      }
      event.headers.authorization = selected.authorization;
      event.headers["chatgpt-account-id"] = selected.account;
      // A new request id makes OpenCode open a new socket, so change it only when the account changes
      // and keep the warm socket and its cache otherwise.
      const requestID = previous ? (previous.account === selected.account ? previous.requestID : crypto.randomUUID())
        : sameAccount ? nativeID : crypto.randomUUID();
      if (requestID) event.headers["x-client-request-id"] = requestID;
      sockets.set(event.sessionID, { account: selected.account, requestID });
      if (sockets.size > 512) sockets.delete(sockets.keys().next().value!);
    },
    send(event: WebSocketEvent & { frame: string }) {
      if (event.kind !== "primary") return;
      const attempt = matchingAttempt(event);
      if (attempt?.transport !== "ws" || !attempt.bucket) return;
      const frame = websocketFrame(event.frame);
      if (frame.type !== "response.create" || frame.generate === false) return;
      attempt.stage = attempt.stage === "handshake" && frame.model === event.model.id ? "sent" : "ambiguous";
    },
    receive(event: WebSocketEvent & { frame: string }) {
      if (event.kind !== "primary") return;
      const attempt = matchingAttempt(event);
      if (attempt?.transport !== "ws" || !attempt.bucket || !["sent", "created", "started"].includes(attempt.stage)) return;
      const frame = websocketFrame(event.frame);
      const responseID = frame.response?.id;
      if (attempt.responseID && typeof responseID === "string" && responseID !== attempt.responseID) return;
      const hasOutput = Array.isArray(frame.response?.output) && frame.response.output.length > 0;
      if (frame.type === "response.completed" || frame.type === "response.done") {
        attempts.delete(event.sessionID);
      } else if (frame.type === "error" || frame.type === "response.failed") {
        const error = frame.error ?? frame.response?.error;
        const beforeOutput = attempt.stage === "sent" || (attempt.stage === "created"
          && frame.type === "response.failed" && responseID === attempt.responseID);
        if (beforeOutput && !hasOutput
            && (frame.status === 429 || frame.status_code === 429 || limits.has(error?.code) || limits.has(error?.type))) {
          cool(attempt.bucket, codexReset(Date.now(), error));
          attempt.stage = "limited";
        } else if (beforeOutput && !hasOutput && error?.code === "model_not_found"
            && accountModelError(error.message, event.model)) {
          rejectModel(event.sessionID, attempt, attempt.bucket);
        } else {
          attempts.delete(event.sessionID);
        }
      } else if (frame.type === "response.created" || frame.type === "response.in_progress") {
        if (!hasOutput && typeof responseID === "string" && responseID && attempt.stage !== "started") {
          attempt.responseID = responseID;
          attempt.stage = "created";
        } else {
          attempt.stage = "started";
        }
      } else if (typeof frame.type === "string" && frame.type.startsWith("response.")) {
        // Output events include tool calls and reasoning, not just visible text.
        attempt.stage = "started";
      }
    },
    async retry(event: RetryEvent) {
      const attempt = matchingAttempt(event);
      const stage = attempt?.stage;
      if (stage === "limited") {
        if (!retryErrors.has(event.error.type) && event.error.status !== 429) return;
      } else if (stage !== "unsupported" || !accountModelError(event.error.message, event.model)) {
        return;
      }
      const provider = event.model.providerID === integrationIDs.go ? "go" : "codex";
      const alternative = await select(provider, event);
      if (attempts.get(event.sessionID) !== attempt || attempt?.stage !== stage) return;
      attempts.delete(event.sessionID);
      event.decision = alternative ? { retry: true, delay: 0 } : { retry: false };
    },
    removeSocket(sessionID: string) {
      sockets.delete(sessionID);
    },
    forget(sessionID: string) {
      attempts.delete(sessionID);
      rejectedModels.delete(sessionID);
    },
  };
}
