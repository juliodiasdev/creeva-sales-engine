import { useEffect, useState } from "react";
import { CircleCheck, CircleX, LoaderCircle } from "lucide-react";

import { ConfirmButton, ErrorText } from "../components/ui";
import { connectWhatsApp, disconnectWhatsApp, repairWebhook } from "../features/chat/server.client";
import { dayLabel, clock } from "../features/chat/display";
import { errorMessage } from "../lib/format";
import type { ChatState } from "../useChat";

/** O WhatsApp troca o QR Code a cada poucos segundos. */
const QR_SECONDS = 25;

export function ConnectionPage({ chat }: { chat: ChatState }) {
  const [qr, setQr] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const { server, refreshServer } = chat;
  const open = server?.state === "open";
  const lastIn = chat.contacts?.find((c) => c.last_direction === "IN");

  // Enquanto você conecta: renova o QR Code e percebe sozinho quando deu certo.
  useEffect(() => {
    if (!connecting) return;

    if (open) {
      setConnecting(false);
      setQr(null);
      setNotice("Pronto, WhatsApp conectado.");
      return;
    }

    let stopped = false;

    const renew = () =>
      connectWhatsApp().then(
        (r) => !stopped && setQr(r.qr),
        (err) => {
          if (stopped) return;

          setConnecting(false);
          setQr(null);
          setError(errorMessage(err, "Não foi possível gerar o QR Code."));
        },
      );

    void renew();

    const qrTimer = setInterval(() => void renew(), QR_SECONDS * 1000);
    const stateTimer = setInterval(() => void refreshServer(), 3000);

    return () => {
      stopped = true;
      clearInterval(qrTimer);
      clearInterval(stateTimer);
    };
  }, [connecting, open, refreshServer]);

  async function act(name: string, work: () => Promise<unknown>, done: string) {
    setBusy(name);
    setError("");
    setNotice("");

    try {
      await work();
      await refreshServer();
      setNotice(done);
    } catch (err) {
      setError(errorMessage(err, "Não foi possível concluir."));
    } finally {
      setBusy("");
    }
  }

  return (
    <div className="page narrow">
      <header className="page-head"><h1>Conexão</h1></header>

      <section className="status-line" data-state={server === undefined ? "checking" : open ? "ok" : "bad"}>
        {server === undefined ? <LoaderCircle size={26} strokeWidth={1.75} className="spin" aria-hidden="true" /> : open ? <CircleCheck size={26} strokeWidth={1.75} aria-hidden="true" /> : <CircleX size={26} strokeWidth={1.75} aria-hidden="true" />}
        <div>
          <h2>{server === undefined ? "Conferindo…" : open ? "WhatsApp conectado" : server.state === null ? "Sem resposta do servidor" : "WhatsApp desconectado"}</h2>
          <p>
            {open
              ? lastIn ? `Última mensagem recebida: ${dayLabel(lastIn.last_message_at).toLowerCase()}, ${clock(lastIn.last_message_at)}.` : "Mande uma mensagem de outro celular para testar."
              : server?.error ?? "Conecte lendo um QR Code com o celular do número."}
          </p>
        </div>
        {server !== undefined && !open && !connecting && (
          <button type="button" className="button primary" onClick={() => { setError(""); setNotice(""); setConnecting(true); }}>
            Conectar
          </button>
        )}
      </section>

      {connecting && (
        <section className="qr">
          <div className="qr-frame">{qr ? <img src={qr} alt="QR Code para conectar o WhatsApp" /> : <LoaderCircle size={28} className="spin" aria-label="Gerando QR Code" />}</div>
          <ol>
            <li>Abra o WhatsApp no celular do número.</li>
            <li>Vá em <strong>Configurações</strong>, depois <strong>Aparelhos conectados</strong>.</li>
            <li>Toque em <strong>Conectar um aparelho</strong> e aponte para o código.</li>
          </ol>
          <button type="button" className="button" onClick={() => { setConnecting(false); setQr(null); }}>Cancelar</button>
        </section>
      )}

      {notice && <p className="ok-text" role="status">{notice}</p>}
      <ErrorText>{error}</ErrorText>

      {open && (
        <>
          <section className="group">
            <div className="toggle">
              <div>
                <strong>As mensagens pararam de chegar?</strong>
                <p>Refaz a ligação entre o WhatsApp e o Creava. Nada é apagado.</p>
              </div>
              <button type="button" className="button" disabled={busy !== ""} onClick={() => void act("repair", repairWebhook, "Ligação refeita. Mande uma mensagem de outro celular para conferir.")}>
                {busy === "repair" ? "Refazendo…" : "Refazer ligação"}
              </button>
            </div>
            <div className="toggle">
              <div>
                <strong>Trocar de número</strong>
                <p>Desconecte este e leia o QR Code com o outro celular.</p>
              </div>
              <ConfirmButton question="Desconectar? O bot para até você conectar de novo." confirmLabel="Desconectar" disabled={busy !== ""} onConfirm={() => void act("logout", disconnectWhatsApp, "Número desconectado.")}>
                Desconectar
              </ConfirmButton>
            </div>
          </section>
          <p className="hint">
            O Creava usa a conexão do WhatsApp Web, que não é a API oficial da Meta. Enviar mensagem em massa para quem não pediu pode bloquear o número.
          </p>
        </>
      )}
    </div>
  );
}
