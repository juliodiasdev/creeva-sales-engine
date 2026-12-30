import { getSupabase, unwrap } from "../../lib/store";

import { DEFAULT_CHANNEL } from "./channel";
import { MESSAGE_COLUMNS } from "./chat.types";
import type { Contact, Media, Message, MessageStatus } from "./chat.types";
import { contactKey } from "./phone";

/** Gravação de contatos e mensagens. Usada pelas funções do servidor. */

export async function findContact(id: number): Promise<Contact | null> {
  return unwrap(await getSupabase().from("chat_contacts").select("*").eq("id", id).maybeSingle()) as Contact | null;
}

/** Acha ou cria o contato pelo número do WhatsApp; atualiza o nome do perfil quando muda. */
export async function ensureContact(waNumber: string, name: string | null = null, channel = DEFAULT_CHANNEL): Promise<Contact> {
  const phone = contactKey(waNumber);
  const db = getSupabase();

  unwrap(
    await db
      .from("chat_contacts")
      .upsert({ channel, phone, wa_number: waNumber, name }, { onConflict: "channel,phone", ignoreDuplicates: true }),
  );

  const contact = unwrap(await db.from("chat_contacts").select("*").eq("channel", channel).eq("phone", phone).single()) as Contact;

  const changes = {
    ...(name && contact.name !== name ? { name } : {}),
    ...(contact.wa_number !== waNumber ? { wa_number: waNumber } : {}),
  };

  if (Object.keys(changes).length > 0) {
    unwrap(await db.from("chat_contacts").update(changes).eq("id", contact.id));
  }

  return { ...contact, ...changes };
}

export async function updateContact(
  id: number,
  changes: Partial<Pick<Contact, "custom_name" | "notes" | "tags" | "bot_mode" | "handoff_reason" | "opted_out" | "bot_since" | "agent_id" | "flow_state">>,
): Promise<void> {
  unwrap(await getSupabase().from("chat_contacts").update(changes).eq("id", id));
}

export interface NewMessage {
  contactId: number;
  wamid?: string | null;
  direction: "IN" | "OUT";
  author: Message["author"];
  body: string;
  media?: Media | null;
  raw?: string | null;
  status: MessageStatus;
  sentAt?: string | null;
}

/** Grava a mensagem. Devolve null quando ela já existia (entrega repetida do WhatsApp). */
export async function insertMessage(m: NewMessage): Promise<Message | null> {
  const db = getSupabase();
  const sentAt = m.sentAt ?? new Date().toISOString();
  const rows = unwrap(
    await db
      .from("chat_messages")
      .upsert(
        {
          contact_id: m.contactId,
          wamid: m.wamid ?? null,
          direction: m.direction,
          author: m.author,
          body: m.body,
          media: m.media ?? null,
          raw: m.media ? (m.raw ?? null) : null,
          status: m.status,
          seen: m.direction === "OUT" ? 1 : 0,
          sent_at: sentAt,
        },
        { onConflict: "contact_id,wamid", ignoreDuplicates: true },
      )
      .select(MESSAGE_COLUMNS),
  ) as Message[];

  if (!rows[0]) return null;

  // Entregas fora de ordem não podem trazer uma prévia antiga de volta para a lista.
  unwrap(
    await db
      .from("chat_contacts")
      .update({ last_message: m.body.slice(0, 200), last_direction: m.direction, last_message_at: sentAt })
      .eq("id", m.contactId)
      .or(`last_message.is.null,last_message_at.lte."${sentAt}"`),
  );

  return rows[0];
}

/** Últimas mensagens da conversa, da mais antiga para a mais nova. */
export async function lastMessages(contactId: number, limit: number): Promise<Message[]> {
  const rows = unwrap(
    await getSupabase()
      .from("chat_messages")
      .select(MESSAGE_COLUMNS)
      .eq("contact_id", contactId)
      .order("sent_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(limit),
  ) as Message[];

  return rows.reverse();
}

export async function finishSending(id: number, wamid: string | null): Promise<void> {
  const db = getSupabase();

  // O "entregue" pode chegar antes: só sai de "enviando" para "enviada".
  unwrap(await db.from("chat_messages").update({ status: "sent" }).eq("id", id).eq("status", "sending"));

  if (wamid) unwrap(await db.from("chat_messages").update({ wamid }).eq("id", id));
}

export async function markFailed(id: number): Promise<void> {
  unwrap(await getSupabase().from("chat_messages").update({ status: "failed" }).eq("id", id));
}

const BEFORE: Partial<Record<MessageStatus, MessageStatus[]>> = {
  sent: ["sending"],
  delivered: ["sending", "sent"],
  read: ["sending", "sent", "delivered"],
  failed: ["sending", "sent"],
};

/** Confirmação do WhatsApp. O estado só avança. Devolve false se a mensagem ainda não existe aqui. */
export async function applyStatus(wamid: string, status: MessageStatus): Promise<boolean> {
  const db = getSupabase();
  const found = unwrap(await db.from("chat_messages").select("id").eq("wamid", wamid).limit(1)) as { id: number }[];

  if (found.length === 0) return false;

  unwrap(
    await db
      .from("chat_messages")
      .update({ status })
      .eq("wamid", wamid)
      .eq("direction", "OUT")
      .in("status", BEFORE[status] ?? []),
  );

  return true;
}
