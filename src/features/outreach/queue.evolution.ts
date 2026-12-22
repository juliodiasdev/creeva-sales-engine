import { getSupabase, unwrap } from "../../lib/store";
import { isCompanySuppressed } from "../compliance/suppression.service";
import { evolutionCheckNumbers, evolutionSendText } from "../evolution/evolution.client";
import { typingDelayMs } from "../evolution/evolution.api";
import { getNumberSetting } from "../settings/settings.service";
import { syncWhatsAppInbox } from "../whatsapp/inbox.service";
import { phoneVariants } from "../whatsapp/phone";
import { getWhatsAppProvider } from "../whatsapp/provider";
import { getTaskRepository } from "../tasks/task.repository";

import { confirmQueueSent, countSentToday, finalizeFirstMessage, isBusinessHours } from "./queue.service";
import type { QueueItem } from "./queue.service";

/**
 * Primeiro contato pela Evolution API, a partir da fila de envio. Continua sendo envio
 * ASSISTIDO: você vê e edita cada mensagem e aperta o botão; o app só faz o clique no WhatsApp.
 * O envio em lote espera entre uma mensagem e outra e para sozinho nos limites de segurança.
 */

export interface BatchDeps {
  sleep: (ms: number) => Promise<void>;
  random: () => number;
  now: () => Date;
}

const realDeps: BatchDeps = {
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  random: Math.random,
  now: () => new Date(),
};

/** Número com DDI a partir do WhatsApp da fila; null para link "msg/…" (WhatsApp Business). */
export function evolutionNumber(value: string): string | null {
  const digits = value.replace(/\D/g, "");

  if (value.startsWith("msg/") || digits.length < 10 || digits.length > 13) return null;

  return digits.startsWith("55") && digits.length >= 12 ? digits : `55${digits}`;
}

export type SendOutcome =
  | { state: "SENT" }
  | { state: "SKIPPED"; reason: string };

/** Antes de enviar: nada de lista de supressão, fora do horário ou acima do limite do dia. */
async function assertCanSend(item: QueueItem, now: Date): Promise<void> {
  if ((await getWhatsAppProvider()) !== "EVOLUTION") {
    throw new Error("A Evolution API não é o WhatsApp escolhido em Configurações.");
  }

  // Aplica antes qualquer pedido de parar que chegou e ainda não foi importado.
  await syncWhatsAppInbox().catch(() => undefined);

  if (await isCompanySuppressed(item.companyId)) {
    throw new Error("Esta empresa pediu para não ser contatada.");
  }

  if (!isBusinessHours(now)) {
    throw new Error("Fora do horário comercial (segunda a sábado, das 8h às 19h): envie dentro dele.");
  }

  const [sent, limit] = await Promise.all([countSentToday(), getNumberSetting("daily_send_limit", 20)]);

  if (sent >= limit) {
    throw new Error(`Limite diário de ${limit} mensagens atingido. Aumente em Configurações só se for seguro para o seu número.`);
  }
}

const REPEAT_WINDOW_MS = 24 * 3_600_000;

/** Já saiu mensagem para este número nas últimas 24 h (outro cadastro, outra janela, registro que falhou)? */
async function alreadyMessaged(number: string, now: Date): Promise<boolean> {
  const variants = phoneVariants(number);
  const rows = unwrap(
    await getSupabase()
      .from("whatsapp_events")
      .select("id")
      .eq("direction", "OUT")
      .in("phone", [...new Set([number, ...variants, ...variants.map((v) => `55${v}`)])])
      .gte("created_at", new Date(now.getTime() - REPEAT_WINDOW_MS).toISOString())
      .limit(1),
  ) as { id: number }[];

  return rows.length > 0;
}

/** Envia UMA mensagem da fila pela Evolution API e registra no histórico e no funil. */
export async function sendQueueItemViaEvolution(
  item: QueueItem,
  message: string,
  deps: Pick<BatchDeps, "now"> = realDeps,
): Promise<SendOutcome> {
  await assertCanSend(item, deps.now());

  const number = evolutionNumber(item.whatsapp.value);

  if (!number) {
    return { state: "SKIPPED", reason: "Este contato é um link do WhatsApp Business: abra no WhatsApp e envie por lá." };
  }

  // A tela pode estar desatualizada: a tarefa já foi feita em outra janela?
  const task = await getTaskRepository(item.taskId);

  if (!task || task.completed_at) {
    return { state: "SKIPPED", reason: "Este contato já saiu da fila." };
  }

  if (await alreadyMessaged(number, deps.now())) {
    return { state: "SKIPPED", reason: "Já saiu uma mensagem para este número nas últimas 24 horas: confira no WhatsApp." };
  }

  // Só envia para número que TEM WhatsApp; usa o formato que o WhatsApp devolve (com ou sem o 9).
  const [check] = await evolutionCheckNumbers([number]);

  if (!check?.exists) {
    return { state: "SKIPPED", reason: "Este número não tem WhatsApp." };
  }

  const text = finalizeFirstMessage(message);

  await evolutionSendText(check.number || number, text, typingDelayMs(text));

  // A mensagem JÁ foi para o contato: se o registro falhar, avisa para ninguém enviar de novo.
  try {
    await confirmQueueSent(item.taskId, text);
  } catch (err) {
    throw new Error(
      `A mensagem FOI enviada, mas o registro falhou (${err instanceof Error ? err.message : "erro"}). Confira em Conversas e não envie de novo.`,
    );
  }

  return { state: "SENT" };
}

export interface BatchProgress {
  index: number;
  total: number;
  companyName: string;
  state: "SENDING" | "SENT" | "SKIPPED" | "FAILED" | "WAITING";
  detail?: string;
  waitSeconds?: number;
}

export interface BatchResult {
  sent: number;
  skipped: number;
  failed: number;
  stoppedBecause: string | null;
}

const MAX_CONSECUTIVE_FAILURES = 3;

let batchRunning = false;

/**
 * Envia a lista aprovada, uma por vez, com intervalo aleatório (±40% do informado) entre elas.
 * Para sozinho: botão Parar, 3 falhas seguidas, limite do dia, fim do horário comercial.
 */
export async function runEvolutionBatch(
  entries: { item: QueueItem; text: string }[],
  options: {
    delaySeconds: number;
    onProgress: (p: BatchProgress) => void;
    shouldStop: () => boolean;
  },
  deps: BatchDeps = realDeps,
): Promise<BatchResult> {
  // Dois lotes ao mesmo tempo dobrariam o ritmo e poderiam repetir mensagens.
  if (batchRunning) throw new Error("Já existe um envio em lote em andamento.");

  batchRunning = true;

  try {
    return await sendBatch(entries, options, deps);
  } finally {
    batchRunning = false;
  }
}

async function sendBatch(
  entries: { item: QueueItem; text: string }[],
  options: { delaySeconds: number; onProgress: (p: BatchProgress) => void; shouldStop: () => boolean },
  deps: BatchDeps,
): Promise<BatchResult> {
  const result: BatchResult = { sent: 0, skipped: 0, failed: 0, stoppedBecause: null };
  let consecutiveFailures = 0;

  for (const [index, { item, text }] of entries.entries()) {
    if (options.shouldStop()) {
      result.stoppedBecause = "Você parou o envio.";
      break;
    }

    const base = { index: index + 1, total: entries.length, companyName: item.companyName };

    options.onProgress({ ...base, state: "SENDING" });

    try {
      const outcome = await sendQueueItemViaEvolution(item, text, deps);

      if (outcome.state === "SENT") {
        result.sent++;
        consecutiveFailures = 0;
        options.onProgress({ ...base, state: "SENT" });
      } else {
        result.skipped++;
        options.onProgress({ ...base, state: "SKIPPED", detail: outcome.reason });
      }
    } catch (err) {
      const detail = err instanceof Error ? err.message : "Erro ao enviar.";

      // Estes não passam com o tempo: o lote inteiro para.
      if (/Limite diário|Fora do horário|lista de não contatar|pediu para não ser contatada|escolhido em Configurações|FOI enviada|PODE ter sido enviada/i.test(detail)) {
        if (!/pediu para não ser contatada/i.test(detail)) {
          result.stoppedBecause = detail;
          options.onProgress({ ...base, state: "FAILED", detail });
          break;
        }

        result.skipped++;
        options.onProgress({ ...base, state: "SKIPPED", detail });
        continue;
      }

      result.failed++;
      consecutiveFailures++;
      options.onProgress({ ...base, state: "FAILED", detail });

      if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
        result.stoppedBecause = `${MAX_CONSECUTIVE_FAILURES} falhas seguidas: confira a conexão da Evolution API.`;
        break;
      }
    }

    // Intervalo humano entre mensagens (não depois da última).
    if (index < entries.length - 1) {
      const seconds = Math.max(1, Math.round(options.delaySeconds * (0.6 + deps.random() * 0.8)));

      for (let left = seconds; left > 0; left--) {
        if (options.shouldStop()) break;

        options.onProgress({ ...base, state: "WAITING", waitSeconds: left });
        await deps.sleep(1000);
      }
    }
  }

  if (!result.stoppedBecause && options.shouldStop()) result.stoppedBecause = "Você parou o envio.";

  return result;
}
