import { getSupabase, unwrap } from "../../lib/store";

import { loadChannels } from "./channel";
import { lastMessages } from "./chat.repository";
import { MESSAGE_COLUMNS } from "./chat.types";
import type { Contact, Message } from "./chat.types";

/** Leituras das telas. */

const PAGE = 1000;

/** Pessoas do número em uso; as de números anteriores continuam no banco, fora da lista. */
export async function listContacts(): Promise<Contact[]> {
  const { channel } = await loadChannels();
  const all: Contact[] = [];

  // O Supabase devolve no máximo 1000 linhas por vez.
  for (let from = 0; ; from += PAGE) {
    const page = unwrap(
      await getSupabase()
        .from("chat_contacts")
        .select("*")
        .eq("channel", channel)
        .order("last_message_at", { ascending: false })
        .order("id", { ascending: false })
        .range(from, from + PAGE - 1),
    ) as Contact[];

    all.push(...page);
    if (page.length < PAGE) return all;
  }
}

/** Mensagens recebidas ainda não vistas, por contato. */
export async function unseenCounts(): Promise<Map<number, number>> {
  const rows = unwrap(
    await getSupabase().from("chat_messages").select("contact_id").eq("direction", "IN").eq("seen", 0).limit(PAGE),
  ) as { contact_id: number }[];
  const counts = new Map<number, number>();

  for (const r of rows) counts.set(r.contact_id, (counts.get(r.contact_id) ?? 0) + 1);

  return counts;
}

export async function markSeen(contactId: number, upToId: number): Promise<void> {
  unwrap(
    await getSupabase()
      .from("chat_messages")
      .update({ seen: 1 })
      .eq("contact_id", contactId)
      .eq("seen", 0)
      .lte("id", upToId),
  );
}

export const listMessages = (contactId: number, limit: number) => lastMessages(contactId, limit);

/** Mensagens que contêm o texto, para a busca encontrar conversas pelo conteúdo. */
export async function searchMessages(text: string): Promise<Pick<Message, "contact_id" | "body">[]> {
  const pattern = `%${text.replace(/[\\%_]/g, "\\$&")}%`;

  return unwrap(
    await getSupabase()
      .from("chat_messages")
      .select(MESSAGE_COLUMNS)
      .ilike("body", pattern)
      .order("id", { ascending: false })
      .limit(100),
  ) as Message[];
}

export async function deleteContact(id: number): Promise<void> {
  unwrap(await getSupabase().from("chat_contacts").delete().eq("id", id));
}

/** Avisa quando algo muda no banco. Se a ligação ao vivo cair, a consulta periódica cobre. */
export function onChatChange(callback: () => void): () => void {
  const db = getSupabase();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const soon = () => {
    clearTimeout(timer);
    timer = setTimeout(callback, 150);
  };
  const channel = db
    .channel("chat")
    .on("postgres_changes", { event: "*", schema: "public", table: "chat_messages" }, soon)
    .on("postgres_changes", { event: "*", schema: "public", table: "chat_contacts" }, soon)
    .subscribe();
  const poll = setInterval(callback, 10_000);

  return () => {
    clearTimeout(timer);
    clearInterval(poll);
    void db.removeChannel(channel);
  };
}
