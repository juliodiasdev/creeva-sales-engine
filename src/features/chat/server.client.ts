import { getSupabase } from "../../lib/store";
import type { ClaudeTurn } from "../ai/anthropic.client";
import type { AgentDraft } from "../bot/agents";
import type { BotAnswer } from "../bot/bot.prompt";
import type { ConnectionState, MediaFile } from "../evolution/evolution.api";

/** O app só fala com o WhatsApp e com o Claude por esta função do servidor: as chaves ficam lá. */
async function call<T = object>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await getSupabase().functions.invoke("evolution-send", { body });

  if (error) {
    const context = (error as { context?: Response }).context;
    const detail = typeof context?.json === "function" ? await context.json().catch(() => null) : null;

    if (detail?.error) throw new Error(detail.error);
    if (context?.status === 401) throw new Error("Sua sessão expirou. Saia e entre de novo.");
    if (!context?.status) throw new Error("Sem conexão com o servidor. Confira a internet e tente de novo.");

    throw new Error("O servidor falhou. Tente de novo em instantes.");
  }

  const result = data as { ok?: boolean; error?: string } & T;

  if (!result?.ok) throw new Error(result?.error ?? "O servidor não respondeu como esperado.");

  return result;
}

export interface ServerStatus {
  /** null = não foi possível consultar (veja `error`). */
  state: ConnectionState | null;
  /** O recebimento já usa o segredo gerado pelo servidor. */
  secured: boolean;
  /** A agenda do WhatsApp já foi trazida uma vez. */
  synced: boolean;
  /** Há um número novo esperando a leitura do QR Code. */
  pending?: boolean;
  /** O número de antes da troca ainda está conectado. */
  previous?: boolean;
  /** Conexão em uso: muda quando o número novo entra. */
  channel?: string;
  /** Número conectado, só dígitos. */
  number?: string | null;
  error?: string;
}

export const serverStatus = () => call<ServerStatus>({ action: "status" });
type Qr = { qr: string | null; pairingCode: string | null };

export const connectWhatsApp = (renew: boolean) => call<Qr>({ action: "connect", renew });
/** Conecta outro número. O atual continua até o novo ler o código. */
export const switchNumber = (renew: boolean) => call<Qr>({ action: "switch", renew });
/** Volta para o número de antes da troca. Os dois continuam conectados. */
export const switchBack = () => call({ action: "switch-back" });
export const disconnectPrevious = () => call({ action: "previous-logout" });
export const cancelSwitch = () => call({ action: "switch-cancel" });
export const repairWebhook = () => call({ action: "repair" });
export const disconnectWhatsApp = () => call({ action: "logout" });
export const sendMessage = (contactId: number, text: string) => call({ action: "send", contactId, text });
export const startConversation = async (phone: string) => (await call<{ contactId: number }>({ action: "start", phone })).contactId;
export const fetchMedia = (messageId: number) => call<MediaFile>({ action: "media", messageId });
export const hasClaudeKey = async () => (await call<{ configured: boolean }>({ action: "claude-status" })).configured;
export const saveClaudeKey = (key: string) => call({ action: "claude-key", key });
export const testAgent = async (turns: ClaudeTurn[], agent: AgentDraft) =>
  (await call<{ answer: BotAnswer }>({ action: "bot-test", turns, agent })).answer;
export const syncContacts = () => call<{ contacts: number; chats: number }>({ action: "sync" });
export const fetchHistory = (contactId: number) => call<{ count: number }>({ action: "history", contactId });
