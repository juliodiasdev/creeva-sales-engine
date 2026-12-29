import { getSupabase } from "../../lib/store";
import type { ClaudeJson, ClaudeTurn } from "../ai/anthropic.client";
import { findContact, finishSending, insertMessage, lastMessages, markFailed, updateContact } from "../chat/chat.repository";
import type { Contact, Message } from "../chat/chat.types";
import { typingDelayMs } from "../evolution/evolution.api";

import { ANSWER_SCHEMA, buildSystemPrompt, readAnswer } from "./bot.prompt";
import type { BotAnswer } from "./bot.prompt";
import { botStateFor, loadBotSettings } from "./bot.settings";
import type { BotSettings } from "./bot.settings";
import { isOptOut } from "./optout";

/**
 * O bot: responde quem escreveu, e só quem escreveu, dentro dos limites da tela Bot.
 * Quando não é seguro responder, a conversa passa para você e o bot silencia nela até você
 * devolver. Se você responder (pelo app ou pelo celular), ele também silencia.
 */

export const OPT_OUT_CONFIRMATION = "Combinado! Não enviaremos mais mensagens. Obrigado pela atenção.";
export const AUDIO_NOTE = "Recebi seu áudio! Por aqui ainda não consigo ouvir áudios. Pode me escrever por texto?";

/** Mensagem mais velha que isto (número ficou desconectado e voltou) não recebe resposta automática. */
const STALE_MS = 6 * 3_600_000;
/** Mensagens lidas para as contagens, e quantas delas vão para o Claude. */
const HISTORY = 80;
const CONTEXT = 30;

export interface BotDeps {
  claude: ClaudeJson;
  /** Envia pelo WhatsApp. */
  send: (waNumber: string, text: string, delayMs: number) => Promise<{ id: string | null }>;
  sleep: (ms: number) => Promise<void>;
  now: () => Date;
  /** Espera antes de responder: junta mensagens seguidas numa resposta só. */
  debounceMs: number;
}

export type BotResult =
  | { action: "SILENT"; reason: string }
  | { action: "HANDOFF"; reason: string }
  | { action: "REPLIED"; text: string };

const silent = (reason: string): BotResult => ({ action: "SILENT", reason });
const reasonOf = (err: unknown) => (err instanceof Error ? err.message : "erro inesperado");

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

/** Das 8h às 18h, ou atravessando a meia-noite (18h às 8h). */
export function withinHours(hour: number, start: number, end: number): boolean {
  return start < end ? hour >= start && hour < end : hour >= start || hour < end;
}

/** Histórico no formato do Claude: falas alternadas, começando pela pessoa. */
export function toTurns(messages: Pick<Message, "direction" | "body" | "media">[]): ClaudeTurn[] {
  const turns: ClaudeTurn[] = [];

  for (const m of messages) {
    const role = m.direction === "IN" ? "user" : "assistant";
    const text = m.media ? `[arquivo enviado: ${m.body}]` : m.body;
    const last = turns[turns.length - 1];

    if (last?.role === role) last.content += `\n${text}`;
    else if (last || role === "user") turns.push({ role, content: text });
  }

  return turns;
}

/** Pede ao Claude a próxima resposta. Também é o que a tela Bot usa em "Testar". */
export async function writeAnswer(
  turns: ClaudeTurn[],
  settings: Pick<BotSettings, "botName" | "company" | "instructions" | "model">,
  contactName: string | null,
  deps: Pick<BotDeps, "claude" | "now">,
): Promise<BotAnswer> {
  return readAnswer(
    await deps.claude({
      model: settings.model,
      system: buildSystemPrompt(settings, contactName, deps.now()),
      turns,
      schema: ANSWER_SCHEMA,
    }),
  );
}

async function handoff(contactId: number, reason: string): Promise<BotResult> {
  await updateContact(contactId, { handoff_reason: reason });

  return { action: "HANDOFF", reason };
}

/** Grava como "enviando" ANTES de enviar: é o que separa o envio nosso de um feito pelo celular. */
export async function deliver(
  contact: Contact,
  text: string,
  author: "BOT" | "HUMAN",
  delayMs: number,
  send: BotDeps["send"],
): Promise<void> {
  const message = (await insertMessage({ contactId: contact.id, direction: "OUT", author, body: text, status: "sending" }))!;
  let sent: { id: string | null };

  try {
    sent = await send(contact.wa_number, text, delayMs);
  } catch (err) {
    await markFailed(message.id).catch(() => undefined);
    throw err;
  }

  // Já saiu para a pessoa: falha ao anotar não pode virar "não enviada" nem um segundo envio.
  await finishSending(message.id, sent.id).catch(() => undefined);
}

async function botMessagesToday(now: Date): Promise<number> {
  const { count, error } = await getSupabase()
    .from("chat_messages")
    .select("id", { count: "exact", head: true })
    .eq("author", "BOT")
    .gte("created_at", startOfDayBrazilIso(now));

  if (error) throw new Error(error.message);

  return count ?? 0;
}

/** Trata uma mensagem recebida que acabou de ser gravada. */
export async function handleInbound(contactId: number, message: Message, deps: BotDeps): Promise<BotResult> {
  let contact = await findContact(contactId);

  if (!contact) return silent("contato apagado");

  // Pedido de parar vale sempre, mesmo com o bot desligado.
  if (!message.media && isOptOut(message.body)) {
    if (contact.opted_out === 1) return silent("já pediu para parar");

    const active = botStateFor(contact, await loadBotSettings()) === "ACTIVE";

    await updateContact(contactId, { opted_out: 1 });
    if (active) await deliver(contact, OPT_OUT_CONFIRMATION, "BOT", 1500, deps.send).catch(() => undefined);

    return silent("pediu para parar");
  }

  if (botStateFor(contact, await loadBotSettings()) !== "ACTIVE") return silent("bot não atende este contato");

  // Junta mensagens seguidas: só a execução da ÚLTIMA mensagem responde.
  await deps.sleep(deps.debounceMs);

  const history = (await lastMessages(contactId, HISTORY)).filter((m) => m.status !== "failed");
  const lastIn = [...history].reverse().find((m) => m.direction === "IN");

  if (lastIn && lastIn.id !== message.id) return silent("chegou outra mensagem: ela responde");

  // Tudo pode ter mudado durante a espera.
  const settings = await loadBotSettings();

  contact = await findContact(contactId);
  if (!contact || botStateFor(contact, settings) !== "ACTIVE") return silent("bot não atende este contato");

  const now = deps.now();

  if (now.getTime() - new Date(message.sent_at).getTime() > STALE_MS) {
    return handoff(contactId, "Mensagem antiga, entregue com atraso pelo WhatsApp.");
  }

  if (!withinHours(hourInBrazil(now), settings.hoursStart, settings.hoursEnd)) {
    // Sem passar para você: no próximo horário o bot volta a atender sozinho.
    return silent("fora do horário do bot");
  }

  if (message.media) {
    if (message.media === "audio" && !history.some((m) => m.body === AUDIO_NOTE)) {
      try {
        await deliver(contact, AUDIO_NOTE, "BOT", 1500, deps.send);

        return { action: "REPLIED", text: AUDIO_NOTE };
      } catch (err) {
        return handoff(contactId, `Falha ao enviar: ${reasonOf(err)}`);
      }
    }

    return handoff(contactId, "Enviou um arquivo que o bot não consegue ler.");
  }

  // Respostas do bot desde a última mensagem sua.
  const lastHuman = history.map((m) => m.author === "HUMAN" || m.author === "PHONE").lastIndexOf(true);
  const since = contact.bot_since ? new Date(contact.bot_since).getTime() : 0;
  const streak = history.slice(lastHuman + 1).filter((m) => m.author === "BOT" && new Date(m.created_at).getTime() > since).length;

  if (streak >= settings.maxReplies) return handoff(contactId, `O bot já respondeu ${streak} vezes nesta conversa.`);
  if ((await botMessagesToday(now)) >= settings.dailyLimit) {
    return handoff(contactId, `Limite de ${settings.dailyLimit} respostas do bot por dia atingido.`);
  }

  let answer: BotAnswer;

  try {
    answer = await writeAnswer(toTurns(history.slice(-CONTEXT)), settings, contact.name, deps);
  } catch (err) {
    return handoff(contactId, `O bot não conseguiu responder: ${reasonOf(err)}`);
  }

  // Enquanto o Claude escrevia: chegou mais uma mensagem, você assumiu ou desligou o bot?
  const [latest, fresh, current] = await Promise.all([lastMessages(contactId, 5), findContact(contactId), loadBotSettings()]);

  if (latest.some((m) => m.direction === "IN" && m.id > message.id)) return silent("chegou outra mensagem: ela responde");
  if (!fresh || botStateFor(fresh, current) !== "ACTIVE") return silent("a conversa mudou antes do envio");

  if (answer.message) {
    const introduce = settings.disclosure && !history.some((m) => m.author === "BOT" && m.body !== AUDIO_NOTE);
    const text = introduce ? `${answer.message}\n\n_${settings.botName}, assistente virtual da ${settings.company}_` : answer.message;

    try {
      await deliver(fresh, text, "BOT", typingDelayMs(answer.message), deps.send);
    } catch (err) {
      return handoff(contactId, `Falha ao enviar: ${reasonOf(err)}`);
    }

    if (!answer.handoff) return { action: "REPLIED", text };
  }

  return handoff(contactId, answer.handoff_reason);
}

/** Você assumiu a conversa: o bot, se estava atendendo, silencia. */
export async function takeOver(contact: Contact, reason: string): Promise<void> {
  if (botStateFor(contact, { ...(await loadBotSettings()), enabled: true }) === "ACTIVE") {
    await updateContact(contact.id, { handoff_reason: reason });
  }
}

/** Mensagem que saiu do número sem passar pelo app: ou é o eco de um envio nosso, ou foi pelo celular. */
export async function handlePhoneMessage(
  contact: Contact,
  event: { wamid: string; body: string; media: Message["media"]; raw: string; sentAt: string | null },
  deps: Pick<BotDeps, "sleep" | "now">,
): Promise<"OURS" | "PHONE"> {
  // O aviso pode chegar antes de o envio terminar de ser anotado.
  await deps.sleep(2_500);

  const since = deps.now().getTime() - 3 * 60_000;
  const ours = (await lastMessages(contact.id, 20)).some(
    (m) =>
      m.wamid === event.wamid ||
      (m.direction === "OUT" && m.author !== "PHONE" && !m.wamid && m.body.trim() === event.body.trim() && new Date(m.created_at).getTime() >= since),
  );

  if (ours) return "OURS";

  const stored = await insertMessage({
    contactId: contact.id,
    wamid: event.wamid,
    direction: "OUT",
    author: "PHONE",
    body: event.body,
    media: event.media,
    raw: event.raw,
    status: "sent",
    sentAt: event.sentAt,
  });

  if (stored) await takeOver(contact, "Você respondeu pelo celular.");

  return "PHONE";
}
