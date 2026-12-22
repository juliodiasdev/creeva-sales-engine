import { useCallback, useEffect, useRef, useState } from "react";

import { channelOpenUrl } from "../features/contacts/channels.engine";
import {
  buildSendQueue,
  confirmQueueSent,
  hasOptOutLine,
  rewriteQueueMessage,
} from "../features/outreach/queue.service";
import type { QueueSummary } from "../features/outreach/queue.service";
import { runEvolutionBatch, sendQueueItemViaEvolution } from "../features/outreach/queue.evolution";
import type { BatchProgress, BatchResult } from "../features/outreach/queue.evolution";
import { getNumberSetting } from "../features/settings/settings.service";
import { getWhatsAppProvider } from "../features/whatsapp/provider";
import { checkWhatsApp, isWhatsAppReady } from "../features/whatsapp/whatsapp.client";
import { skipTask } from "../features/workflow/workflow.service";

import { ConfirmButton } from "../components/ConfirmButton";

import { ErrorMessage } from "../components/ErrorMessage";
import { errorMessage, formatPhone } from "../lib/format";
import { openExternal } from "../lib/opener";

export function QueuePage({
  onOpenCompany,
}: {
  onOpenCompany: (id: number) => void;
}) {
  const [queue, setQueue] = useState<QueueSummary | null>(null);
  const [texts, setTexts] = useState<Record<number, string>>({});
  const [opened, setOpened] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // Evolution API: envio direto da fila (você aprova; o app envia com intervalo)
  const [evolution, setEvolution] = useState(false);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<BatchProgress | null>(null);
  const [batchResult, setBatchResult] = useState<BatchResult | null>(null);
  const stopRef = useRef(false);

  const load = useCallback(async () => {
    try {
      setError("");
      setQueue(await buildSendQueue());
    } catch (err) {
      setError(errorMessage(err, "Erro ao montar a fila."));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Só habilita o envio pela Evolution quando ela é o WhatsApp escolhido E está conectada.
  useEffect(() => {
    let cancelled = false;

    void (async () => {
      try {
        const ready = (await getWhatsAppProvider()) === "EVOLUTION" && isWhatsAppReady(await checkWhatsApp());

        if (!cancelled) setEvolution(ready);
      } catch {
        if (!cancelled) setEvolution(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  // Ao sair da tela o lote para: sem ela não há botão Parar nem andamento à vista.
  useEffect(
    () => () => {
      stopRef.current = true;
    },
    [],
  );

  async function sendBatch(items: QueueSummary["items"]) {
    try {
      setRunning(true);
      setError("");
      setNotice("");
      setBatchResult(null);
      stopRef.current = false;

      const delaySeconds = await getNumberSetting("evolution_batch_delay", 60);

      const result = await runEvolutionBatch(
        items.map((item) => ({ item, text: texts[item.taskId] ?? item.message })),
        { delaySeconds, onProgress: setProgress, shouldStop: () => stopRef.current },
      );

      setBatchResult(result);
    } catch (err) {
      setError(errorMessage(err, "O envio em lote falhou."));
    } finally {
      setRunning(false);
      setProgress(null);
      await load();
    }
  }

  async function run(taskId: number, fn: () => Promise<void>) {
    try {
      setBusy(taskId);
      setError("");
      await fn();
    } catch (err) {
      setError(errorMessage(err, "Não foi possível concluir."));
    } finally {
      setBusy(null);
    }
  }

  if (!queue) return <ErrorMessage message={error} />;

  const remaining = Math.max(queue.dailyLimit - queue.sentToday, 0);
  const full = remaining === 0;

  return (
    <>
      <section className="panel">
        <div className="panel-title">
          <div>
            <span className="eyebrow">ENVIO ASSISTIDO</span>
            <h2>Fila de envio de hoje</h2>
          </div>

          <span className="counter">
            Enviadas hoje: {queue.sentToday} de {queue.dailyLimit}
          </span>
        </div>

        <p className="muted">
          A mensagem de cada empresa já vem pronta. {evolution ? (
            <>
              Revise e edite, depois use <strong>Enviar pela Evolution</strong> (uma) ou{" "}
              <strong>Enviar todas</strong> (com intervalo entre elas). O app só envia o que você aprova
              aqui, e o envio entra no histórico e agenda o retorno.
            </>
          ) : (
            <>
              Clique em <strong>Abrir no WhatsApp</strong>, envie por lá e depois confirme em{" "}
              <strong>Já enviei</strong>: só assim o envio entra no histórico e o retorno é agendado.
              O app nunca envia sozinho.
            </>
          )}
        </p>

        {evolution && queue.items.length > 0 && (
          <div className="outreach-actions">
            {!running ? (
              <ConfirmButton
                disabled={full || !queue.businessHours}
                warning={`Enviar ${Math.min(queue.items.length, remaining)} mensagem(ns) agora, uma a uma, com intervalo de cerca de 1 minuto?`}
                confirmLabel="Enviar"
                onConfirm={() => void sendBatch(queue.items.slice(0, remaining))}
              >
                Enviar todas ({Math.min(queue.items.length, remaining)}) pela Evolution
              </ConfirmButton>
            ) : (
              <button type="button" className="danger" onClick={() => { stopRef.current = true; }}>
                Parar envio
              </button>
            )}
          </div>
        )}

        {progress && (
          <p className="notice">
            {progress.index} de {progress.total} — {progress.companyName}:{" "}
            {progress.state === "WAITING"
              ? `próxima em ${progress.waitSeconds} s`
              : progress.state === "SENDING"
                ? "enviando…"
                : progress.state === "SENT"
                  ? "enviada"
                  : progress.state === "SKIPPED"
                    ? `pulada (${progress.detail})`
                    : `falhou (${progress.detail})`}
            . Mantenha esta tela aberta: sair dela para o envio.
          </p>
        )}

        {batchResult && (
          <p className={batchResult.stoppedBecause ? "warn-box" : "notice"}>
            Envio terminado: {batchResult.sent} enviada(s), {batchResult.skipped} pulada(s),{" "}
            {batchResult.failed} com falha.
            {batchResult.stoppedBecause ? ` Parou: ${batchResult.stoppedBecause}` : ""}
          </p>
        )}

        {notice && <p className="notice">{notice}</p>}

        {!queue.businessHours && (
          <p className="warn-box">
            Fora do horário comercial (segunda a sábado, das 8h às 19h). Prefira enviar dentro dele.
          </p>
        )}

        {full && (
          <p className="warn-box">
            Você atingiu o limite diário. Ele protege o seu número; altere em Configurações só se for
            seguro.
          </p>
        )}

        {queue.suppressed > 0 && (
          <p className="muted">
            {queue.suppressed} empresa(s) ficaram de fora por estarem na lista de "não contatar".
          </p>
        )}

        <ErrorMessage message={error} />
      </section>

      {queue.items.length === 0 ? (
        <section className="panel">
          <div className="empty">
            Nenhuma mensagem na fila. Monte o dia em <strong>Hoje</strong> para trazer as empresas
            qualificadas.
          </div>
        </section>
      ) : (
        <section className="panel">
          <div className="tasks-list">
            {queue.items.map((item) => {
              const text = texts[item.taskId] ?? item.message;

              return (
                <article className="task-item queue-item" key={item.taskId}>
                  <div className="task-body">
                    <strong
                      className="clickable"
                      onClick={() => onOpenCompany(item.companyId)}
                    >
                      {item.companyName}
                    </strong>
                    <small className="muted">
                      {item.whatsapp.value.startsWith("msg/")
                        ? "Link do WhatsApp Business"
                        : formatPhone(item.whatsapp.value)}{" "}
                      · {item.source === "AI" ? "mensagem da IA" : "mensagem padrão"}
                      {item.whatsapp.label?.startsWith("provável") ? " · WhatsApp provável" : ""}
                    </small>

                    <textarea
                      rows={5}
                      aria-label={`Mensagem para ${item.companyName}`}
                      value={text}
                      onChange={(e) => setTexts({ ...texts, [item.taskId]: e.target.value })}
                    />

                    {!hasOptOutLine(text) && (
                      <small className="error-text">
                        Falta a opção de sair (“responda SAIR”). Recomendado em todo primeiro contato.
                      </small>
                    )}

                    {!item.canPrefill && (
                      <small className="muted">
                        Este link não aceita texto pronto: copie a mensagem acima e cole no WhatsApp.
                      </small>
                    )}
                  </div>

                  <div className="task-actions">
                    {evolution && (
                      <button
                        type="button"
                        disabled={busy === item.taskId || full || running}
                        onClick={() =>
                          void run(item.taskId, async () => {
                            const out = await sendQueueItemViaEvolution(item, text);

                            if (out.state === "SKIPPED") setNotice(`${item.companyName}: ${out.reason}`);
                            else setNotice(`${item.companyName}: mensagem enviada.`);

                            await load();
                          })
                        }
                      >
                        Enviar pela Evolution
                      </button>
                    )}

                    <button
                      type="button"
                      className="secondary"
                      onClick={() => {
                        setOpened(new Set(opened).add(item.taskId));
                        void openExternal(channelOpenUrl(item.whatsapp, text)).catch((e) =>
                          setError(errorMessage(e, "Erro ao abrir o WhatsApp.")),
                        );
                      }}
                    >
                      Abrir no WhatsApp
                    </button>

                    <button
                      type="button"
                      disabled={busy === item.taskId || full || !opened.has(item.taskId)}
                      title={opened.has(item.taskId) ? undefined : "Abra o WhatsApp primeiro"}
                      onClick={() =>
                        void run(item.taskId, async () => {
                          await confirmQueueSent(item.taskId, text);
                          await load();
                        })
                      }
                    >
                      Já enviei
                    </button>

                    <button
                      type="button"
                      className="secondary"
                      disabled={busy === item.taskId}
                      onClick={() =>
                        void run(item.taskId, async () => {
                          const rewritten = await rewriteQueueMessage(item.taskId);
                          setTexts({ ...texts, [item.taskId]: rewritten });
                        })
                      }
                    >
                      Reescrever com IA
                    </button>

                    <button
                      type="button"
                      className="secondary"
                      disabled={busy === item.taskId}
                      onClick={() =>
                        void run(item.taskId, async () => {
                          await skipTask(item.taskId);
                          await load();
                        })
                      }
                    >
                      Pular
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      )}

      {queue.withoutWhatsapp.length > 0 && (
        <section className="panel">
          <div className="panel-title">
            <h2>Sem WhatsApp ({queue.withoutWhatsapp.length})</h2>
          </div>

          <p className="muted">
            Estas empresas não têm WhatsApp cadastrado. Ligue pelo "Dossiê e ligação" em Hoje ou
            abra a empresa para ver outros contatos.
          </p>

          <div className="chips">
            {queue.withoutWhatsapp.map((c) => (
              <button
                type="button"
                className="chip"
                key={c.taskId}
                onClick={() => onOpenCompany(c.companyId)}
              >
                {c.companyName}
              </button>
            ))}
          </div>
        </section>
      )}
    </>
  );
}
