import { useDeferredValue, useEffect, useMemo, useState } from "react";
import { MessageSquarePlus, Search } from "lucide-react";

import { Avatar, NewConversation } from "../components/ui";
import { ContactDetails } from "../features/chat/ContactDetails";
import { Thread } from "../features/chat/Thread";
import { agentFor } from "../features/bot/agents";
import { botStateFor } from "../features/bot/bot.settings";
import { searchMessages } from "../features/chat/chat.queries";
import type { Contact } from "../features/chat/chat.types";
import { contactName, fold, listTime } from "../features/chat/display";
import { startConversation } from "../features/chat/server.client";
import type { ChatState } from "../useChat";

type Filter = "all" | "unread" | "waiting";

const EMPTY: Record<Filter, string> = {
  all: "Quando alguém escrever para o seu número, a conversa aparece aqui.",
  unread: "Você leu tudo.",
  waiting: "Ninguém esperando uma resposta sua.",
};

/** Esperando VOCÊ: a última mensagem é da pessoa e o bot não vai responder. */
const isWaiting = (c: Contact, chat: ChatState) =>
  c.last_direction === "IN" && c.opted_out !== 1 && !!chat.settings && botStateFor(c, chat.settings) !== "ACTIVE";

export function InboxPage({ chat, selected, onSelect }: { chat: ChatState; selected: number | null; onSelect: (id: number | null) => void }) {
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const [details, setDetails] = useState(() => window.innerWidth >= 1200);
  const [hits, setHits] = useState<Map<number, string>>(new Map());
  const text = useDeferredValue(query.trim());

  // Busca também dentro das mensagens (a partir de 3 letras).
  useEffect(() => {
    setHits(new Map());
    if (text.length < 3) return;

    let stale = false;
    const timer = setTimeout(() => {
      searchMessages(text).then(
        (rows) => {
          if (stale) return;

          const found = new Map<number, string>();

          for (const r of rows) if (!found.has(r.contact_id)) found.set(r.contact_id, r.body);
          setHits(found);
        },
        () => undefined,
      );
    }, 300);

    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [text]);

  const everyone = chat.contacts ?? [];
  // A agenda inteira fica em Contatos; aqui, só quem tem conversa (a busca acha todo mundo).
  const contacts = everyone.filter((c) => c.last_message !== null || c.id === selected);
  const waiting = useMemo(() => contacts.filter((c) => isWaiting(c, chat)).length, [chat.contacts, chat.settings]);
  const digits = text.replace(/\D/g, "");

  const visible = (text ? everyone : contacts).filter((c) => {
    if (!text) {
      // A conversa aberta não some da lista só porque você acabou de ler ou responder.
      if (c.id === selected) return true;

      return filter === "all" || (filter === "unread" ? chat.unseen.has(c.id) : isWaiting(c, chat));
    }

    return (
      hits.has(c.id) ||
      fold(`${c.custom_name ?? ""} ${c.name ?? ""} ${c.tags}`).includes(fold(text)) ||
      (digits.length >= 3 && c.phone.includes(digits))
    );
  });

  const current = contacts.find((c) => c.id === selected) ?? null;

  return (
    <div className={current && details ? "inbox with-details" : "inbox"}>
      <section className="list" aria-label="Conversas">
        <header className="list-head">
          <h1>Conversas</h1>
          <button type="button" className="icon-button" title="Nova conversa" aria-label="Nova conversa" onClick={() => setCreating(true)}>
            <MessageSquarePlus size={19} strokeWidth={1.75} />
          </button>
        </header>

        <label className="search">
          <Search size={16} strokeWidth={2} aria-hidden="true" />
          <span className="sr-only">Buscar conversas</span>
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Nome, número ou mensagem" />
        </label>

        {!text && (
          <div className="tabs" role="group" aria-label="Filtro">
            {([
              ["all", "Todas", 0],
              ["unread", "Não lidas", chat.unseen.size],
              ["waiting", "Esperando você", waiting],
            ] as [Filter, string, number][]).map(([id, label, count]) => (
              <button key={id} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)}>
                {label}
                {count > 0 && <span className="count">{count}</span>}
              </button>
            ))}
          </div>
        )}

        <div className="list-body">
          {chat.contacts === null && !chat.error && [0, 1, 2, 3, 4, 5].map((i) => <div key={i} className="skeleton-row" />)}

          {chat.contacts !== null && visible.length === 0 && (
            <p className="empty-list">{text ? "Nenhuma conversa encontrada." : chat.syncing ? "Trazendo as conversas do seu WhatsApp…" : EMPTY[filter]}</p>
          )}

          {visible.map((c) => {
            const name = contactName(c);
            const unread = chat.unseen.get(c.id) ?? 0;

            return (
              <button key={c.id} type="button" className="conversation" aria-current={c.id === selected} data-unread={unread > 0} onClick={() => onSelect(c.id)}>
                <Avatar name={name} photo={c.photo_url} />
                <span className="conversation-name">{name}</span>
                <time>{c.last_message !== null && listTime(c.last_message_at)}</time>
                <span className="conversation-preview">
                  {hits.get(c.id) ?? `${c.last_direction === "OUT" ? "Você: " : ""}${c.last_message ?? "Toque para conversar"}`}
                </span>
                {unread > 0 ? <span className="count strong">{unread}</span> : isWaiting(c, chat) ? <span className="waiting" title="Esperando você" /> : null}
              </button>
            );
          })}
        </div>
      </section>

      {current && chat.settings ? (
        <>
          <Thread
            key={current.id}
            contact={current}
            settings={chat.settings}
            agentName={agentFor(current, chat.agents, chat.settings).name}
            connected={chat.server?.state === "open"}
            version={chat.version}
            detailsOpen={details}
            onToggleDetails={() => setDetails((v) => !v)}
            onChanged={chat.refresh}
          />
          {details && (
            <ContactDetails
              key={`d${current.id}`}
              contact={current}
              settings={chat.settings}
              agents={chat.agents}
              onChanged={chat.refresh}
              onClose={() => setDetails(false)}
              onDeleted={() => onSelect(null)}
            />
          )}
        </>
      ) : (
        <section className="thread-empty">
          <p>{contacts.length > 0 ? "Escolha uma conversa para ler e responder." : "Suas conversas do WhatsApp vão aparecer aqui."}</p>
        </section>
      )}

      {creating && (
        <NewConversation
          onClose={() => setCreating(false)}
          onStart={async (phone) => {
            const id = await startConversation(phone);

            await chat.refresh();
            setQuery("");
            onSelect(id);
          }}
        />
      )}
    </div>
  );
}
