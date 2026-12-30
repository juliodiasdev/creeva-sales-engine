import { getSupabase, unwrap } from "../../lib/store";
import { listWaChats, listWaContacts, listWaMessages } from "../evolution/evolution.api";
import type { EvolutionConfig } from "../evolution/evolution.api";
import { isIgnoredChat, phoneOf, readMessage } from "../evolution/evolution.webhook";
import type { EvoEvent } from "../evolution/evolution.webhook";

import { SYNCED } from "./channel";
import type { Contact } from "./chat.types";
import { contactKey, isHiddenNumber } from "./phone";

/** Traz do WhatsApp a agenda e as conversas. Roda no servidor; repetir não duplica nada. */

const BATCH = 500;
const HISTORY = 200;
/** O que acabou de chegar é do webhook: gravar aqui faria o bot não ver a mensagem. */
const FRESH_MS = 2 * 60_000;

const isSettled = (e: EvoEvent, now: Date) => !!e.eventAt && now.getTime() - new Date(e.eventAt).getTime() > FRESH_MS;

/** A Evolution usa o próprio número como nome quando não sabe o nome. */
const realName = (name: unknown): string | null => {
  const text = typeof name === "string" ? name.trim() : "";

  return /\p{L}/u.test(text) && !text.includes("@") ? text.slice(0, 120) : null;
};

const photo = (url: unknown): string | null => (typeof url === "string" && url.startsWith("https://") ? url : null);

const messageRow = (contactId: number, e: EvoEvent) => ({
  contact_id: contactId,
  wamid: e.wamid,
  direction: e.kind === "IN" ? "IN" : "OUT",
  author: e.kind === "IN" ? "CONTACT" : "PHONE",
  body: e.body!,
  media: e.media,
  raw: e.media ? e.raw : null,
  status: e.status,
  // Conversa antiga não vira "não lida".
  seen: 1,
  sent_at: e.eventAt!,
});

async function upsertAll(table: string, rows: object[], onConflict: string, ignoreDuplicates = false): Promise<void> {
  for (let i = 0; i < rows.length; i += BATCH) {
    unwrap(await getSupabase().from(table).upsert(rows.slice(i, i + BATCH), { onConflict, ignoreDuplicates }));
  }
}

type Known = Pick<Contact, "id" | "phone" | "wa_number" | "name" | "photo_url" | "chat_jid" | "last_message" | "last_message_at">;

async function knownContacts(channel: string): Promise<Map<string, Known>> {
  const known = new Map<string, Known>();

  for (let from = 0; ; from += 1000) {
    const page = unwrap(
      await getSupabase()
        .from("chat_contacts")
        .select("id,phone,wa_number,name,photo_url,chat_jid,last_message,last_message_at")
        .eq("channel", channel)
        .order("id")
        .range(from, from + 999),
    ) as Known[];

    for (const c of page) known.set(c.phone, c);
    if (page.length < 1000) return known;
  }
}

interface Found {
  waNumber: string;
  jid: string;
  name: string | null;
  photo: string | null;
  last: EvoEvent | null;
}

export async function syncWhatsApp(cfg: EvolutionConfig, channel: string, fetchImpl: typeof fetch, now = new Date()): Promise<{ contacts: number; chats: number }> {
  const [waContacts, waChats] = await Promise.all([listWaContacts(cfg, fetchImpl), listWaChats(cfg, fetchImpl)]);
  const found = new Map<string, Found>();

  for (const chat of waChats) {
    const jid = chat?.remoteJid;

    if (isIgnoredChat(jid)) continue;

    const waNumber = phoneOf(chat.lastMessage?.key ? chat.lastMessage : { key: { remoteJid: jid } });
    const read = chat.lastMessage ? readMessage(chat.lastMessage) : null;

    if (!waNumber || !read) continue;

    const key = contactKey(waNumber);
    const before = found.get(key);
    const last = isSettled(read, now) ? read : null;

    // A mesma pessoa pode ter duas conversas (com número e com identificador): fica a mais nova.
    if (before?.last && (!last || before.last.eventAt! >= last.eventAt!)) continue;

    found.set(key, { waNumber, jid, name: realName(chat.pushName) ?? realName(read.name), photo: photo(chat.profilePicUrl), last });
  }

  const chats = found.size;

  for (const c of waContacts) {
    const waNumber = isIgnoredChat(c?.remoteJid) ? null : phoneOf({ key: { remoteJid: c.remoteJid } });

    if (!waNumber) continue;

    const key = contactKey(waNumber);
    const name = realName(c.pushName);
    const seen = found.get(key);

    if (seen) {
      seen.name = name ?? seen.name;
      seen.photo = photo(c.profilePicUrl) ?? seen.photo;
    } else if (name && !isHiddenNumber(waNumber)) {
      // Sem nome e sem conversa é participante de grupo, não contato seu.
      found.set(key, { waNumber, jid: c.remoteJid, name, photo: photo(c.profilePicUrl), last: null });
    }
  }

  const known = await knownContacts(channel);
  const plain: object[] = [];
  const withPreview: object[] = [];

  for (const [phone, f] of found) {
    const old = known.get(phone);
    const row = {
      channel,
      phone,
      wa_number: old?.wa_number ?? f.waNumber,
      name: f.name ?? old?.name ?? null,
      photo_url: f.photo ?? old?.photo_url ?? null,
      chat_jid: f.jid,
    };

    if (f.last && (!old?.last_message || new Date(old.last_message_at) < new Date(f.last.eventAt!))) {
      withPreview.push({
        ...row,
        last_message: f.last.body!.slice(0, 200),
        last_direction: f.last.kind === "IN" ? "IN" : "OUT",
        last_message_at: f.last.eventAt,
      });
    } else {
      plain.push(row);
    }
  }

  await upsertAll("chat_contacts", plain, "channel,phone");
  await upsertAll("chat_contacts", withPreview, "channel,phone");

  const ids = await knownContacts(channel);
  const messages = [...found].flatMap(([phone, f]) => (f.last && ids.has(phone) ? [messageRow(ids.get(phone)!.id, f.last)] : []));

  await upsertAll("chat_messages", messages, "contact_id,wamid", true);
  unwrap(
    await getSupabase().from("settings").upsert({ key: SYNCED, value: now.toISOString(), updated_at: now.toISOString() }, { onConflict: "key" }),
  );

  return { contacts: found.size, chats };
}

export async function wasSynced(): Promise<boolean> {
  return unwrap(await getSupabase().from("settings").select("value").eq("key", SYNCED).maybeSingle()) !== null;
}

/** Mensagens antigas de uma pessoa, trazidas quando você abre a conversa. */
export async function loadHistory(contact: Contact, cfg: EvolutionConfig, fetchImpl: typeof fetch, now = new Date()): Promise<number> {
  const own = isHiddenNumber(contact.wa_number) ? contact.wa_number : `${contact.wa_number}@s.whatsapp.net`;
  const jids = [...new Set([contact.chat_jid ?? own, own])];
  const lists = await Promise.all(jids.map((jid) => listWaMessages(cfg, jid, HISTORY, fetchImpl)));
  const events = new Map<string, EvoEvent>();

  for (const raw of lists.flat()) {
    const e = readMessage(raw);

    if (e && isSettled(e, now)) events.set(e.wamid, e);
  }

  await upsertAll("chat_messages", [...events.values()].map((e) => messageRow(contact.id, e)), "contact_id,wamid", true);

  return events.size;
}
