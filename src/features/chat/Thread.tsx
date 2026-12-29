import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AlertCircle, Bot, Check, CheckCheck, Clock3, Hand, PanelRight, SendHorizontal } from "lucide-react";

import { Avatar, ErrorText } from "../../components/ui";
import { errorMessage } from "../../lib/format";
import { botStateFor } from "../bot/bot.settings";
import type { BotSettings, BotState } from "../bot/bot.settings";

import { MediaView } from "./MediaView";
import { RichText } from "./RichText";
import { listMessages, markSeen } from "./chat.queries";
import { updateContact } from "./chat.repository";
import type { Contact, Message } from "./chat.types";
import { clock, contactName, dayLabel } from "./display";
import { formatPhone } from "./phone";
import { fetchHistory, sendMessage } from "./server.client";

const STATE: Record<BotState, string> = {
  ACTIVE: "",
  HUMAN: "Com você",
  OFF: "Bot pausado aqui",
  NOT_SELECTED: "Só você responde",
  OPTED_OUT: "Pediu para parar",
  DISABLED: "Bot desligado",
};

const AUTHOR: Partial<Record<Message["author"], string>> = { BOT: "Bot", PHONE: "Pelo celular" };
const PAGE = 60;
/** Conversas cujo histórico já foi pedido ao WhatsApp nesta sessão. */
const asked = new Set<number>();

function Ticks({ status }: { status: Message["status"] }) {
  const props = { size: 15, strokeWidth: 2.2 };

  switch (status) {
    case "sending": return <Clock3 {...props} size={12} aria-label="Enviando" />;
    case "sent": return <Check {...props} aria-label="Enviada" />;
    case "delivered": return <CheckCheck {...props} aria-label="Entregue" />;
    case "read": return <CheckCheck {...props} className="read" aria-label="Lida" />;
    case "failed": return <AlertCircle {...props} className="failed" aria-label="Não enviada" />;
    default: return null;
  }
}

interface Props {
  contact: Contact;
  settings: BotSettings;
  agentName: string;
  connected: boolean;
  version: number;
  detailsOpen: boolean;
  onToggleDetails: () => void;
  onChanged: () => Promise<void>;
}

export function Thread({ contact, settings, agentName, connected, version, detailsOpen, onToggleDetails, onChanged }: Props) {
  const [messages, setMessages] = useState<Message[] | null>(null);
  const [limit, setLimit] = useState(PAGE);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const scroller = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const atBottom = useRef(true);
  const keepFrom = useRef<number | null>(null);

  const name = contactName(contact);
  const state = botStateFor(contact, settings);

  const load = useCallback(async () => {
    try {
      setMessages(await listMessages(contact.id, limit));
    } catch (err) {
      setError(errorMessage(err, "Não foi possível carregar as mensagens."));
    }
  }, [contact.id, limit]);

  useEffect(() => {
    void load();
  }, [load, version]);

  useEffect(() => {
    if (!connected || asked.has(contact.id)) return;

    asked.add(contact.id);
    // Sem o histórico a conversa continua funcionando: tenta de novo na próxima abertura.
    fetchHistory(contact.id).then((r) => r.count > 0 && void load(), () => asked.delete(contact.id));
  }, [contact.id, connected, load]);

  // Só marca como lida com a janela à vista.
  useEffect(() => {
    if (!messages) return;

    const mark = () => {
      const unseen = messages.filter((m) => m.direction === "IN" && !m.seen);

      if (unseen.length === 0 || document.visibilityState !== "visible" || !document.hasFocus()) return;

      void markSeen(contact.id, Math.max(...unseen.map((m) => m.id))).then(onChanged, () => undefined);
    };

    mark();
    window.addEventListener("focus", mark);

    return () => window.removeEventListener("focus", mark);
  }, [messages, contact.id, onChanged]);

  // Fica no fim da conversa, a não ser que você esteja lendo mais acima.
  useLayoutEffect(() => {
    const el = scroller.current;

    if (!el) return;

    if (keepFrom.current !== null) {
      el.scrollTop = el.scrollHeight - keepFrom.current;
      keepFrom.current = null;
    } else if (atBottom.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages]);

  useLayoutEffect(() => {
    const el = input.current;

    if (!el) return;

    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [draft]);

  useEffect(() => input.current?.focus(), []);

  async function send() {
    const text = draft.trim();

    if (!text || sending) return;

    setSending(true);
    setError("");
    setDraft("");
    atBottom.current = true;

    try {
      await sendMessage(contact.id, text);
    } catch (err) {
      setError(errorMessage(err, "Não foi possível enviar."));
      setDraft((d) => d || text);
    } finally {
      setSending(false);
      await onChanged();
      input.current?.focus();
    }
  }

  async function change(changes: Parameters<typeof updateContact>[1]) {
    try {
      setError("");
      await updateContact(contact.id, changes);
      await onChanged();
    } catch (err) {
      setError(errorMessage(err, "Não foi possível salvar."));
    }
  }

  const giveToBot = () =>
    change({ bot_mode: contact.bot_mode === "AUTO" && settings.audience === "ALL" ? "AUTO" : "ON", handoff_reason: null, bot_since: new Date().toISOString(), flow_state: null });

  return (
    <section className="thread" aria-label={`Conversa com ${name}`}>
      <header className="thread-head">
        <Avatar name={name} photo={contact.photo_url} />
        <div className="thread-title">
          <h2>{name}</h2>
          <span>{formatPhone(contact.phone)}</span>
        </div>

        <span className="state" data-state={state}>
          {state === "ACTIVE" ? <Bot size={15} strokeWidth={2} aria-hidden="true" /> : <Hand size={14} strokeWidth={2} aria-hidden="true" />}
          {state === "ACTIVE" ? `${agentName} atendendo` : STATE[state]}
        </span>

        {state === "ACTIVE" && (
          <button type="button" className="button" onClick={() => void change({ handoff_reason: "Você assumiu a conversa." })}>
            Assumir
          </button>
        )}
        {(state === "HUMAN" || state === "OFF" || state === "NOT_SELECTED") && (
          <button type="button" className="button" onClick={() => void giveToBot()}>
            Passar para o bot
          </button>
        )}

        <button type="button" className="icon-button" aria-pressed={detailsOpen} title="Dados do contato" aria-label="Dados do contato" onClick={onToggleDetails}>
          <PanelRight size={19} strokeWidth={1.75} />
        </button>
      </header>

      {state === "HUMAN" && <p className="reason">{contact.handoff_reason}</p>}
      {state === "OPTED_OUT" && <p className="reason">Esta pessoa pediu para não receber mensagens. O envio fica bloqueado.</p>}

      <div
        className="messages"
        ref={scroller}
        tabIndex={0}
        role="log"
        aria-label="Mensagens"
        onScroll={(e) => {
          const el = e.currentTarget;

          atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
        }}
      >
        <div className="messages-inner">
          {messages && messages.length >= limit && (
            <button
              type="button"
              className="button small older"
              onClick={() => {
                const el = scroller.current;

                keepFrom.current = el ? el.scrollHeight - el.scrollTop : null;
                setLimit((l) => l + PAGE);
              }}
            >
              Ver mensagens anteriores
            </button>
          )}

          {messages?.length === 0 && <p className="empty-list">Nenhuma mensagem ainda. Escreva a primeira abaixo.</p>}

          {messages?.map((m, i) => {
            const previous = messages[i - 1];
            const newDay = !previous || dayLabel(previous.sent_at) !== dayLabel(m.sent_at);
            const grouped = !newDay && previous.author === m.author;

            return (
              <div key={m.id} className="message-row" data-direction={m.direction} data-grouped={grouped}>
                {newDay && <span className="day">{dayLabel(m.sent_at)}</span>}
                <div className="bubble" data-author={m.author} data-failed={m.status === "failed"}>
                  {!grouped && AUTHOR[m.author] && <span className="author">{AUTHOR[m.author]}</span>}
                  {m.media ? <MediaView message={m} /> : <RichText text={m.body} />}
                  <span className="meta">
                    {m.status === "failed" && "Não enviada · "}
                    {clock(m.sent_at)}
                    <Ticks status={m.status} />
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <ErrorText>{error}</ErrorText>
        <div className="composer-box">
          <textarea
            ref={input}
            rows={1}
            value={draft}
            maxLength={4000}
            disabled={state === "OPTED_OUT"}
            aria-label="Mensagem"
            placeholder={state === "ACTIVE" ? "Escreva para assumir a conversa" : "Escreva uma mensagem"}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void send();
              }
            }}
          />
          <button type="submit" className="send" aria-label="Enviar" disabled={!draft.trim() || sending || state === "OPTED_OUT"}>
            <SendHorizontal size={19} strokeWidth={2} />
          </button>
        </div>
      </form>
    </section>
  );
}
