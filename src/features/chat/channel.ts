import { getSupabase, unwrap } from "../../lib/store";

/**
 * Cada número de WhatsApp usa uma conexão própria na Evolution ("canal"). Os contatos ficam
 * ligados ao canal por onde chegaram: trocar de número não mistura as pessoas de um com as do outro.
 */
const CURRENT = "wa_channel";
const NEXT = "wa_channel_next";
const PREVIOUS = "wa_channel_previous";
export const SYNCED = "contacts_synced_at";
export const DEFAULT_CHANNEL = "creava";

export interface Channels {
  current: string;
  /** Número novo esperando a leitura do QR Code. */
  next: string | null;
  /** Número de antes da troca, que continua conectado até você decidir. */
  previous: string | null;
}

export async function loadChannels(fallback = DEFAULT_CHANNEL): Promise<Channels> {
  const rows = unwrap(
    await getSupabase().from("settings").select("key,value").in("key", [CURRENT, NEXT, PREVIOUS]),
  ) as { key: string; value: string }[];
  const get = (key: string) => rows.find((r) => r.key === key)?.value;

  return { current: get(CURRENT) || fallback || DEFAULT_CHANNEL, next: get(NEXT) || null, previous: get(PREVIOUS) || null };
}

const save = async (key: string, value: string) =>
  unwrap(
    await getSupabase().from("settings").upsert({ key, value, updated_at: new Date().toISOString() }, { onConflict: "key" }),
  );

const clear = async (key: string) => unwrap(await getSupabase().from("settings").delete().eq("key", key));

export const setNextChannel = (name: string) => save(NEXT, name);
export const clearNextChannel = () => clear(NEXT);

/** Troca o número em uso. O de antes fica como anterior, ainda conectado, para dar para voltar. */
export async function activateChannel(name: string, previous: string): Promise<void> {
  // A agenda deste número precisa ser trazida (de novo): a lista estava parada.
  await clear(SYNCED);
  await save(PREVIOUS, previous);
  await save(CURRENT, name);
  await clear(NEXT);
}

export const clearPreviousChannel = () => clear(PREVIOUS);

/** Nome nunca repetido: uma conexão antiga com o mesmo nome misturaria os contatos. */
export const newChannelName = (current: string, now = Date.now()): string =>
  `${current.split("-")[0]}-${Math.floor(now / 1000).toString(36)}`;
