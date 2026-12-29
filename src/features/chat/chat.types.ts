export type BotMode = "AUTO" | "ON" | "OFF";
export type Media = "audio" | "image" | "video" | "document" | "sticker" | "location" | "contact" | "other";
export type MessageStatus = "received" | "sending" | "sent" | "delivered" | "read" | "failed";

export interface Contact {
  id: number;
  /** Conexão (número seu) por onde esta pessoa fala. */
  channel: string;
  phone: string;
  wa_number: string;
  name: string | null;
  custom_name: string | null;
  notes: string | null;
  /** Etiquetas separadas por vírgula. */
  tags: string;
  bot_mode: BotMode;
  /** Preenchido = a conversa está com você; o bot fica em silêncio. */
  handoff_reason: string | null;
  /** Quando você devolveu a conversa ao bot. */
  bot_since: string | null;
  opted_out: number;
  last_message: string | null;
  last_direction: "IN" | "OUT" | null;
  last_message_at: string;
  created_at: string;
  photo_url: string | null;
  /** Identificador da conversa no WhatsApp (pode não ser o número). */
  chat_jid: string | null;
  /** Agente desta pessoa (null = o padrão). */
  agent_id: number | null;
  /** Onde a pessoa está no fluxo (JSON de FlowState). */
  flow_state: string | null;
}

export interface Message {
  id: number;
  contact_id: number;
  wamid: string | null;
  direction: "IN" | "OUT";
  /** PHONE = você, pelo celular. */
  author: "CONTACT" | "BOT" | "HUMAN" | "PHONE";
  body: string;
  media: Media | null;
  status: MessageStatus;
  seen: number;
  sent_at: string;
  created_at: string;
}

/** Tudo menos `raw`, que é grande e só o servidor usa. */
export const MESSAGE_COLUMNS =
  "id,contact_id,wamid,direction,author,body,media,status,seen,sent_at,created_at";
