import { handleInbound, handlePhoneMessage } from "../features/bot/bot.service";
import type { BotDeps } from "../features/bot/bot.service";
import { applyStatus, ensureContact, insertMessage } from "../features/chat/chat.repository";
import { channelOf, loadChannels, setOwner } from "../features/chat/channel";
import type { Contact, Message } from "../features/chat/chat.types";
import { parseEvolutionPayload } from "../features/evolution/evolution.webhook";
import type { EvoEvent } from "../features/evolution/evolution.webhook";

import { readSecret } from "./secrets";

/**
 * Recebe os avisos da Evolution API: guarda as mensagens e aciona o bot. Roda numa Edge
 * Function do Supabase (arquivo gerado por `npm run build:functions`).
 */

export interface WebhookEnv {
  /** Segredo inicial (segredos da função). Deixa de valer quando o app gera um novo. */
  secret: string;
  /** Conexão usada enquanto nenhuma troca de número foi feita. */
  instance: string;
}

export interface WebhookRuntime {
  deps: Omit<BotDeps, "send"> & {
    /** Envia pela instância que recebeu a mensagem. */
    send: (waNumber: string, text: string, delayMs: number, instance: string) => Promise<{ id: string | null }>;
  };
  /** Número que leu o QR Code da instância. */
  owner: (instance: string) => Promise<string | null>;
  /** Mantém o trabalho rodando depois da resposta (EdgeRuntime.waitUntil). */
  background: (work: Promise<unknown>) => void;
}

const MAX_BODY = 2_000_000;

const text = (body: string, status = 200) =>
  new Response(body, { status, headers: { "Content-Type": "text/plain" } });

/** Comparação em tempo constante. */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;

  let diff = 0;

  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);

  return diff === 0;
}

const background = (runtime: WebhookRuntime, work: Promise<unknown>) =>
  runtime.background(work.catch((err) => console.error("bot:", err instanceof Error ? err.message : "erro")));

/** A confirmação às vezes chega antes de o envio terminar de ser anotado: tenta mais uma vez. */
async function confirmStatus(e: EvoEvent, sleep: BotDeps["sleep"]): Promise<void> {
  if (await applyStatus(e.wamid, e.status)) return;

  await sleep(4_000);
  await applyStatus(e.wamid, e.status);
}

export async function handleWebhookRequest(
  req: Request,
  env: WebhookEnv,
  runtime: WebhookRuntime,
): Promise<Response> {
  if (req.method !== "POST") return text("method not allowed", 405);

  let secret: string;

  try {
    secret = (await readSecret("evolution_webhook_secret")) ?? env.secret;
  } catch {
    return text("storage error", 500);
  }

  // ?secret= só é aceito enquanto o webhook ainda usa a configuração das versões 0.x.
  const given = req.headers.get("x-webhook-secret") ?? new URL(req.url).searchParams.get("secret") ?? "";

  if (!secret || !safeEqual(given, secret)) return text("unauthorized", 401);

  const raw = await req.text();

  if (raw.length > MAX_BODY) return text("payload too large", 413);

  let payload: unknown;

  try {
    payload = JSON.parse(raw);
  } catch {
    return text("bad json", 400);
  }

  let channel: string;
  let deps: BotDeps;
  let events: EvoEvent[];

  try {
    const inUse = await loadChannels(env.instance);
    const instance = String((payload as { instance?: string } | null)?.instance ?? inUse.current);

    // O número novo já recebe enquanto o app confirma a troca; o anterior deixa de contar depois dela.
    events = parseEvolutionPayload(payload, { instances: inUse.next ? [inUse.current, inUse.next] : [inUse.current] });
    channel = inUse.channel;

    if (events.length > 0 && instance === inUse.next) {
      const number = (await channelOf(instance)) ?? (await runtime.owner(instance));

      // Sem saber de quem é, não grava: a Evolution tenta de novo.
      if (!number) return text("number not known yet", 503);

      await setOwner(instance, number);
      channel = number;
    }

    deps = { ...runtime.deps, send: (to, body, delayMs) => runtime.deps.send(to, body, delayMs, instance) };
  } catch {
    return text("storage error", 500);
  }

  const inbound: [Contact, Message][] = [];
  const phone: [Contact, EvoEvent][] = [];

  try {
    for (const e of events) {
      if ((e.kind !== "IN" && e.kind !== "OUT_HUMAN") || !e.phone || !e.body) continue;

      const contact = await ensureContact(e.phone, e.name, channel);

      if (e.kind === "OUT_HUMAN") {
        phone.push([contact, e]);
        continue;
      }

      const message = await insertMessage({
        contactId: contact.id,
        wamid: e.wamid,
        direction: "IN",
        author: "CONTACT",
        body: e.body,
        media: e.media,
        raw: e.raw,
        status: "received",
        sentAt: e.eventAt,
      });

      if (message) inbound.push([contact, message]);
    }
  } catch {
    // Não gravou: a Evolution tenta de novo mais tarde.
    return text("storage error", 500);
  }

  for (const [contact, message] of inbound) background(runtime, handleInbound(contact.id, message, deps));

  for (const [contact, e] of phone) {
    background(runtime, handlePhoneMessage(contact, { wamid: e.wamid, body: e.body!, media: e.media, raw: e.raw, sentAt: e.eventAt }, deps));
  }

  for (const e of events) {
    if (e.kind === "STATUS") background(runtime, confirmStatus(e, runtime.deps.sleep));
  }

  return text("ok");
}
