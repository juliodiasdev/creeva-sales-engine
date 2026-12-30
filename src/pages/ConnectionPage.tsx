import { useEffect, useRef, useState } from "react";
import { CircleCheck, CircleX, LoaderCircle } from "lucide-react";

import { ConfirmButton, ErrorText } from "../components/ui";
import { cancelSwitch, connectWhatsApp, disconnectPrevious, disconnectWhatsApp, repairWebhook, switchBack, switchNumber } from "../features/chat/server.client";
import { dayLabel, clock } from "../features/chat/display";
import { formatPhone } from "../features/chat/phone";
import { errorMessage } from "../lib/format";
import type { ChatState } from "../useChat";

/** O WhatsApp troca o QR Code a cada poucos segundos. */
const QR_SECONDS = 25;

export function ConnectionPage({ chat }: { chat: ChatState }) {
  const [qr, setQr] = useState<string | null>(null);
  // "new" = outro número, com o atual ainda conectado.
  const [connecting, setConnecting] = useState<"same" | "new" | null>(null);
  const from = useRef<string | undefined>(undefined);
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const { server, refreshServer } = chat;
  const open = server?.state === "open";
  const done = open && (connecting === "same" || server.channel !== from.current);
  const lastIn = chat.contacts?.find((c) => c.last_direction === "IN");

  // Enquanto você conecta: renova o QR Code e percebe sozinho quando deu certo.
  useEffect(() => {
    if (!connecting) return;

    if (done) {
      // A conexão de antes voltou sozinha: o código que estava na tela não serve mais.
      if (server.pending) void cancelSwitch().catch(() => undefined);

      setConnecting(null);
      setQr(null);
      setNotice(connecting === "new" ? "Pronto, o Creava está no número novo. Os contatos dele estão chegando." : "Pronto, WhatsApp conectado.");
      return;
    }

    let stopped = false;
    let asked = false;
    let empty = 0;

    const renew = () =>
      (connecting === "new" ? switchNumber : connectWhatsApp)(asked).then(
        (r) => {
          if (stopped) return;

          asked = true;

          if (r.qr) {
            empty = 0;
            setQr(r.qr);
          } else if (++empty >= 3) {
            // Vazio logo depois da leitura é normal: o WhatsApp está terminando de conectar.
            setConnecting(null);
            setQr(null);
            setError("O QR Code venceu. Peça outro e leia assim que ele aparecer.");
          }
        },
        (err) => {
          if (stopped) return;

          setConnecting(null);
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
  }, [connecting, done, refreshServer]);

  function start(mode: "same" | "new") {
    from.current = server?.channel;
    setError("");
    setNotice("");
    setQr(null);
    setConnecting(mode);
  }

  function cancel() {
    void cancelSwitch().then(refreshServer, () => undefined);

    setConnecting(null);
    setQr(null);
  }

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
          <h2>{server === undefined ? "Conferindo…" : open ? (server.number ? `Conectado: ${formatPhone(server.number)}` : "WhatsApp conectado") : server.state === null ? "Sem resposta do servidor" : "WhatsApp desconectado"}</h2>
          <p>
            {open
              ? lastIn ? `Última mensagem recebida: ${dayLabel(lastIn.last_message_at).toLowerCase()}, ${clock(lastIn.last_message_at)}.` : "Mande uma mensagem de outro celular para testar."
              : server?.error ?? "Conecte lendo um QR Code com o celular do número."}
          </p>
        </div>
        {server !== undefined && !open && !connecting && (
          <button type="button" className="button primary" onClick={() => start("same")}>
            Conectar
          </button>
        )}
      </section>

      {connecting && (
        <section className="qr">
          <div className="qr-frame">{qr ? <img src={qr} alt="QR Code para conectar o WhatsApp" /> : <LoaderCircle size={28} className="spin" aria-label="Gerando QR Code" />}</div>
          <ol>
            <li>Abra o WhatsApp no celular do {connecting === "new" ? <strong>número novo</strong> : "número"}.</li>
            <li>Vá em <strong>Configurações</strong>, depois <strong>Aparelhos conectados</strong>.</li>
            <li>Toque em <strong>Conectar um aparelho</strong> e aponte para o código.</li>
          </ol>
          <button type="button" className="button" onClick={cancel}>Cancelar</button>
        </section>
      )}

      {notice && <p className="ok-text" role="status">{notice}</p>}
      <ErrorText>{error}</ErrorText>

      {open && !connecting && (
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
                <strong>Usar outro número</strong>
                <p>A lista passa a mostrar as pessoas do novo. As de agora ficam guardadas, e dá para voltar.</p>
              </div>
              <button type="button" className="button" disabled={busy !== ""} onClick={() => start("new")}>
                Conectar outro
              </button>
            </div>
            {server.previous && (
              <div className="toggle">
                <div>
                  <strong>Número anterior</strong>
                  <p>Ainda está conectado, mas o Creava não recebe por ele. Volte se o teste não der certo, ou desconecte quando não precisar mais.</p>
                </div>
                <div className="row">
                  <button type="button" className="button" disabled={busy !== ""} onClick={() => void act("back", switchBack, "O Creava voltou para o número anterior.")}>
                    {busy === "back" ? "Voltando…" : "Voltar para ele"}
                  </button>
                  <ConfirmButton question="Desconectar o número anterior? Para voltar, será preciso ler o QR Code de novo." confirmLabel="Desconectar" disabled={busy !== ""} onConfirm={() => void act("previous", disconnectPrevious, "Número anterior desconectado.")}>
                    Desconectar
                  </ConfirmButton>
                </div>
              </div>
            )}
            <div className="toggle">
              <div>
                <strong>Desconectar este número</strong>
                <p>O Creava para de receber e de enviar.</p>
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
