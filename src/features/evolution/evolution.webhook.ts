/**
 * Lê os eventos que a Evolution API envia ao webhook. A documentação não traz exemplos do
 * formato de cada evento, então o leitor aceita as variações conhecidas (nome do evento com
 * ponto ou sublinhado, mensagem única ou lista) e IGNORA o que não reconhece em vez de chutar.
 * O conteúdo bruto fica guardado em `raw` para conferência.
 */

import type { Media, MessageStatus } from "../chat/chat.types";

export type EvoEventKind = "IN" | "OUT_HUMAN" | "OUT_API" | "STATUS";

export interface EvoEvent {
  kind: EvoEventKind;
  /** ID da mensagem no WhatsApp (chave de deduplicação). */
  wamid: string;
  phone: string | null;
  name: string | null;
  body: string | null;
  /** Tipo de mídia quando a mensagem não é texto. */
  media: Media | null;
  eventAt: string | null;
  status: MessageStatus;
  raw: string;
}

const eventName = (payload: any): string =>
  String(payload?.event ?? "").trim().toLowerCase().replace(/_/g, ".");

const PERSONAL_JID = /@(s\.whatsapp\.net|c\.us)$/;

export const toPhone = (jid: unknown): string | null => {
  if (typeof jid !== "string" || !PERSONAL_JID.test(jid)) return null;

  const d = jid.split("@")[0].split(":")[0].replace(/\D/g, "");

  return d.length >= 10 && d.length <= 15 ? d : null;
};

/**
 * Telefone do contato: o JID comum, ou o "alternativo" quando o WhatsApp esconde o número (@lid).
 * `payload.sender` NÃO serve: na Evolution ele é o número da própria instância (o seu).
 */
export function phoneOf(msg: any): string | null {
  const key = msg?.key ?? {};
  const direct = toPhone(key.remoteJid);

  if (direct) return direct;

  if (typeof key.remoteJid === "string" && key.remoteJid.endsWith("@lid")) {
    return (
      toPhone(key.remoteJidAlt) ??
      toPhone(msg?.remoteJidAlt) ??
      toPhone(key.senderPn) ??
      toPhone(msg?.senderPn) ??
      // Sem o número, o próprio identificador: dá para conversar, e a mensagem não se perde.
      key.remoteJid
    );
  }

  return null;
}

export const isIgnoredChat = (jid: unknown): boolean =>
  typeof jid !== "string" ||
  jid.endsWith("@g.us") ||
  jid.endsWith("@newsletter") ||
  jid === "status@broadcast" ||
  jid.endsWith("@broadcast");

const seconds = (ts: unknown): string | null => {
  const raw = typeof ts === "object" && ts !== null ? ((ts as any).low ?? (ts as any).toString?.()) : ts;
  const n = Number(raw);

  return Number.isFinite(n) && n > 0 ? new Date(n * 1000).toISOString() : null;
};

/** Texto da mensagem. Mídia vira a legenda (ou o nome do tipo) mais o campo `media`. */
function textOf(message: any): { body: string; media: EvoEvent["media"] } | null {
  if (!message || typeof message !== "object") return null;

  if (message.protocolMessage || message.reactionMessage || message.senderKeyDistributionMessage) {
    return null;
  }

  const m = message.ephemeralMessage?.message ?? message.viewOnceMessage?.message ?? message.viewOnceMessageV2?.message ?? message;

  const plain =
    m.conversation ??
    m.extendedTextMessage?.text ??
    m.buttonsResponseMessage?.selectedDisplayText ??
    m.templateButtonReplyMessage?.selectedDisplayText ??
    m.listResponseMessage?.title;

  if (typeof plain === "string" && plain.trim()) return { body: plain, media: null };

  const caption = (part: any): string | null =>
    typeof part?.caption === "string" && part.caption.trim() ? part.caption : null;
  const doc = m.documentMessage ?? m.documentWithCaptionMessage?.message?.documentMessage;

  if (m.audioMessage) return { body: "Áudio", media: "audio" };
  if (m.imageMessage) return { body: caption(m.imageMessage) ?? "Foto", media: "image" };
  if (m.videoMessage) return { body: caption(m.videoMessage) ?? "Vídeo", media: "video" };
  if (doc) return { body: caption(doc) ?? doc.fileName ?? doc.title ?? "Documento", media: "document" };
  if (m.stickerMessage) return { body: "Figurinha", media: "sticker" };
  if (m.locationMessage || m.liveLocationMessage) return { body: "Localização", media: "location" };
  if (m.contactMessage || m.contactsArrayMessage) return { body: "Contato", media: "contact" };

  return null;
}

const STATUS_MAP: Record<string, MessageStatus> = {
  server_ack: "sent",
  delivery_ack: "delivered",
  delivered: "delivered",
  read: "read",
  played: "read",
  error: "failed",
  failed: "failed",
};

/** Uma mensagem do WhatsApp no formato do app, ou null quando não é conversa com uma pessoa. */
export function readMessage(msg: any, fromApi = false): EvoEvent | null {
  const key = msg?.key ?? {};

  if (!key.id || isIgnoredChat(key.remoteJid)) return null;

  const text = textOf(msg?.message);

  if (!text) return null;

  const kind: EvoEventKind = fromApi ? "OUT_API" : key.fromMe === true ? "OUT_HUMAN" : "IN";

  return {
    kind,
    wamid: String(key.id),
    phone: phoneOf(msg),
    name: kind === "IN" && msg?.pushName ? String(msg.pushName) : null,
    body: text.body,
    media: text.media,
    eventAt: seconds(msg?.messageTimestamp),
    status: kind === "IN" ? "received" : "sent",
    raw: JSON.stringify(msg),
  };
}

/** Mensagens do payload: objeto único, lista ou { messages: [...] }. */
function messagesOf(data: any): any[] {
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.messages)) return data.messages;

  return data && typeof data === "object" ? [data] : [];
}

/** Eventos úteis do payload (vazio quando é algo que o bot não usa). */
export function parseEvolutionPayload(
  payload: any,
  options: { instances?: string[] } = {},
): EvoEvent[] {
  if (!payload || typeof payload !== "object") return [];

  // Outra instância no mesmo servidor: não é nossa.
  if (options.instances && payload.instance && !options.instances.includes(String(payload.instance))) return [];

  const name = eventName(payload);
  const events: EvoEvent[] = [];

  if (name === "messages.upsert" || name === "send.message") {
    for (const msg of messagesOf(payload.data)) {
      const read = readMessage(msg, name === "send.message");

      if (read) events.push(read);
    }

    return events;
  }

  if (name === "messages.update") {
    for (const u of messagesOf(payload.data)) {
      const id = u?.keyId ?? u?.key?.id ?? u?.messageId;
      const status = STATUS_MAP[String(u?.status ?? u?.update?.status ?? "").toLowerCase()];
      const jid = u?.remoteJid ?? u?.key?.remoteJid;

      if (!id || !status || isIgnoredChat(jid)) continue;

      events.push({
        kind: "STATUS",
        wamid: String(id),
        phone: toPhone(jid),
        name: null,
        body: null,
        media: null,
        eventAt: null,
        status,
        raw: JSON.stringify(u),
      });
    }
  }

  return events;
}
