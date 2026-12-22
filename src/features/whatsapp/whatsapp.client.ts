import { getSupabase } from "../../lib/store";

import { checkEvolution, evolutionSendText } from "../evolution/evolution.client";

import { functionError } from "./functionError";
import { getWhatsAppProvider } from "./provider";
import type { WhatsAppProvider } from "./provider";

export interface WhatsAppStatus {
  ok: boolean;
  configured: { token: boolean; phoneNumberId: boolean };
}

/**
 * Estado da conexão, com o motivo certo quando algo está errado:
 *  ready · missing_secrets · not_installed · unauthorized · network · error
 */
export type WhatsAppCheck =
  | { kind: "ready" }
  | { kind: "missing_secrets"; missing: string[] }
  | { kind: "not_installed" | "unauthorized" | "network" | "error"; message: string };

/** Diagnostica a conexão com o servidor de envio (do provedor escolhido, ou do informado). */
export async function checkWhatsApp(provider?: WhatsAppProvider): Promise<WhatsAppCheck> {
  if ((provider ?? (await getWhatsAppProvider())) === "EVOLUTION") return checkEvolutionAsWhatsApp();

  try {
    const { data, error } = await getSupabase().functions.invoke("whatsapp-send", {
      body: { action: "ping" },
    });

    if (error) {
      const status = (error as { context?: { status?: number } }).context?.status;
      const message = await functionError(error, "Erro ao verificar a conexão.");

      return {
        kind:
          status === 404
            ? "not_installed"
            : status === 401 || status === 403
              ? "unauthorized"
              : status === undefined
                ? "network"
                : "error",
        message,
      };
    }

    const status = data as WhatsAppStatus;
    const missing = [
      !status?.configured?.token && "WHATSAPP_TOKEN",
      !status?.configured?.phoneNumberId && "WHATSAPP_PHONE_NUMBER_ID",
    ].filter(Boolean) as string[];

    return status?.ok && missing.length === 0
      ? { kind: "ready" }
      : { kind: "missing_secrets", missing };
  } catch (err) {
    return { kind: "network", message: err instanceof Error ? err.message : "Falha de rede." };
  }
}

/** A Evolution API vista como "WhatsApp pronto?": segredos da função e número conectado. */
async function checkEvolutionAsWhatsApp(): Promise<WhatsAppCheck> {
  const check = await checkEvolution();

  if (check.kind !== "ok") return check;

  const { configured, state, error } = check.status;
  const missing = [
    !configured.url && "EVOLUTION_API_URL",
    !configured.key && "EVOLUTION_API_KEY",
    !configured.instance && "EVOLUTION_INSTANCE",
  ].filter(Boolean) as string[];

  if (missing.length > 0) return { kind: "missing_secrets", missing };
  if (error) return { kind: "error", message: error };

  return state === "open"
    ? { kind: "ready" }
    : { kind: "error", message: "WhatsApp desconectado na Evolution API: gere o QR Code em Configurações e leia pelo celular." };
}

export const isWhatsAppReady = (c: WhatsAppCheck | null): boolean => c?.kind === "ready";

/** Compatível com quem só precisa saber se está pronto. */
export async function getWhatsAppStatus(): Promise<WhatsAppCheck> {
  return checkWhatsApp();
}

/** Envia um texto pelo provedor escolhido. A checagem de supressão fica no chamador. */
export async function sendWhatsAppText(
  to: string,
  text: string,
): Promise<{ wamid: string }> {
  if ((await getWhatsAppProvider()) === "EVOLUTION") {
    return { wamid: (await evolutionSendText(to, text)).id ?? "" };
  }

  const { data, error } = await getSupabase().functions.invoke("whatsapp-send", {
    body: { action: "send", to, text },
  });

  if (error) {
    throw new Error(await functionError(error, "Não foi possível enviar pelo WhatsApp."));
  }

  const result = data as { ok?: boolean; wamid?: string; error?: string };

  if (!result?.ok || !result.wamid) {
    throw new Error(result?.error ?? "Não foi possível enviar pelo WhatsApp.");
  }

  return { wamid: result.wamid };
}
