import { getSupabase, unwrap } from "../../lib/store";

/**
 * Cada leitura de QR Code usa uma conexão nova na Evolution (instância), que nunca é reaproveitada:
 * a Evolution guarda a agenda por instância, e outro número na mesma instância misturaria as pessoas.
 * No banco, os contatos ficam ligados ao NÚMERO (canal): reconectar o mesmo número traz tudo de volta.
 */
const CHANNEL = "wa_channel";
const INSTANCE = "wa_instance";
const NEXT = "wa_channel_next";
const PREVIOUS = "wa_channel_previous";
/** Número dono de cada instância. As de antes da versão 1.3 não têm: o canal é o nome delas. */
const OWNER = "wa_owner:";
export const SYNCED = "contacts_synced_at";
export const DEFAULT_CHANNEL = "creava";

export interface Channels {
  /** Canal em uso: a qual lista de contatos o app e o bot se referem. */
  channel: string;
  /** Instância em uso na Evolution. */
  current: string;
  /** Instância nova esperando a leitura do QR Code. */
  next: string | null;
  /** Instância de antes da troca, que continua conectada até você decidir. */
  previous: string | null;
}

export async function loadChannels(fallback = DEFAULT_CHANNEL): Promise<Channels> {
  const rows = unwrap(
    await getSupabase().from("settings").select("key,value").in("key", [CHANNEL, INSTANCE, NEXT, PREVIOUS]),
  ) as { key: string; value: string }[];
  const get = (key: string) => rows.find((r) => r.key === key)?.value || null;
  const channel = get(CHANNEL) ?? (fallback || DEFAULT_CHANNEL);

  // Na 1.2 o canal era o próprio nome da instância.
  return { channel, current: get(INSTANCE) ?? channel, next: get(NEXT), previous: get(PREVIOUS) };
}

const save = async (key: string, value: string) =>
  unwrap(
    await getSupabase().from("settings").upsert({ key, value, updated_at: new Date().toISOString() }, { onConflict: "key" }),
  );

const clear = async (key: string) => unwrap(await getSupabase().from("settings").delete().eq("key", key));

export const setNextChannel = (instance: string) => save(NEXT, instance);
export const clearNextChannel = () => clear(NEXT);
export const clearPreviousChannel = () => clear(PREVIOUS);
export const setOwner = (instance: string, number: string) => save(OWNER + instance, number);

/** Canal de uma instância já conhecida. */
export async function channelOf(instance: string): Promise<string | null> {
  const row = unwrap(
    await getSupabase().from("settings").select("value").eq("key", OWNER + instance).maybeSingle(),
  ) as { value: string } | null;

  return row?.value || null;
}

/** Põe a instância em uso. A de antes só fica como anterior quando é outro número, ainda conectado. */
export async function activateChannel(instance: string, previous: string | null): Promise<void> {
  // A agenda deste número precisa ser trazida (de novo): a lista estava parada.
  await clear(SYNCED);
  await (previous ? save(PREVIOUS, previous) : clear(PREVIOUS));
  await save(INSTANCE, instance);
  await save(CHANNEL, (await channelOf(instance)) ?? instance);
  await clear(NEXT);
}

/** Nome nunca repetido. */
export const newChannelName = (current: string, now = Date.now()): string =>
  `${current.split("-")[0]}-${Math.floor(now / 1000).toString(36)}`;
