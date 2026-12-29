import { useEffect, useState } from "react";
import { ExternalLink } from "lucide-react";

import type { PageId } from "../components/Rail";
import { ErrorText, Segmented, Switch } from "../components/ui";
import { defaultAgent, signature } from "../features/bot/agents";
import { saveBotSettings } from "../features/bot/bot.settings";
import type { BotSettings } from "../features/bot/bot.settings";
import { hasClaudeKey, saveClaudeKey } from "../features/chat/server.client";
import { listFlows } from "../features/flow/flows";
import { errorMessage } from "../lib/format";
import { openExternal } from "../lib/opener";
import type { ChatState } from "../useChat";

export function BotPage({ chat, onNavigate }: { chat: ChatState; onNavigate: (page: PageId) => void }) {
  if (!chat.settings) return <div className="page"><h1>Bot</h1></div>;

  return <BotForm chat={chat} saved={chat.settings} onNavigate={onNavigate} />;
}

function BotForm({ chat, saved, onNavigate }: { chat: ChatState; saved: BotSettings; onNavigate: (page: PageId) => void }) {
  const [draft, setDraft] = useState<Partial<BotSettings>>({});
  const [hasKey, setHasKey] = useState<boolean | null>(null);
  const [flows, setFlows] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const form = { ...saved, ...draft };
  const changes = Object.fromEntries(
    Object.entries(draft).filter(([k, v]) => v !== saved[k as keyof BotSettings]),
  ) as Partial<BotSettings>;
  const dirty = Object.keys(changes).length > 0;
  const connected = chat.server?.state === "open";
  const agent = defaultAgent(chat.agents, saved);
  // Um fluxo pode atender sem Claude; sem fluxo, quem responde é o agente.
  const needsKey = hasKey === false && flows === 0;
  const needsText = !agent.instructions.trim() && flows === 0;
  const missing = !saved.enabled && (needsKey || needsText || !connected);

  useEffect(() => {
    listFlows(true).then((f) => setFlows(f.length), () => undefined);
    hasClaudeKey().then(setHasKey, (err) => setError(errorMessage(err, "Não foi possível conferir a chave do Claude.")));
  }, []);

  const set = (values: Partial<BotSettings>) => setDraft((d) => ({ ...d, ...values }));

  async function save(values: Partial<BotSettings>) {
    setBusy(true);
    setError("");

    try {
      await saveBotSettings(values);
      await chat.refresh();
      setDraft((d) => Object.fromEntries(Object.entries(d).filter(([k, v]) => values[k as keyof BotSettings] !== v)));
    } catch (err) {
      setError(errorMessage(err, "Não foi possível salvar."));
    } finally {
      setBusy(false);
    }
  }

  const number = (key: "maxReplies" | "dailyLimit", min: number, max: number) => ({
    type: "number",
    min,
    max,
    value: form[key],
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => set({ [key]: Math.min(max, Math.max(0, Math.round(Number(e.target.value)))) }),
    onBlur: () => form[key] < min && set({ [key]: min }),
  });

  return (
    <div className="page narrow">
      <header className="page-head">
        <h1>Bot</h1>
      </header>

      <section className="master" data-on={saved.enabled}>
        <div>
          <h2>{saved.enabled ? "Bot ligado" : "Bot desligado"}</h2>
          <p>
            {saved.enabled
              ? saved.audience === "ALL" ? "Responde sozinho quem escrever para o seu número." : "Responde sozinho os contatos que você liberou."
              : "As mensagens chegam e só você responde."}
          </p>
        </div>
        <Switch checked={saved.enabled} label="Bot ligado" disabled={busy || missing} onChange={(enabled) => void save({ enabled })} />
      </section>

      {missing && (
        <div className="todo">
          <strong>Antes de ligar</strong>
          <ul>
            {!connected && <li><button type="button" className="link" onClick={() => onNavigate("connection")}>Conecte o WhatsApp</button></li>}
            {needsKey && <li>Salve a chave do Claude, mais abaixo</li>}
            {needsText && <li><button type="button" className="link" onClick={() => onNavigate("agents")}>Escreva o que o agente {agent.name} precisa saber</button></li>}
          </ul>
        </div>
      )}

      <section className="group">
        <h2>Quem ele atende</h2>
        <Segmented<BotSettings["audience"]>
          label="Quem o bot atende"
          value={form.audience}
          options={[{ id: "SELECTED", label: "Só quem eu liberar" }, { id: "ALL", label: "Todo mundo que escrever" }]}
          onChange={(audience) => set({ audience })}
        />
        <p className="hint">
          {form.audience === "ALL"
            ? "Se o número também for pessoal, o bot vai responder amigos e família. Em cada conversa você pode escolher Nunca."
            : "Para liberar alguém, abra a conversa e clique em Passar para o bot."}
        </p>
      </section>

      <section className="group">
        <h2>Horário e limites</h2>
        <div className="pair">
          <label className="field">
            <span>Começa às</span>
            <select value={form.hoursStart} onChange={(e) => set({ hoursStart: Number(e.target.value) })}>
              {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{h}h</option>)}
            </select>
          </label>
          <label className="field">
            <span>Para às</span>
            <select value={form.hoursEnd} onChange={(e) => set({ hoursEnd: Number(e.target.value) })}>
              {Array.from({ length: 24 }, (_, h) => <option key={h + 1} value={h + 1}>{h + 1}h</option>)}
            </select>
          </label>
          <label className="field">
            <span>Respostas seguidas por conversa</span>
            <input {...number("maxReplies", 1, 30)} />
            <small>Depois disso, passa para você.</small>
          </label>
          <label className="field">
            <span>Respostas por dia, no total</span>
            <input {...number("dailyLimit", 1, 5000)} />
          </label>
        </div>
        <p className="hint">Horário de Brasília. Fora dele, as mensagens ficam em Esperando você.</p>
        <div className="toggle">
          <div>
            <strong>Dizer que é assistente virtual</strong>
            <p>A primeira resposta termina com “{signature(agent.name, form.company)}”.</p>
          </div>
          <Switch checked={form.disclosure} label="Dizer que é assistente virtual" onChange={(disclosure) => set({ disclosure })} />
        </div>
      </section>

      <section className="group">
        <h2>Empresa e Claude</h2>
        <label className="field">
          <span>Nome da empresa</span>
          <input value={form.company} maxLength={60} onChange={(e) => set({ company: e.target.value })} />
        </label>
        <ClaudeKey hasKey={hasKey} onSaved={() => setHasKey(true)} />
      </section>

      <ErrorText>{error}</ErrorText>

      {dirty && (
        <div className="save-bar">
          <span>Alterações não salvas</span>
          <button type="button" className="button" disabled={busy} onClick={() => setDraft({})}>Descartar</button>
          <button type="button" className="button primary" disabled={busy} onClick={() => void save(changes)}>
            {busy ? "Salvando…" : "Salvar"}
          </button>
        </div>
      )}
    </div>
  );
}

function ClaudeKey({ hasKey, onSaved }: { hasKey: boolean | null; onSaved: () => void }) {
  const [editing, setEditing] = useState(false);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  if (hasKey === null) return null;

  if (hasKey && !editing) {
    return (
      <div className="toggle">
        <div>
          <strong>Chave do Claude</strong>
          <p>Salva no servidor. Ninguém consegue ler pelo app.</p>
        </div>
        <button type="button" className="button" onClick={() => setEditing(true)}>Trocar</button>
      </div>
    );
  }

  return (
    <form
      className="field"
      onSubmit={(e) => {
        e.preventDefault();
        setBusy(true);
        setError("");
        saveClaudeKey(key)
          .then(() => { setEditing(false); setKey(""); onSaved(); }, (err) => setError(errorMessage(err, "Não foi possível salvar a chave.")))
          .finally(() => setBusy(false));
      }}
    >
      <label htmlFor="chave-claude">Chave do Claude</label>
      <div className="row">
        <input id="chave-claude" type="password" autoComplete="off" value={key} placeholder="sk-ant-…" onChange={(e) => setKey(e.target.value)} />
        <button type="submit" className="button primary" disabled={busy || !key.trim()}>{busy ? "Conferindo…" : "Salvar chave"}</button>
      </div>
      <small>
        É ela que paga as respostas, à parte da assinatura do Claude.{" "}
        <button type="button" className="link" onClick={() => void openExternal("https://platform.claude.com/settings/keys")}>
          Criar uma chave <ExternalLink size={12} aria-hidden="true" />
        </button>
      </small>
      <ErrorText>{error}</ErrorText>
    </form>
  );
}
