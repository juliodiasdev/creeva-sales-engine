import { getSupabase, nowIso, unwrap } from "../../lib/store";

import {
  findProspectByCompanyRepository,
  getOrCreateConversationRepository,
  insertMessageRepository,
  listMessagesRepository,
  updateConversationRepository,
} from "../agent/agent.repository";
import { approveDraft, discardDraft, draftReply } from "../agent/agent.service";
import { logOutgoingMessage, pendingOptOut } from "../agent/conversation.service";
import { claudeChatJson } from "../ai/anthropic.client";
import type { ClaudeChatJson } from "../ai/anthropic.client";
import { isCompanySuppressed } from "../compliance/suppression.service";
import { getSetting } from "../settings/settings.service";
import { findCompanyByPhone, isMediaPlaceholder, processInboundEvent } from "../whatsapp/inbox.service";
import type { WhatsAppEvent } from "../whatsapp/inbox.service";
import { phoneVariants } from "../whatsapp/phone";
import { getWhatsAppProvider } from "../whatsapp/provider";
import { typingDelayMs } from "../evolution/evolution.api";

/**
 * Bot de respostas por WhatsApp (Evolution API). Responde SOZINHO, mas só dentro de limites:
 *  - só a quem já escreveu e que está em abordagem (nunca inicia conversa);
 *  - nunca a quem pediu para parar; pedido de parar é confirmado uma vez e a empresa é suprimida;
 *  - áudio, dúvida de preço/jurídica, irritação, pedido de reunião ou limite atingido: PASSA PARA
 *    VOCÊ (o bot silencia nessa conversa até você retomar);
 *  - se você responder pelo celular, o bot silencia sozinho.
 * O texto passa pelas mesmas regras do rascunho do Claude (sem preço, sem link, sem inventar).
 */

/** Etapas do funil em que o bot pode falar. Proposta, reunião e clientes são conversa sua. */
const BOT_STATUSES = ["READY", "CONTACTED", "REPLIED", "NURTURE"];

export const OPT_OUT_CONFIRMATION = "Combinado! Não enviaremos mais mensagens. Obrigado pela atenção.";
export const AUDIO_NOTE = "Recebi seu áudio! No momento não consigo ouvir áudios por aqui. Pode me escrever por texto?";

export interface BotSettings {
  enabled: boolean;
  maxReplies: number;
  dailyLimit: number;
  hoursStart: number;
  hoursEnd: number;
  disclosure: boolean;
  optoutConfirm: boolean;
  agency: string;
}

const num = (value: string | null, fallback: number) => {
  const n = Number(value);

  return Number.isFinite(n) && n >= 0 ? n : fallback;
};

/** Mensagem mais velha que isto (número ficou desconectado e voltou) não recebe resposta automática. */
const STALE_MS = 6 * 3_600_000;

const signature = (agency: string) => `— Assistente virtual da ${agency}`;

export async function loadBotSettings(): Promise<BotSettings> {
  const [provider, enabled, maxReplies, dailyLimit, start, end, disclosure, optout, agency] = await Promise.all([
    getWhatsAppProvider(),
    getSetting("bot_auto_reply"),
    getSetting("bot_max_replies"),
    getSetting("bot_daily_limit"),
    getSetting("bot_hours_start"),
    getSetting("bot_hours_end"),
    getSetting("bot_disclosure"),
    getSetting("bot_optout_confirm"),
    getSetting("company_name"),
  ]);

  return {
    // Voltar para o WhatsApp oficial (Meta) desliga o bot, mesmo com a opção ainda marcada.
    enabled: enabled === "1" && provider === "EVOLUTION",
    maxReplies: Math.max(1, num(maxReplies, 6)),
    dailyLimit: Math.max(1, num(dailyLimit, 100)),
    hoursStart: Math.min(24, num(start, 0)),
    hoursEnd: Math.min(24, num(end, 24)),
    disclosure: disclosure !== "0",
    optoutConfirm: optout !== "0",
    agency: agency ?? "Creava Digital",
  };
}

/** Hora (0–23) em Brasília. */
export function hourInBrazil(now: Date): number {
  return Number(
    new Intl.DateTimeFormat("en-US", { timeZone: "America/Sao_Paulo", hour: "numeric", hourCycle: "h23" })
      .formatToParts(now)
      .find((p) => p.type === "hour")?.value,
  );
}

/** Início do dia em Brasília (UTC-3, sem horário de verão), em ISO. */
export function startOfDayBrazilIso(now: Date): string {
  const brt = new Date(now.getTime() - 3 * 3_600_000);

  return new Date(Date.UTC(brt.getUTCFullYear(), brt.getUTCMonth(), brt.getUTCDate(), 3)).toISOString();
}

export interface BotDeps {
  chat: ClaudeChatJson;
  /** Envia pelo WhatsApp (Evolution API). */
  send: (phone: string, text: string, delayMs: number) => Promise<{ id: string | null }>;
  sleep: (ms: number) => Promise<void>;
  now: () => Date;
  /** Espera antes de responder: junta mensagens seguidas numa resposta só. */
  debounceMs: number;
}

export const defaultDeps = (send: BotDeps["send"]): BotDeps => ({
  chat: claudeChatJson,
  send,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: () => new Date(),
  debounceMs: 8_000,
});

export type BotResult =
  | { action: "NOT_IMPORTED"; reason: string }
  | { action: "OFF" }
  | { action: "SILENT"; reason: string }
  | { action: "HANDOFF"; reason: string; replied: boolean }
  | { action: "REPLIED"; messageId: number; intent: string; text: string }
  | { action: "ERROR"; message: string };

/** Formas em que o número pode estar gravado em `whatsapp_events` (com DDI 55, sem ele, com e sem o 9). */
const storedPhones = (phone: string): string[] => {
  const variants = phoneVariants(phone);

  return [...new Set([phone.replace(/\D/g, ""), ...variants, ...variants.map((v) => `55${v}`)])];
};

/** Registra o envio na tabela de eventos (o que prova que a mensagem foi nossa, não sua). */
async function recordOutEvent(phone: string, text: string, id: string | null, now: Date): Promise<void> {
  unwrap(
    await getSupabase()
      .from("whatsapp_events")
      .upsert(
        {
          wamid: id ?? `bot-${now.getTime()}-${Math.random().toString(36).slice(2, 8)}`,
          direction: "OUT",
          status: "sent",
          phone,
          body: text,
          processed: 1,
          event_at: now.toISOString(),
        },
        { onConflict: "wamid,direction,status", ignoreDuplicates: true },
      ),
  );
}

async function setHandoff(conversationId: number, reason: string): Promise<void> {
  await updateConversationRepository(conversationId, { handoff_reason: reason });
}

/** Passa a conversa para você; o bot silencia até alguém retomar. */
async function handoff(conversationId: number, reason: string, replied = false): Promise<BotResult> {
  await setHandoff(conversationId, reason);

  return { action: "HANDOFF", reason, replied };
}

/** Texto fixo do bot (sem IA): registra no histórico e no log de envios. */
async function sendFixed(
  companyId: number,
  phone: string,
  text: string,
  deps: BotDeps,
): Promise<void> {
  const sent = await deps.send(phone, text, typingDelayMs(text));

  await recordOutEvent(phone, text, sent.id, deps.now());

  const conversation = await getOrCreateConversationRepository(companyId);

  await insertMessageRepository({
    conversationId: conversation.id,
    companyId,
    direction: "OUT",
    author: "BOT",
    body: text,
    status: "SENT",
  });
}

/** Última conferência, já com o texto pronto. Devolve o motivo para NÃO enviar, ou null. */
async function blockedBeforeSend(companyId: number, draftAskedHandoff: boolean): Promise<string | null> {
  const [suppressed, conversation, settings, prospect] = await Promise.all([
    isCompanySuppressed(companyId),
    getOrCreateConversationRepository(companyId),
    loadBotSettings(),
    findProspectByCompanyRepository(companyId),
  ]);

  if (suppressed || conversation.opted_out === 1) return "não contatar";
  if (!settings.enabled) return "bot desligado";
  if (!prospect || !BOT_STATUSES.includes(prospect.status)) return "etapa do funil é conversa sua";
  // Com intent HANDOFF, o motivo gravado é do próprio rascunho.
  if (conversation.handoff_reason && !draftAskedHandoff) return "conversa está com você";

  return null;
}

/**
 * Trata uma mensagem recebida: importa para o histórico (mesmo caminho do app) e, com o bot
 * ligado e dentro dos limites, responde. Cada passo que não é seguro vira "passei para você".
 */
export async function handleInboundEvent(event: WhatsAppEvent, deps: BotDeps): Promise<BotResult> {
  const outcome = await processInboundEvent(event);

  if (outcome.state !== "IMPORTED") {
    return { action: "NOT_IMPORTED", reason: outcome.state === "UNKNOWN" ? "número fora da abordagem" : outcome.state };
  }

  const settings = await loadBotSettings();

  if (!settings.enabled) return { action: "OFF" };

  const { companyId } = outcome;
  const phone = event.phone ?? "";

  // Pedido formal de parar: a empresa já está suprimida. Uma confirmação curta, uma única vez.
  if (outcome.autoSuppressed) {
    if (settings.optoutConfirm && phone) {
      const history = await listMessagesRepository(companyId);

      if (!history.some((m) => m.direction === "OUT" && m.body === OPT_OUT_CONFIRMATION)) {
        await sendFixed(companyId, phone, OPT_OUT_CONFIRMATION, deps).catch(() => undefined);
      }
    }

    return { action: "SILENT", reason: "pediu para parar" };
  }

  const prospect = await findProspectByCompanyRepository(companyId);

  if (!prospect || !BOT_STATUSES.includes(prospect.status)) {
    return { action: "SILENT", reason: "etapa do funil é conversa sua" };
  }

  // Junta mensagens seguidas: só a execução da ÚLTIMA mensagem responde.
  await deps.sleep(deps.debounceMs);

  const conversation = await getOrCreateConversationRepository(companyId);
  const messages = await listMessagesRepository(companyId);
  const sent = messages.filter((m) => m.status !== "DRAFT");

  if (sent[sent.length - 1]?.id !== outcome.messageId) {
    return { action: "SILENT", reason: "chegou outra mensagem: ela responde" };
  }

  if (conversation.opted_out === 1 || (await isCompanySuppressed(companyId))) {
    return { action: "SILENT", reason: "não contatar" };
  }

  if (conversation.handoff_reason) {
    return { action: "SILENT", reason: "conversa está com você" };
  }

  if (!phone) return { action: "SILENT", reason: "sem número para responder" };

  const receivedAt = event.event_at ? new Date(event.event_at).getTime() : null;

  // Número reconectado: a Evolution entrega de uma vez o que chegou enquanto estava fora.
  if (receivedAt !== null && deps.now().getTime() - receivedAt > STALE_MS) {
    return handoff(conversation.id, "Mensagem antiga, entregue com atraso pelo WhatsApp: veja a conversa e responda você.");
  }

  // Mídia: o bot não entende. Áudio recebe um aviso fixo; o resto vai para você.
  const body = event.body ?? "";

  if (isMediaPlaceholder(body)) {
    if (/^\[áudio recebido/i.test(body) && !messages.some((m) => m.body === AUDIO_NOTE)) {
      try {
        await sendFixed(companyId, phone, AUDIO_NOTE, deps);

        return { action: "SILENT", reason: "pedi texto no lugar do áudio" };
      } catch (err) {
        return handoff(conversation.id, `Não consegui responder o áudio: ${err instanceof Error ? err.message : "erro"}`);
      }
    }

    return handoff(conversation.id, "Recebeu mídia (áudio, imagem, vídeo ou documento): veja no WhatsApp e responda você.");
  }

  // Pode ser um "não quero" sem as palavras formais: nunca responder no automático.
  if (pendingOptOut(messages)) {
    return handoff(conversation.id, "A mensagem parece um pedido para parar: confirme em “Não contatar mais” ou responda você.");
  }

  const now = deps.now();
  const hour = hourInBrazil(now);

  if (!(hour >= settings.hoursStart && hour < settings.hoursEnd)) {
    return handoff(conversation.id, `Fora do horário do bot (${settings.hoursStart}h às ${settings.hoursEnd}h): responda você.`);
  }

  // Respostas do bot desde a última mensagem sua (ou aprovada por você).
  const lastHuman = [...sent].reverse().findIndex((m) => m.direction === "OUT" && m.author !== "BOT");
  const sinceHuman = lastHuman === -1 ? sent : sent.slice(sent.length - lastHuman);
  const botReplies = sinceHuman.filter((m) => m.author === "BOT" && m.direction === "OUT").length;

  if (botReplies >= settings.maxReplies) {
    return handoff(conversation.id, `O bot já respondeu ${botReplies} vezes seguidas: assuma a conversa.`);
  }

  const today = unwrap(
    await getSupabase()
      .from("conversation_messages")
      .select("id")
      .eq("author", "BOT")
      .eq("status", "SENT")
      .gte("created_at", startOfDayBrazilIso(now)),
  ) as { id: number }[];

  if (today.length >= settings.dailyLimit) {
    return handoff(conversation.id, `Limite diário do bot (${settings.dailyLimit} respostas) atingido: responda você.`);
  }

  // O Claude escreve (mesmas regras do rascunho). Falha ao escrever: passa para você.
  let draft;

  try {
    draft = await draftReply(companyId, { auto: true }, deps.chat);
  } catch (err) {
    const message = err instanceof Error ? err.message : "erro";

    if (/Chegou uma mensagem nova/i.test(message)) {
      return { action: "SILENT", reason: "chegou outra mensagem: ela responde" };
    }

    return handoff(conversation.id, `O bot não conseguiu escrever a resposta (${message}). Responda você.`);
  }

  // Enquanto o Claude escrevia, você pode ter marcado "não contatar", assumido ou desligado o bot.
  try {
    const blocked = await blockedBeforeSend(companyId, draft.intent === "HANDOFF");

    if (blocked) {
      await discardDraft(draft.messageId);

      return { action: "SILENT", reason: blocked };
    }
  } catch (err) {
    await discardDraft(draft.messageId).catch(() => undefined);

    return handoff(conversation.id, `Não consegui conferir se podia enviar (${err instanceof Error ? err.message : "erro"}). Responda você.`);
  }

  // O aviso de áudio não se identifica: conta a assinatura, não "já houve mensagem do bot".
  const introduced = messages.some((m) => m.author === "BOT" && m.body.includes("— Assistente virtual da "));
  const text = settings.disclosure && !introduced
    ? `${draft.message}\n\n${signature(settings.agency)}`
    : draft.message;

  let sentMessage: { id: string | null };

  try {
    sentMessage = await deps.send(phone, text, typingDelayMs(text));
  } catch (err) {
    await discardDraft(draft.messageId).catch(() => undefined);

    return handoff(conversation.id, `Falha ao enviar pelo WhatsApp: ${err instanceof Error ? err.message : "erro"}. Responda você.`);
  }

  await recordOutEvent(phone, text, sentMessage.id, now).catch(() => undefined);

  // Já foi para o contato: se o registro falhar, o texto fica no histórico por outro caminho.
  try {
    await approveDraft(draft.messageId, text);
  } catch {
    await logOutgoingMessage(companyId, text, "AI").catch(() => undefined);
    await discardDraft(draft.messageId).catch(() => undefined);
  }

  // Quem pede reunião, valor ou fala com humano é conversa sua (draftReply já marcou o HANDOFF).
  if (draft.intent === "BOOK_MEETING") {
    await setHandoff(conversation.id, "Aceitou conversar ou pediu reunião: assuma para combinar o horário.");

    return { action: "HANDOFF", reason: "reunião", replied: true };
  }

  if (draft.intent === "HANDOFF") {
    // O Claude costuma informar o motivo; se não informou, o bot silencia do mesmo jeito.
    if (!(await getOrCreateConversationRepository(companyId)).handoff_reason) {
      await setHandoff(conversation.id, "O bot passou a conversa para você: responda.");
    }

    return { action: "HANDOFF", reason: "o bot passou para você", replied: true };
  }

  return { action: "REPLIED", messageId: draft.messageId, intent: draft.intent, text };
}

/**
 * Você respondeu pelo celular (mensagem enviada que NÃO partiu do app nem do bot): registra no
 * histórico e silencia o bot nessa conversa.
 */
export async function handleHumanTakeover(
  event: { phone: string | null; body: string | null; wamid: string },
  deps: Pick<BotDeps, "sleep" | "now">,
  graceMs = 2_500,
): Promise<{ action: "TAKEOVER" | "OURS" | "UNKNOWN" }> {
  if (!event.phone || !event.body) return { action: "UNKNOWN" };

  // O aviso do WhatsApp pode chegar antes de o envio ser registrado: espera um instante.
  await deps.sleep(graceMs);

  const since = new Date(deps.now().getTime() - 3 * 60_000).toISOString();
  const recent = unwrap(
    await getSupabase()
      .from("whatsapp_events")
      .select("body,wamid")
      .eq("direction", "OUT")
      .eq("status", "sent")
      .in("phone", storedPhones(event.phone))
      .gte("created_at", since),
  ) as { body: string | null; wamid: string }[];

  // Foi o app ou o bot que enviou (mesmo ID, ou o mesmo texto para o mesmo número há pouco).
  if (recent.some((o) => o.wamid === event.wamid || o.body?.trim() === event.body!.trim())) {
    return { action: "OURS" };
  }

  const companyId = await findCompanyByPhone(event.phone);

  if (!companyId || !(await findProspectByCompanyRepository(companyId))) return { action: "UNKNOWN" };

  const conversation = await getOrCreateConversationRepository(companyId);

  await logOutgoingMessage(companyId, event.body, "HUMAN");

  if (!conversation.handoff_reason) {
    await setHandoff(conversation.id, "Você respondeu pelo celular: o bot pausou nesta conversa.");
  }

  return { action: "TAKEOVER" };
}

/** Você retomou o bot numa conversa (limpa a passagem para humano). */
export async function resumeBot(companyId: number): Promise<void> {
  const conversation = await getOrCreateConversationRepository(companyId);

  unwrap(
    await getSupabase()
      .from("conversations")
      .update({ handoff_reason: null, updated_at: nowIso() })
      .eq("id", conversation.id),
  );
}
