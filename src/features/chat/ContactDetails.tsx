import { useState } from "react";
import { X } from "lucide-react";

import { Avatar, ConfirmButton, ErrorText, Segmented } from "../../components/ui";
import { errorMessage } from "../../lib/format";
import { defaultAgent } from "../bot/agents";
import type { Agent } from "../bot/agents";
import type { BotSettings } from "../bot/bot.settings";

import { deleteContact } from "./chat.queries";
import { updateContact } from "./chat.repository";
import type { BotMode, Contact } from "./chat.types";
import { contactName, tagList } from "./display";
import { formatPhone } from "./phone";

interface Props {
  contact: Contact;
  settings: BotSettings;
  agents: Agent[];
  onChanged: () => Promise<void>;
  onClose: () => void;
  onDeleted: () => void;
}

export function ContactDetails({ contact, settings, agents, onChanged, onClose, onDeleted }: Props) {
  const [name, setName] = useState(contact.custom_name ?? "");
  const [notes, setNotes] = useState(contact.notes ?? "");
  const [tag, setTag] = useState("");
  const [error, setError] = useState("");
  const tags = tagList(contact.tags);
  const title = contactName(contact);

  async function save(changes: Parameters<typeof updateContact>[1]) {
    try {
      setError("");
      await updateContact(contact.id, changes);
      await onChanged();
    } catch (err) {
      setError(errorMessage(err, "Não foi possível salvar."));
    }
  }

  function addTag() {
    const next = tagList([...tags, tag].join(","));

    setTag("");
    if (next.length > tags.length) void save({ tags: next.join(",") });
  }

  return (
    <aside className="details" aria-label="Dados do contato">
      <button type="button" className="icon-button details-close" aria-label="Fechar dados do contato" onClick={onClose}>
        <X size={18} strokeWidth={1.75} />
      </button>

      <div className="details-top">
        <Avatar name={title} photo={contact.photo_url} large />
        <strong>{title}</strong>
        <span className="selectable">{formatPhone(contact.phone)}</span>
      </div>

      <label className="field">
        <span>Nome</span>
        <input
          value={name}
          maxLength={80}
          placeholder={contact.name ?? "Como você chama esta pessoa"}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => name.trim() !== (contact.custom_name ?? "") && void save({ custom_name: name.trim() || null })}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        />
      </label>

      <div className="field">
        <span>Bot nesta conversa</span>
        <Segmented<BotMode>
          label="Bot nesta conversa"
          value={contact.bot_mode}
          options={[{ id: "AUTO", label: "Padrão" }, { id: "ON", label: "Sempre" }, { id: "OFF", label: "Nunca" }]}
          onChange={(bot_mode) => void save(bot_mode === "ON" ? { bot_mode, handoff_reason: null, bot_since: new Date().toISOString(), flow_state: null } : { bot_mode })}
        />
        <small>
          {contact.bot_mode === "AUTO"
            ? settings.audience === "ALL" ? "Padrão: o bot atende todo mundo." : "Padrão: o bot só atende quem você liberar."
            : contact.bot_mode === "ON" ? "O bot atende esta pessoa quando estiver ligado." : "Só você responde esta pessoa."}
        </small>
      </div>

      <label className="field">
        <span>Agente</span>
        <select value={agents.some((a) => a.id === contact.agent_id) ? contact.agent_id! : ""} onChange={(e) => void save({ agent_id: Number(e.target.value) || null })}>
          <option value="">Padrão ({defaultAgent(agents, settings).name})</option>
          {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
      </label>

      <div className="field">
        <label htmlFor="nova-etiqueta">Etiquetas</label>
        {tags.length > 0 && (
          <div className="tags">
            {tags.map((t) => (
              <span key={t} className="tag">
                {t}
                <button type="button" aria-label={`Remover etiqueta ${t}`} onClick={() => void save({ tags: tags.filter((x) => x !== t).join(",") })}>
                  <X size={12} strokeWidth={2.5} />
                </button>
              </span>
            ))}
          </div>
        )}
        <input
          id="nova-etiqueta"
          value={tag}
          maxLength={30}
          placeholder="Adicionar e apertar Enter"
          onChange={(e) => setTag(e.target.value)}
          onBlur={() => tag.trim() && addTag()}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              addTag();
            }
          }}
        />
      </div>

      <label className="field">
        <span>Anotações</span>
        <textarea
          rows={5}
          value={notes}
          maxLength={4000}
          placeholder="Só você vê"
          onChange={(e) => setNotes(e.target.value)}
          onBlur={() => notes.trim() !== (contact.notes ?? "") && void save({ notes: notes.trim() || null })}
        />
      </label>

      <ErrorText>{error}</ErrorText>

      <div className="details-foot">
        {contact.opted_out === 1 && (
          <button type="button" className="button" onClick={() => void save({ opted_out: 0 })}>
            Voltar a permitir mensagens
          </button>
        )}
        <ConfirmButton
          question="Apagar o contato e todas as mensagens do Creava? No WhatsApp a conversa continua."
          confirmLabel="Apagar"
          onConfirm={() =>
            void deleteContact(contact.id).then(
              () => { onDeleted(); void onChanged(); },
              (err) => setError(errorMessage(err, "Não foi possível apagar.")),
            )
          }
        >
          Apagar conversa
        </ConfirmButton>
      </div>
    </aside>
  );
}
