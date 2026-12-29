import { useState } from "react";
import { RefreshCw, Search, UserRoundPlus } from "lucide-react";

import { Avatar, ErrorText, NewConversation } from "../components/ui";
import { botStateFor } from "../features/bot/bot.settings";
import type { BotState } from "../features/bot/bot.settings";
import { contactName, fold, listTime, tagList } from "../features/chat/display";
import { formatPhone } from "../features/chat/phone";
import { errorMessage } from "../lib/format";
import { startConversation } from "../features/chat/server.client";
import type { ChatState } from "../useChat";

const WHO: Record<BotState, string> = {
  ACTIVE: "Bot",
  DISABLED: "Bot, quando ligado",
  HUMAN: "Você",
  OFF: "Você",
  NOT_SELECTED: "Você",
  OPTED_OUT: "Pediu para parar",
};

const SHOWN = 300;

export function ContactsPage({ chat, onOpen }: { chat: ChatState; onOpen: (id: number) => void }) {
  const [query, setQuery] = useState("");
  const [tag, setTag] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");

  async function sync() {
    setError("");
    setDone("");

    try {
      const { contacts: total, chats } = await chat.sync();

      setDone(total > 0 ? `${total} contatos e ${chats} conversas do seu WhatsApp.` : "O WhatsApp ainda não enviou a agenda. Tente de novo em alguns minutos.");
    } catch (err) {
      setError(errorMessage(err, "Não foi possível trazer os contatos."));
    }
  }

  const contacts = chat.contacts ?? [];
  const allTags = [...new Set(contacts.flatMap((c) => tagList(c.tags)))].sort((a, b) => a.localeCompare(b, "pt-BR"));
  const text = fold(query.trim());
  const digits = query.replace(/\D/g, "");
  const found = contacts
    .filter(
      (c) =>
        (!tag || tagList(c.tags).includes(tag)) &&
        (!text || fold(`${c.custom_name ?? ""} ${c.name ?? ""} ${c.tags} ${c.notes ?? ""}`).includes(text) || (digits.length >= 3 && c.phone.includes(digits))),
    )
    .sort((a, b) => contactName(a).localeCompare(contactName(b), "pt-BR"));

  return (
    <div className="page">
      <header className="page-head">
        <h1>
          Contatos <span className="count-title">{contacts.length}</span>
        </h1>
        <div className="row">
        <button type="button" className="button" disabled={chat.syncing || chat.server?.state !== "open"} onClick={() => void sync()}>
          <RefreshCw size={16} strokeWidth={2} className={chat.syncing ? "spin" : undefined} aria-hidden="true" />
          {chat.syncing ? "Trazendo do WhatsApp…" : "Atualizar do WhatsApp"}
        </button>
        <button type="button" className="button primary" onClick={() => setCreating(true)}>
          <UserRoundPlus size={17} strokeWidth={2} aria-hidden="true" />
          Novo contato
        </button>
        </div>
      </header>

      <ErrorText>{error}</ErrorText>
      {done && <p className="hint" role="status">{done}</p>}

      <div className="toolbar">
        <label className="search">
          <Search size={16} strokeWidth={2} aria-hidden="true" />
          <span className="sr-only">Buscar contatos</span>
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Nome, número, etiqueta ou anotação" />
        </label>
        {allTags.length > 0 && (
          <select aria-label="Etiqueta" value={tag} onChange={(e) => setTag(e.target.value)}>
            <option value="">Todas as etiquetas</option>
            {allTags.map((t) => <option key={t}>{t}</option>)}
          </select>
        )}
      </div>

      {chat.contacts !== null && found.length === 0 ? (
        <p className="empty-page">
          {contacts.length === 0 ? "Quem escrever para o seu número entra aqui sozinho." : "Nenhum contato encontrado."}
        </p>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr><th>Nome</th><th>WhatsApp</th><th>Etiquetas</th><th>Quem responde</th><th>Última mensagem</th></tr>
            </thead>
            <tbody>
              {found.slice(0, SHOWN).map((c) => {
                const name = contactName(c);

                return (
                  <tr key={c.id} onClick={() => onOpen(c.id)}>
                    <td>
                      <button type="button" className="cell-name" title="Abrir conversa">
                        <Avatar name={name} photo={c.photo_url} />
                        {name}
                      </button>
                    </td>
                    <td className="number">{formatPhone(c.phone)}</td>
                    <td><span className="tags">{tagList(c.tags).map((t) => <span key={t} className="tag">{t}</span>)}</span></td>
                    <td>{chat.settings ? WHO[botStateFor(c, chat.settings)] : ""}</td>
                    <td className="number">{c.last_message !== null && listTime(c.last_message_at)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {found.length > SHOWN && <p className="empty-list">Mostrando {SHOWN} de {found.length}. Use a busca para achar os outros.</p>}
        </div>
      )}

      {creating && (
        <NewConversation
          onClose={() => setCreating(false)}
          onStart={async (phone) => {
            const id = await startConversation(phone);

            await chat.refresh();
            onOpen(id);
          }}
        />
      )}
    </div>
  );
}
