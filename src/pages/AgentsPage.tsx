import { useEffect, useRef, useState } from "react";
import { Plus } from "lucide-react";

import type { PageId } from "../components/Rail";
import { Avatar, ConfirmButton, ErrorText, TestChat } from "../components/ui";
import type { TestLine } from "../components/ui";
import { createAgent, defaultAgent, deleteAgent, updateAgent } from "../features/bot/agents";
import type { Agent, AgentDraft } from "../features/bot/agents";
import { MAX_INSTRUCTIONS, MODELS, saveBotSettings } from "../features/bot/bot.settings";
import { hasClaudeKey, testAgent } from "../features/chat/server.client";
import { errorMessage } from "../lib/format";
import type { ChatState } from "../useChat";

const base = { model: MODELS[0].id as string };

/** Pontos de partida. Os dois-pontos são para você completar: o agente só afirma o que estiver escrito. */
const TEMPLATES: { title: string; hint: string; draft: AgentDraft }[] = [
  {
    title: "Vendas",
    hint: "Entende o que a pessoa quer e apresenta",
    draft: { ...base, name: "Vendas", tone: "Simpático e direto, sem pressionar.", instructions: "Sua função: entender o que a pessoa procura e apresentar a opção certa.\n\nProdutos ou serviços e preços:\nFormas de pagamento:\nPrazo de entrega:\n\nQuando a pessoa quiser fechar, passe para a equipe." },
  },
  {
    title: "Atendimento",
    hint: "Tira dúvidas e resolve problemas",
    draft: { ...base, name: "Atendimento", tone: "Calmo e atencioso, com frases curtas.", instructions: "Sua função: tirar dúvidas de quem já é cliente.\n\nHorário de atendimento:\nEndereço:\nPerguntas comuns e respostas:\n\nReclamação, troca ou cancelamento: passe para a equipe." },
  },
  {
    title: "Agendamento",
    hint: "Coleta dados para marcar um horário",
    draft: { ...base, name: "Agendamento", tone: "Organizado e gentil.", instructions: "Sua função: anotar o pedido de horário. Pergunte uma coisa por vez: nome, serviço, dia e período.\n\nServiços e duração:\nDias e horários de atendimento:\n\nVocê não confirma horário. Com tudo anotado, repita os dados e passe para a equipe confirmar." },
  },
  { title: "Em branco", hint: "Você escreve tudo", draft: { ...base, name: "Novo agente", tone: "", instructions: "" } },
];

export function AgentsPage({ chat, onNavigate }: { chat: ChatState; onNavigate: (page: PageId) => void }) {
  const [selected, setSelected] = useState<number | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [ready, setReady] = useState<boolean | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    hasClaudeKey().then(setReady, () => setReady(null));
  }, []);

  if (!chat.settings) return <div className="page"><h1>Agentes</h1></div>;

  const standard = defaultAgent(chat.agents, chat.settings);
  const current = choosing ? null : (chat.agents.find((a) => a.id === selected) ?? chat.agents[0] ?? null);

  async function create(draft: AgentDraft) {
    setError("");

    try {
      const agent = await createAgent(draft);

      await chat.refresh();
      setSelected(agent.id);
      setChoosing(false);
    } catch (err) {
      setError(errorMessage(err, "Não foi possível criar o agente."));
    }
  }

  return (
    <div className={current ? "studio with-side" : "studio"}>
      <section className="list" aria-label="Agentes">
        <header className="list-head">
          <h1>Agentes</h1>
          <button type="button" className="icon-button" title="Novo agente" aria-label="Novo agente" onClick={() => setChoosing(true)}>
            <Plus size={20} strokeWidth={1.75} />
          </button>
        </header>
        <div className="list-body">
          {chat.agents.map((a) => (
            <button key={a.id} type="button" className="conversation" aria-current={a.id === current?.id} onClick={() => { setSelected(a.id); setChoosing(false); }}>
              <Avatar name={a.name} />
              <span className="conversation-name">{a.name}</span>
              <span />
              <span className="conversation-preview">{a.id === standard.id ? "Padrão" : a.tone || "Escolhido por contato ou fluxo"}</span>
            </button>
          ))}
        </div>
      </section>

      {current ? (
        <AgentForm
          key={current.id}
          agent={current}
          isDefault={current.id === standard.id}
          canDelete={chat.agents.length > 1}
          ready={ready}
          onNavigate={onNavigate}
          onChanged={chat.refresh}
          onDeleted={() => setSelected(null)}
        />
      ) : (
        <div className="page">
          <header className="page-head"><h1>Novo agente</h1></header>
          <ErrorText>{error}</ErrorText>
          <div className="choices">
            {TEMPLATES.map((t) => (
              <button key={t.title} type="button" className="choice" onClick={() => void create(t.draft)}>
                <strong>{t.title}</strong>
                <span>{t.hint}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

interface FormProps {
  agent: Agent;
  isDefault: boolean;
  canDelete: boolean;
  ready: boolean | null;
  onNavigate: (page: PageId) => void;
  onChanged: () => Promise<void>;
  onDeleted: () => void;
}

function AgentForm({ agent, isDefault, canDelete, ready, onNavigate, onChanged, onDeleted }: FormProps) {
  const [draft, setDraft] = useState<Partial<AgentDraft>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const form = { ...agent, ...draft };
  const dirty = (Object.keys(draft) as (keyof AgentDraft)[]).some((k) => draft[k] !== agent[k]);

  const set = (values: Partial<AgentDraft>) => setDraft((d) => ({ ...d, ...values }));

  async function run(work: () => Promise<void>, done?: () => void) {
    setBusy(true);
    setError("");

    try {
      await work();
      await onChanged();
      done?.();
    } catch (err) {
      setError(errorMessage(err, "Não foi possível salvar."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="bot-settings">
        <header className="page-head">
          <h1>{form.name || "Sem nome"}</h1>
          {isDefault ? (
            <span className="tag" title="Atende quem não tem um agente escolhido">Agente padrão</span>
          ) : (
            <button type="button" className="button" disabled={busy} onClick={() => void run(() => saveBotSettings({ agentId: agent.id }))}>
              Tornar padrão
            </button>
          )}
        </header>

        <div className="stack">
          <div className="pair">
            <label className="field">
              <span>Nome</span>
              <input value={form.name} maxLength={40} onChange={(e) => set({ name: e.target.value })} />
              <small>É como ele se apresenta.</small>
            </label>
            <label className="field">
              <span>Modelo</span>
              <select value={form.model} onChange={(e) => set({ model: e.target.value })}>
                {MODELS.map((m) => <option key={m.id} value={m.id}>{m.label}: {m.hint}</option>)}
              </select>
            </label>
          </div>
          <label className="field">
            <span>Jeito de falar</span>
            <textarea rows={2} maxLength={2000} value={form.tone} placeholder="Ex.: descontraído, chama pelo nome, usa no máximo um emoji" onChange={(e) => set({ tone: e.target.value })} />
          </label>
          <label className="field">
            <span>O que ele sabe e faz</span>
            <textarea
              className="instructions"
              rows={16}
              maxLength={MAX_INSTRUCTIONS}
              value={form.instructions}
              placeholder="Função, serviços, preços, horários e quando passar para você"
              onChange={(e) => set({ instructions: e.target.value })}
            />
            <small>Ele só afirma o que está aqui. O que faltar, passa para você.</small>
          </label>

          <ErrorText>{error}</ErrorText>

          {canDelete && !isDefault && (
            <ConfirmButton question={`Apagar ${agent.name}? Quem era atendido por ele passa para o agente padrão.`} confirmLabel="Apagar" disabled={busy} onConfirm={() => void run(() => deleteAgent(agent.id), onDeleted)}>
              Apagar agente
            </ConfirmButton>
          )}
        </div>

        {dirty && (
          <div className="save-bar">
            <span>Alterações não salvas</span>
            <button type="button" className="button" disabled={busy} onClick={() => setDraft({})}>Descartar</button>
            <button type="button" className="button primary" disabled={busy || !form.name.trim()} onClick={() => void run(() => updateAgent(agent.id, { ...draft, name: form.name.trim() }), () => setDraft({}))}>
              {busy ? "Salvando…" : "Salvar"}
            </button>
          </div>
        )}
      </div>

      {ready === false ? (
        <aside className="playground">
          <div className="thread-empty side-empty">
            <p>Para conversar com o agente, salve a chave do Claude.</p>
            <button type="button" className="button" onClick={() => onNavigate("bot")}>Ir para Bot</button>
          </div>
        </aside>
      ) : (
        <AgentChat agent={{ name: form.name, tone: form.tone, instructions: form.instructions, model: form.model }} ready={ready === true} />
      )}
    </>
  );
}

function AgentChat({ agent, ready }: { agent: AgentDraft; ready: boolean }) {
  const [lines, setLines] = useState<TestLine[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const round = useRef(0);

  async function ask(content: string) {
    const turn = ++round.current;
    const next: TestLine[] = [...lines, { role: "user", content }];

    setLines(next);
    setBusy(true);
    setError("");

    try {
      const answer = await testAgent(next.filter((l) => l.content).map(({ role, content: text }) => ({ role, content: text })), agent);

      if (turn === round.current) setLines([...next, { role: "assistant", content: answer.message, note: answer.handoff ? `Passaria para você: ${answer.handoff_reason}` : undefined }]);
    } catch (err) {
      if (turn === round.current) {
        setLines(lines);
        setError(errorMessage(err, "Não foi possível responder."));
      }
    } finally {
      if (turn === round.current) setBusy(false);
    }
  }

  return (
    <TestChat
      title={`Conversar com ${agent.name || "o agente"}`}
      hint="Nada daqui vai para o WhatsApp."
      empty="Escreva como se fosse um cliente. Já vale o que está ao lado, mesmo sem salvar."
      lines={lines}
      busy={busy}
      error={error}
      ready={ready}
      onSend={(text) => void ask(text)}
      onReset={() => { round.current++; setLines([]); setBusy(false); setError(""); }}
    />
  );
}
