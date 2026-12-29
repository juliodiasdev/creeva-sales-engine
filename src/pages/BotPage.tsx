import { useEffect, useRef, useState } from "react";
import { ExternalLink, RotateCcw, SendHorizontal } from "lucide-react";

import type { PageId } from "../components/Rail";
import { ErrorText, Segmented, Switch } from "../components/ui";
import { RichText } from "../features/chat/RichText";
import type { ClaudeTurn } from "../features/ai/anthropic.client";
import { MAX_INSTRUCTIONS, MODELS, saveBotSettings } from "../features/bot/bot.settings";
import type { BotSettings } from "../features/bot/bot.settings";
import { hasClaudeKey, saveClaudeKey, testBot } from "../features/chat/server.client";
import { errorMessage } from "../lib/format";
import { openExternal } from "../lib/opener";
import type { ChatState } from "../useChat";

const EXAMPLE = `O que fazemos:
Horário de atendimento:
Endereço:
Produtos ou serviços e preços:
Formas de pagamento e entrega:
Perguntas comuns e respostas:
Quando chamar uma pessoa da equipe:`;

export function BotPage({ chat, onNavigate }: { chat: ChatState; onNavigate: (page: PageId) => void }) {
  if (!chat.settings) return <div className="page"><h1>Bot</h1></div>;

  return <BotForm chat={chat} saved={chat.settings} onNavigate={onNavigate} />;
}

function BotForm({ chat, saved, onNavigate }: { chat: ChatState; saved: BotSettings; onNavigate: (page: PageId) => void }) {
  const [draft, setDraft] = useState<Partial<BotSettings>>({});
  const [hasKey, setHasKey] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const form = { ...saved, ...draft };
  const changes = Object.fromEntries(
    Object.entries(draft).filter(([k, v]) => v !== saved[k as keyof BotSettings]),
  ) as Partial<BotSettings>;
  const dirty = Object.keys(changes).length > 0;
  const connected = chat.server?.state === "open";
  const missing = !saved.enabled && (hasKey === false || !form.instructions.trim() || !connected);

  useEffect(() => {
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
    <div className="bot">
      <div className="bot-settings">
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
              {hasKey === false && <li>Salve a chave do Claude, mais abaixo</li>}
              {!form.instructions.trim() && <li>Escreva o que o bot precisa saber</li>}
            </ul>
          </div>
        )}

        <section className="group">
          <h2>O que o bot sabe</h2>
          <label className="field">
            <span>Instruções</span>
            <textarea
              className="instructions"
              rows={14}
              maxLength={MAX_INSTRUCTIONS}
              value={form.instructions}
              placeholder={EXAMPLE}
              onChange={(e) => set({ instructions: e.target.value })}
            />
            <small>O bot só afirma o que está aqui. O que faltar, ele passa para você.</small>
          </label>
          {!form.instructions.trim() && (
            <button type="button" className="button" onClick={() => set({ instructions: EXAMPLE })}>
              Usar este modelo
            </button>
          )}
          <div className="pair">
            <label className="field">
              <span>Nome do bot</span>
              <input value={form.botName} maxLength={40} onChange={(e) => set({ botName: e.target.value })} />
            </label>
            <label className="field">
              <span>Empresa</span>
              <input value={form.company} maxLength={60} onChange={(e) => set({ company: e.target.value })} />
            </label>
          </div>
        </section>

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
              <p>A primeira resposta termina com “{form.botName}, assistente virtual da {form.company}”.</p>
            </div>
            <Switch checked={form.disclosure} label="Dizer que é assistente virtual" onChange={(disclosure) => set({ disclosure })} />
          </div>
        </section>

        <section className="group">
          <h2>Inteligência</h2>
          <label className="field">
            <span>Modelo</span>
            <select value={form.model} onChange={(e) => set({ model: e.target.value })}>
              {MODELS.map((m) => <option key={m.id} value={m.id}>{m.label}: {m.hint}</option>)}
            </select>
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

      <Playground instructions={form.instructions} ready={hasKey === true} />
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

interface TestLine extends ClaudeTurn {
  handoff?: string;
}

function Playground({ instructions, ready }: { instructions: string; ready: boolean }) {
  const [lines, setLines] = useState<TestLine[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const round = useRef(0);
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    end.current?.scrollIntoView({ block: "nearest" });
  }, [lines, busy]);

  async function ask() {
    const content = text.trim();

    if (!content || busy) return;

    const turn = ++round.current;
    const next: TestLine[] = [...lines, { role: "user", content }];

    setLines(next);
    setText("");
    setBusy(true);
    setError("");

    try {
      const answer = await testBot(next.filter((l) => l.content).map(({ role, content }) => ({ role, content })), instructions);

      if (turn === round.current) {
        setLines([...next, { role: "assistant", content: answer.message, handoff: answer.handoff ? answer.handoff_reason : undefined }]);
      }
    } catch (err) {
      if (turn === round.current) {
        setLines(lines);
        setText(content);
        setError(errorMessage(err, "Não foi possível testar."));
      }
    } finally {
      if (turn === round.current) setBusy(false);
    }
  }

  return (
    <aside className="playground" aria-label="Testar o bot">
      <header>
        <div>
          <h2>Testar</h2>
          <p>Nada daqui vai para o WhatsApp.</p>
        </div>
        {lines.length > 0 && (
          <button type="button" className="icon-button" title="Recomeçar" aria-label="Recomeçar o teste" onClick={() => { round.current++; setLines([]); setBusy(false); setError(""); }}>
            <RotateCcw size={17} strokeWidth={1.75} />
          </button>
        )}
      </header>

      <div className="messages" role="log" aria-label="Conversa de teste">
        <div className="messages-inner">
          {lines.length === 0 && (
            <p className="empty-list">
              {ready ? "Escreva como se fosse um cliente. O teste já usa as instruções ao lado, mesmo sem salvar." : "Salve a chave do Claude para testar o bot aqui."}
            </p>
          )}
          {lines.map((l, i) => (
            <div key={i} className="message-row" data-direction={l.role === "user" ? "IN" : "OUT"}>
              {l.content && <div className="bubble" data-author={l.role === "user" ? "CONTACT" : "BOT"}><RichText text={l.content} /></div>}
              {l.handoff && <span className="handoff-note">Passou para você: {l.handoff}</span>}
            </div>
          ))}
          {busy && <div className="message-row" data-direction="OUT"><div className="bubble typing" aria-label="O bot está escrevendo"><i /><i /><i /></div></div>}
          <div ref={end} />
        </div>
      </div>

      <form className="composer" onSubmit={(e) => { e.preventDefault(); void ask(); }}>
        <ErrorText>{error}</ErrorText>
        <div className="composer-box">
          <input value={text} disabled={!ready} maxLength={2000} aria-label="Mensagem de teste" placeholder="Mensagem de um cliente" onChange={(e) => setText(e.target.value)} />
          <button type="submit" className="send" aria-label="Enviar teste" disabled={!ready || busy || !text.trim()}>
            <SendHorizontal size={19} strokeWidth={2} />
          </button>
        </div>
      </form>
    </aside>
  );
}
