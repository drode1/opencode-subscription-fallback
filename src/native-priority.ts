import { migrateLegacyOrder } from "./settings.js";
import type { PrioritySettings, SubscriptionProvider } from "./settings.js";
import { subscriptionCoreRetryDelay } from "./sidecar.js";
import { accountDirectory } from "./subscription-fallback.js";
import type { Integrations, RequestEvent, RetryEvent, WebSocketEvent } from "./subscription-fallback.js";

// Use the provider's own authentication implementation, including OAuth refresh and signed requests.
export function nativePriority(provider: SubscriptionProvider, settings: PrioritySettings,
  integrations: Integrations, activate: (id: string) => Promise<void>, warn: (message: string) => void = () => {}) {
  const integrationID = provider.slice(9);
  const until = new Map<string,number>();
  type Attempt = {id:string; model:string; agent:string; limited:boolean};
  const requests = new WeakMap<Request,Attempt>();
  const attempts = new Map<string,Attempt>();
  let pending = Promise.resolve();

  async function select() {
    const {byID} = await accountDirectory(integrations,provider);
    const saved = await settings.get(provider);
    const order = migrateLegacyOrder(saved, [...byID.values()]) ?? saved;
    if (order.length < 2) return;
    for (const id of order) {
      const connection = byID.get(id);
      if (!connection || (until.get(connection.id) ?? 0) > Date.now()) continue;
      const active = await integrations.connection.active(integrationID);
      if (active?.id !== connection.id) await activate(connection.id);
      return connection.id;
    }
  }

  function serializedSelect() {
    const selected = pending.then(select);
    pending = selected.then(()=>{},()=>{});
    return selected;
  }

  /** False when the account got no cooldown: then it must not be passed over, and OpenCode's own retry stays. */
  async function cool(id: string, response: Response) {
    const now = Date.now();
    try {
      const delay = await subscriptionCoreRetryDelay(response, now);
      until.set(id, Math.max(until.get(id) ?? 0, now + delay));
      return true;
    } catch (error) {
      warn(error instanceof Error ? error.message : String(error));
      return false;
    }
  }

  return {
    forget(sessionID:string) { attempts.delete(sessionID); },
    async prepare(event:WebSocketEvent) {
      if (event.kind !== "primary") return;
      const id = await serializedSelect();
      attempts.delete(event.sessionID);
      if (id) attempts.set(event.sessionID,{id,model:event.model.id,agent:event.agent,limited:false});
    },
    async request(event:RequestEvent) {
      if (event.kind !== "primary") return;
      const attempt = attempts.get(event.sessionID);
      if (!attempt || attempt.model !== event.model.id || attempt.agent !== event.agent) return;
      const active = await integrations.connection.active(integrationID);
      if (active?.id === attempt.id && attempts.get(event.sessionID) === attempt) requests.set(event.request,attempt);
    },
    async response(event:RequestEvent & {response:Response}) {
      const sent = requests.get(event.request);
      requests.delete(event.request);
      if (!sent) return;
      const id = sent.id;
      const attempt = attempts.get(event.sessionID);
      if (event.response.status === 429) {
        if (await cool(id, event.response) && attempt === sent) sent.limited = true;
      } else if (attempt === sent && event.response.status < 400) {
        attempts.delete(event.sessionID);
      }
    },
    async retry(event:RetryEvent) {
      const attempt = attempts.get(event.sessionID);
      if (!attempt || attempt.model !== event.model.id || attempt.agent !== event.agent) return;
      if (!["provider.rate-limit","provider.quota"].includes(event.error.type) && event.error.status !== 429) return;
      if (!attempt.limited && (!await cool(attempt.id, new Response()) || !event.decision.retry)) return;
      if (attempts.get(event.sessionID) !== attempt) return;
      attempts.delete(event.sessionID);
      const alternative = await serializedSelect();
      event.decision = alternative ? {retry:true,delay:0} : {retry:false};
    },
  };
}
