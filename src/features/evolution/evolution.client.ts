import { getSupabase } from "../../lib/store";

import { functionError } from "../whatsapp/functionError";

import type { ConnectionState, NumberCheck } from "./evolution.api";

/**
 * O app fala com a Evolution API SEMPRE pela função `evolution-send` do Supabase: a chave
 * da Evolution fica nos segredos da função, nunca no app nem no banco.
 */

export interface EvolutionStatus {
  configured: { url: boolean; key: boolean; instance: boolean; webhookSecret: boolean };
  /** null = não foi possível consultar (veja `error`). */
  state: ConnectionState | null;
  error?: string;
  webhookUrl?: string;
}

export type EvolutionCheck =
  | { kind: "ok"; status: EvolutionStatus }
  | { kind: "not_installed" | "unauthorized" | "network" | "error"; message: string };

async function invoke<T>(body: Record<string, unknown>, fallback: string): Promise<T> {
  const { data, error } = await getSupabase().functions.invoke("evolution-send", { body });

  if (error) throw new Error(await functionError(error, fallback, "evolution-send"));

  const result = data as { ok?: boolean; error?: string } & T;

  if (!result?.ok) throw new Error(result?.error ?? fallback);

  return result;
}

/** Estado da conexão, com o motivo certo quando algo está errado. */
export async function checkEvolution(): Promise<EvolutionCheck> {
  try {
    const { data, error } = await getSupabase().functions.invoke("evolution-send", { body: { action: "ping" } });

    if (error) {
      const status = (error as { context?: { status?: number } }).context?.status;
      const message = await functionError(error, "Erro ao verificar a Evolution API.", "evolution-send");

      return {
        kind: status === 404 ? "not_installed" : status === 401 || status === 403 ? "unauthorized" : status === undefined ? "network" : "error",
        message,
      };
    }

    return { kind: "ok", status: data as EvolutionStatus };
  } catch (err) {
    return { kind: "network", message: err instanceof Error ? err.message : "Falha de rede." };
  }
}

export const isEvolutionReady = (c: EvolutionCheck | null): boolean =>
  c?.kind === "ok" &&
  c.status.configured.url &&
  c.status.configured.key &&
  c.status.configured.instance &&
  c.status.state === "open";

export const evolutionConnect = () =>
  invoke<{ qr: string | null; pairingCode: string | null }>({ action: "connect" }, "Não foi possível gerar o QR Code.");

export const evolutionCreate = () => invoke<object>({ action: "create" }, "Não foi possível criar a instância.");

export const evolutionSetWebhook = () => invoke<{ webhookUrl: string }>({ action: "webhook" }, "Não foi possível configurar o webhook.");

export async function evolutionCheckNumbers(numbers: string[]): Promise<NumberCheck[]> {
  return (await invoke<{ numbers: NumberCheck[] }>({ action: "check", numbers }, "Não foi possível conferir os números.")).numbers;
}

export async function evolutionSendText(to: string, text: string, delayMs?: number): Promise<{ id: string | null }> {
  const r = await invoke<{ id: string | null }>({ action: "send", to, text, delayMs }, "Não foi possível enviar pelo WhatsApp.");

  return { id: r.id ?? null };
}
