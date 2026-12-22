import { getSupabase, unwrap } from "../lib/store";

import { handleHumanTakeover, handleInboundEvent } from "../features/bot/bot.service";
import type { BotDeps } from "../features/bot/bot.service";
import { parseEvolutionPayload } from "../features/evolution/evolution.webhook";
import type { EvoEvent } from "../features/evolution/evolution.webhook";
import type { WhatsAppEvent } from "../features/whatsapp/inbox.service";

/**
 * Webhook da Evolution API: guarda cada evento em `whatsapp_events` e, com o bot ligado,
 * responde. Roda numa Edge Function do Supabase (arquivo gerado por `npm run build:functions`).
 */

export interface WebhookEnv {
  /** Segredo combinado com a Evolution (cabeçalho x-webhook-secret ou ?secret=). */
  secret: string;
  /** Instância esperada (vazio = qualquer uma). */
  instance: string;
}

export interface WebhookRuntime {
  deps: BotDeps;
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

const row = (e: EvoEvent) => ({
  wamid: e.wamid,
  direction: e.kind === "IN" ? "IN" : e.kind === "STATUS" ? "STATUS" : "OUT",
  status: e.status,
  phone: e.phone,
  name: e.name,
  body: e.body,
  raw: e.raw,
  event_at: e.eventAt,
  // Só mensagens recebidas e falhas de entrega esperam tratamento.
  processed: e.kind === "IN" || e.status === "failed" ? 0 : 1,
});

/** Grava sem duplicar (a Evolution repete entregas) e devolve SÓ o que era novo. */
async function store(events: EvoEvent[]): Promise<(WhatsAppEvent & { kind: EvoEvent["kind"] })[]> {
  const inserted = unwrap(
    await getSupabase()
      .from("whatsapp_events")
      .upsert(events.map(row), { onConflict: "wamid,direction,status", ignoreDuplicates: true })
      .select("*"),
  ) as WhatsAppEvent[];

  return inserted.map((r) => ({
    ...r,
    kind: events.find((e) => e.wamid === r.wamid && row(e).direction === r.direction && e.status === r.status)?.kind ?? "STATUS",
  }));
}

export async function handleWebhookRequest(
  req: Request,
  env: WebhookEnv,
  runtime: WebhookRuntime,
): Promise<Response> {
  if (req.method !== "POST") return text("method not allowed", 405);

  const url = new URL(req.url);
  const given = req.headers.get("x-webhook-secret") ?? url.searchParams.get("secret") ?? "";

  if (!env.secret || !safeEqual(given, env.secret)) return text("unauthorized", 401);

  const raw = await req.text();

  if (raw.length > MAX_BODY) return text("payload too large", 413);

  let payload: unknown;

  try {
    payload = JSON.parse(raw);
  } catch {
    return text("bad json", 400);
  }

  const events = parseEvolutionPayload(payload, { instance: env.instance || undefined });

  if (events.length === 0) return text("ok");

  let fresh: Awaited<ReturnType<typeof store>>;

  try {
    fresh = await store(events);
  } catch {
    // Não gravou: a Evolution tenta de novo mais tarde.
    return text("storage error", 500);
  }

  for (const e of fresh) {
    if (e.kind === "IN") {
      runtime.background(handleInboundEvent(e, runtime.deps).catch(() => undefined));
    } else if (e.kind === "OUT_HUMAN") {
      runtime.background(handleHumanTakeover({ phone: e.phone, body: e.body, wamid: e.wamid }, runtime.deps).catch(() => undefined));
    }
  }

  return text("ok");
}
