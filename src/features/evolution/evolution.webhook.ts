/**
 * Lê os eventos que a Evolution API envia ao webhook. A documentação não traz exemplos do
 * formato de cada evento, então o leitor aceita as variações conhecidas (nome do evento com
 * ponto ou sublinhado, mensagem única ou lista) e IGNORA o que não reconhece em vez de chutar.
 * O conteúdo bruto fica guardado em `raw` para conferência.
 */

export type EvoEventKind = "IN" | "OUT_HUMAN" | "OUT_API" | "STATUS";

export interface EvoEvent {
  kind: EvoEventKind;
  /** ID da mensagem no WhatsApp (chave de deduplicação). */
  wamid: string;
  phone: string | null;
  name: string | null;
  body: string | null;
  /** Tipo de mídia quando a mensagem não é texto. */
  media: "audio" | "image" | "video" | "document" | "sticker" | "location" | "contact" | "other" | null;
  eventAt: string | null;
  /** received | human | sent | delivered | read | failed */
  status: string;
  raw: string;
}

const eventName = (payload: any): string =>
  String(payload?.event ?? "").trim().toLowerCase().replace(/_/g, ".");

const PERSONAL_JID = /@(s\.whatsapp\.net|c\.us)$/;

const toPhone = (jid: unknown): string | null => {
  if (typeof jid !== "string" || !PERSONAL_JID.test(jid)) return null;

  const d = jid.split("@")[0].split(":")[0].replace(/\D/g, "");

  return d.length >= 10 && d.length <= 15 ? d : null;
};

/**
 * Telefone do contato: o JID comum, ou o "alternativo" quando o WhatsApp esconde o número (@lid).
 * `payload.sender` NÃO serve: na Evolution ele é o número da própria instância (o seu).
 */
function phoneOf(msg: any): string | null {
  const key = msg?.key ?? {};
  const direct = toPhone(key.remoteJid);

  if (direct) return direct;

  if (typeof key.remoteJid === "string" && key.remoteJid.endsWith("@lid")) {
    return (
      toPhone(key.remoteJidAlt) ??
      toPhone(msg?.remoteJidAlt) ??
      toPhone(key.senderPn) ??
      toPhone(msg?.senderPn)
    );
  }

  return null;
}

const isIgnoredChat = (jid: unknown): boolean =>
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

/** Mídia sem texto vira um aviso (o conteúdo real só se vê no WhatsApp): nunca inventamos. */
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

  if (m.audioMessage) {
    return { body: "[áudio recebido: abra no WhatsApp para ouvir]", media: "audio" };
  }

  if (m.imageMessage) {
    const c = m.imageMessage.caption;

    return { body: `[imagem recebida${c ? `: ${c}` : ""}]`, media: "image" };
  }

  if (m.videoMessage) {
    const c = m.videoMessage.caption;

    return { body: c ? `[vídeo recebido: ${c}]` : "[vídeo recebido: abra no WhatsApp]", media: "video" };
  }

  if (m.documentMessage || m.documentWithCaptionMessage) {
    const c = m.documentMessage?.caption ?? m.documentWithCaptionMessage?.message?.documentMessage?.caption;

    return { body: c ? `[documento recebido: ${c}]` : "[documento recebido: abra no WhatsApp]", media: "document" };
  }

  if (m.stickerMessage) return { body: "[figurinha recebida]", media: "sticker" };
  if (m.locationMessage || m.liveLocationMessage) return { body: "[localização recebida]", media: "location" };
  if (m.contactMessage || m.contactsArrayMessage) return { body: "[contato recebido: abra no WhatsApp]", media: "contact" };

  return null;
}

const STATUS_MAP: Record<string, string> = {
  server_ack: "sent",
  delivery_ack: "delivered",
  delivered: "delivered",
  read: "read",
  played: "read",
  error: "failed",
  failed: "failed",
};

/** Mensagens do payload: objeto único, lista ou { messages: [...] }. */
function messagesOf(data: any): any[] {
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.messages)) return data.messages;

  return data && typeof data === "object" ? [data] : [];
}

/** Eventos úteis do payload (vazio quando é algo que o bot não usa). */
export function parseEvolutionPayload(
  payload: any,
  options: { instance?: string } = {},
): EvoEvent[] {
  if (!payload || typeof payload !== "object") return [];

  // Outra instância no mesmo servidor: não é nossa.
  if (options.instance && payload.instance && String(payload.instance) !== options.instance) return [];

  const name = eventName(payload);
  const events: EvoEvent[] = [];

  if (name === "messages.upsert" || name === "send.message") {
    for (const msg of messagesOf(payload.data)) {
      const key = msg?.key ?? {};

      if (!key.id || isIgnoredChat(key.remoteJid)) continue;

      const text = textOf(msg?.message);

      if (!text) continue;

      const fromMe = key.fromMe === true || name === "send.message";
      const kind: EvoEventKind = name === "send.message" ? "OUT_API" : fromMe ? "OUT_HUMAN" : "IN";

      events.push({
        kind,
        wamid: String(key.id),
        phone: phoneOf(msg),
        name: kind === "IN" ? (msg?.pushName ? String(msg.pushName) : null) : null,
        body: text.body,
        media: text.media,
        eventAt: seconds(msg?.messageTimestamp),
        status: kind === "IN" ? "received" : kind === "OUT_HUMAN" ? "human" : "sent",
        raw: JSON.stringify(msg),
      });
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
