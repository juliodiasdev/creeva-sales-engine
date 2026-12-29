import { useEffect, useMemo, useState } from "react";
import { ReactFlowProvider, useEdgesState, useNodesState, useReactFlow } from "@xyflow/react";
import type { Connection } from "@xyflow/react";
import { Plus, Trash2, Workflow, X } from "lucide-react";

import { ConfirmButton, ErrorText, Segmented, Switch, TestChat } from "../components/ui";
import type { TestLine } from "../components/ui";
import type { Agent } from "../features/bot/agents";
import { flowProblems, pickFlow, runFlow } from "../features/flow/engine";
import type { FlowGraph, FlowResult, NodeData, NodeType } from "../features/flow/engine";
import { BLOCKS, FlowCanvas, portsOf, toCanvas, toCanvasEdge, toGraph } from "../features/flow/FlowCanvas";
import type { CanvasNode } from "../features/flow/FlowCanvas";
import { createFlow, deleteFlow, emptyGraph, listFlows, menuTemplate, updateFlow } from "../features/flow/flows";
import type { Flow } from "../features/flow/flows";
import { errorMessage } from "../lib/format";
import type { ChatState } from "../useChat";

const newId = () => Math.random().toString(36).slice(2, 9);

export function FlowsPage({ chat }: { chat: ChatState }) {
  const [flows, setFlows] = useState<Flow[] | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [error, setError] = useState("");

  async function load(select?: number) {
    try {
      const list = await listFlows();

      setFlows(list);
      if (select !== undefined) setSelected(select);
      setError("");
    } catch (err) {
      setError(errorMessage(err, "Não foi possível abrir os fluxos."));
    }
  }

  useEffect(() => void load(), []);

  async function create(name: string, graph: FlowGraph) {
    try {
      await load((await createFlow(name, graph)).id);
    } catch (err) {
      setError(errorMessage(err, "Não foi possível criar o fluxo."));
    }
  }

  const current = flows?.find((f) => f.id === selected) ?? flows?.[0] ?? null;

  return (
    <div className="studio">
      <section className="list" aria-label="Fluxos">
        <header className="list-head">
          <h1>Fluxos</h1>
          <button type="button" className="icon-button" title="Novo fluxo" aria-label="Novo fluxo" onClick={() => void create("Novo fluxo", emptyGraph())}>
            <Plus size={20} strokeWidth={1.75} />
          </button>
        </header>
        <div className="list-body">
          {flows?.map((f) => (
            <button key={f.id} type="button" className="conversation" aria-current={f.id === current?.id} onClick={() => setSelected(f.id)}>
              <span className="avatar"><Workflow size={18} strokeWidth={1.75} aria-hidden="true" /></span>
              <span className="conversation-name">{f.name}</span>
              <span />
              <span className="conversation-preview">{f.active ? "Ligado" : "Rascunho"}</span>
            </button>
          ))}
        </div>
      </section>

      {current ? (
        <ReactFlowProvider key={current.id}>
          <FlowEditor flow={current} agents={chat.agents} onChanged={load} />
        </ReactFlowProvider>
      ) : (
        <div className="page">
          <ErrorText>{error}</ErrorText>
          {flows && (
            <>
              <header className="page-head"><h1>Monte o caminho da conversa</h1></header>
              <p className="hint">Blocos ligados decidem o que o bot diz e quem assume. Sem fluxo ligado, o agente padrão responde direto.</p>
              <div className="choices">
                <button type="button" className="choice" onClick={() => void create("Menu de atendimento", menuTemplate())}>
                  <strong>Menu de atendimento</strong>
                  <span>Duas opções, uma pergunta e um agente. Mude o que quiser.</span>
                </button>
                <button type="button" className="choice" onClick={() => void create("Novo fluxo", emptyGraph())}>
                  <strong>Em branco</strong>
                  <span>Só o bloco de início</span>
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function FlowEditor({ flow, agents, onChanged }: { flow: Flow; agents: Agent[]; onChanged: () => Promise<void> }) {
  const [name, setName] = useState(flow.name);
  const [nodes, setNodes, onNodesChange] = useNodesState<CanvasNode>(flow.graph.nodes.map(toCanvas));
  const [edges, setEdges, onEdgesChange] = useEdgesState(flow.graph.edges.map(toCanvasEdge));
  const [testing, setTesting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { screenToFlowPosition } = useReactFlow();

  const graph = useMemo(() => toGraph(nodes, edges), [nodes, edges]);
  const problems = useMemo(() => flowProblems(graph, agents.map((a) => a.id)), [graph, agents]);
  const saved = useMemo(() => JSON.stringify(toGraph(flow.graph.nodes.map(toCanvas), flow.graph.edges.map(toCanvasEdge))), [flow]);
  const dirty = name.trim() !== flow.name || JSON.stringify(graph) !== saved;
  const selected = nodes.filter((n) => n.selected);
  const current = selected.length === 1 ? selected[0] : null;

  const shown = useMemo(
    () => nodes.map((n) => ({
      ...n,
      data: {
        ...n.data,
        agentName: n.data.agentId ? (agents.find((a) => a.id === n.data.agentId)?.name ?? "Agente apagado") : undefined,
        problem: problems.find((p) => p.node === n.id)?.problem,
      },
    })),
    [nodes, agents, problems],
  );

  function add(kind: NodeType) {
    const id = newId();
    const from = current && portsOf(current.data.kind, current.data).find((p) => !edges.some((e) => e.source === current.id && e.sourceHandle === p.id));
    const box = document.querySelector(".flow-canvas")?.getBoundingClientRect();
    const center = box ? screenToFlowPosition({ x: box.left + box.width / 2 - 110, y: box.top + box.height / 2 - 40 }) : { x: 0, y: 0 };
    const position = current && from ? { x: current.position.x + 330, y: current.position.y } : center;

    // Não nasce em cima de outro bloco.
    while (nodes.some((n) => Math.abs(n.position.x - position.x) < 200 && Math.abs(n.position.y - position.y) < 110)) position.y += 130;

    const data: NodeData = kind === "menu" ? { text: "", options: [{ id: newId(), label: "" }, { id: newId(), label: "" }] } : kind === "agent" ? { agentId: null } : {};

    setNodes((all) => [...all.map((n) => ({ ...n, selected: false })), { ...toCanvas({ id, type: kind, ...position, data }), selected: true }]);
    if (current && from) setEdges((all) => [...all, toCanvasEdge({ from: current.id, port: from.id, to: id })]);
    setTesting(false);
  }

  // Cada saída leva a um bloco só: ligar de novo troca o destino.
  const connect = (c: Connection) =>
    setEdges((all) => [...all.filter((e) => !(e.source === c.source && e.sourceHandle === c.sourceHandle)), toCanvasEdge({ from: c.source, port: c.sourceHandle ?? "out", to: c.target })]);

  const change = (id: string, data: NodeData) => setNodes((all) => all.map((n) => (n.id === id ? { ...n, data: { ...n.data, ...data } } : n)));

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError("");

    try {
      await work();
      await onChanged();
    } catch (err) {
      setError(errorMessage(err, "Não foi possível salvar."));
    } finally {
      setBusy(false);
    }
  }

  const save = (active = flow.active) => run(() => updateFlow(flow.id, { name: name.trim() || flow.name, graph, active }));

  return (
    <div className="flow">
      <header className="flow-head">
        <input className="flow-name" aria-label="Nome do fluxo" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
        {problems.length > 0 && <span className="flow-problem">{problems[0].problem}</span>}
        <button type="button" className="button" aria-pressed={testing} onClick={() => setTesting((t) => !t)}>{testing ? "Fechar teste" : "Testar"}</button>
        {/* Fluxo ligado não pode ficar quebrado: com problema, só salva desligado. */}
        <button type="button" className="button primary" disabled={busy || !dirty} onClick={() => void save(problems.length > 0 ? 0 : flow.active)}>
          {busy ? "Salvando…" : dirty ? "Salvar" : "Salvo"}
        </button>
        <label className="flow-on">
          {flow.active ? "Ligado" : "Desligado"}
          <Switch checked={flow.active === 1} label="Fluxo ligado" disabled={busy || (flow.active === 0 && problems.length > 0)} onChange={(on) => void save(on ? 1 : 0)} />
        </label>
      </header>

      <div className="flow-tools" role="toolbar" aria-label="Adicionar bloco">
        {(Object.keys(BLOCKS) as NodeType[]).filter((k) => k !== "start").map((k) => {
          const { label, hint, icon: Icon } = BLOCKS[k];

          return (
            <button key={k} type="button" title={hint} onClick={() => add(k)}>
              <Icon size={15} strokeWidth={2} aria-hidden="true" />
              {label}
            </button>
          );
        })}
      </div>

      <div className="flow-body" data-side={testing || !!current}>
        <div className="flow-canvas">
          <FlowCanvas nodes={shown} edges={edges} onNodesChange={onNodesChange} onEdgesChange={onEdgesChange} onConnect={connect} />
          {error && <div className="flow-error"><ErrorText>{error}</ErrorText></div>}
          {!current && !testing && (
            <div className="flow-foot">
              <span>Clique num bloco para editar. Puxe da bolinha da direita até outro bloco para ligar.</span>
              <ConfirmButton question={`Apagar o fluxo ${flow.name}?`} confirmLabel="Apagar" disabled={busy} onConfirm={() => void run(() => deleteFlow(flow.id))}>Apagar fluxo</ConfirmButton>
            </div>
          )}
        </div>

        {testing ? (
          <FlowTest graph={graph} agents={agents} />
        ) : current ? (
          <BlockForm
            key={current.id}
            node={current}
            agents={agents}
            onChange={(data) => change(current.id, data)}
            onClose={() => setNodes((all) => all.map((n) => ({ ...n, selected: false })))}
            onDelete={() => {
              setNodes((all) => all.filter((n) => n.id !== current.id));
              setEdges((all) => all.filter((e) => e.source !== current.id && e.target !== current.id));
            }}
          />
        ) : null}
      </div>
    </div>
  );
}

function BlockForm({ node, agents, onChange, onClose, onDelete }: { node: CanvasNode; agents: Agent[]; onChange: (data: NodeData) => void; onClose: () => void; onDelete: () => void }) {
  const d = node.data;
  const { label, hint } = BLOCKS[d.kind];
  const options = d.options ?? [];

  return (
    <aside className="details" aria-label={`Editar ${label}`}>
      <button type="button" className="icon-button details-close" aria-label="Fechar" onClick={onClose}><X size={18} strokeWidth={1.75} /></button>
      <div>
        <h2>{label}</h2>
        <p className="hint">{hint}</p>
      </div>

      {d.kind === "start" && (
        <Segmented<"NEW" | "WORDS"> label="Quando começa" value={d.when ?? "NEW"} options={[{ id: "NEW", label: "Conversa nova" }, { id: "WORDS", label: "Palavra" }]} onChange={(when) => onChange({ when })} />
      )}
      {d.kind === "start" && d.when !== "WORDS" && <p className="hint">Quando a pessoa escreve e ninguém falou com ela nas últimas 24 horas.</p>}

      {(d.kind === "condition" || (d.kind === "start" && d.when === "WORDS")) && (
        <label className="field">
          <span>Palavras</span>
          <input value={d.words ?? ""} placeholder="preço, orçamento, quanto custa" onChange={(e) => onChange({ words: e.target.value })} />
          <small>Separe com vírgula. Basta uma aparecer na mensagem.</small>
        </label>
      )}

      {(d.kind === "message" || d.kind === "menu" || d.kind === "ask" || d.kind === "human") && (
        <label className="field">
          <span>{d.kind === "ask" ? "Pergunta" : "Mensagem"}</span>
          <textarea rows={5} maxLength={2000} value={d.text ?? ""} placeholder={d.kind === "human" ? "Opcional: avise que alguém vai continuar" : ""} onChange={(e) => onChange({ text: e.target.value })} />
          <small>{"{{nome}} vira o nome da pessoa."}</small>
        </label>
      )}

      {d.kind === "menu" && (
        <div className="field">
          <span>Opções</span>
          {options.map((o, i) => (
            <div key={o.id} className="row">
              <input value={o.label} maxLength={60} aria-label={`Opção ${i + 1}`} placeholder={`Opção ${i + 1}`} onChange={(e) => onChange({ options: options.map((x) => (x.id === o.id ? { ...x, label: e.target.value } : x)) })} />
              <button type="button" className="icon-button" aria-label={`Remover opção ${i + 1}`} disabled={options.length === 1} onClick={() => onChange({ options: options.filter((x) => x.id !== o.id) })}><X size={16} strokeWidth={1.75} /></button>
            </div>
          ))}
          {options.length < 9 && <button type="button" className="button small" onClick={() => onChange({ options: [...options, { id: newId(), label: "" }] })}>Adicionar opção</button>}
          <small>Cada opção tem a própria saída no bloco. Sem ligar Outra resposta, o bot repete o menu uma vez e depois passa para você.</small>
        </div>
      )}

      {d.kind === "ask" && (
        <label className="field">
          <span>Guardar como</span>
          <input value={d.key ?? ""} maxLength={30} placeholder="Bairro" onChange={(e) => onChange({ key: e.target.value })} />
          <small>Vai para as anotações do contato. Nos próximos blocos, use {`{{${d.key?.trim() || "resposta"}}}`}.</small>
        </label>
      )}

      {d.kind === "tag" && (
        <label className="field">
          <span>Etiqueta</span>
          <input value={d.tag ?? ""} maxLength={30} placeholder="Interessado" onChange={(e) => onChange({ tag: e.target.value })} />
        </label>
      )}

      {d.kind === "agent" && (
        <label className="field">
          <span>Quem assume</span>
          <select value={d.agentId ?? ""} onChange={(e) => onChange({ agentId: Number(e.target.value) || null })}>
            <option value="">Agente padrão</option>
            {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
          <small>Responde a última mensagem e continua com esta pessoa.</small>
        </label>
      )}

      {d.kind !== "start" && (
        <div className="details-foot">
          <button type="button" className="button danger" onClick={onDelete}><Trash2 size={15} strokeWidth={2} aria-hidden="true" />Apagar bloco</button>
        </div>
      )}
    </aside>
  );
}

/** Roda o mesmo motor do servidor, com o desenho que está na tela. */
function FlowTest({ graph, agents }: { graph: FlowGraph; agents: Agent[] }) {
  const [lines, setLines] = useState<TestLine[]>([]);
  const [waiting, setWaiting] = useState<FlowResult["waiting"]>(null);
  const [ended, setEnded] = useState(false);

  function send(text: string) {
    const next: TestLine[] = [...lines, { role: "user", content: text }];
    const note = (value: string) => next.push({ role: "assistant", content: "", note: value });

    if (!waiting && !pickFlow([{ graph }], text, true)) {
      note("Este fluxo não começa com essa mensagem. O agente padrão responderia.");
      setLines(next);

      return;
    }

    const result = runFlow(graph, waiting, text, "Maria");

    for (const e of result.effects) {
      if (e.type === "say") next.push({ role: "assistant", content: e.text });
      if (e.type === "tag") note(`Etiqueta: ${e.tag}`);
      if (e.type === "note") note(`Anotado: ${e.key}: ${e.value}`);
      if (e.type === "agent") note(`${agents.find((a) => a.id === e.agentId)?.name ?? "Agente padrão"} assume a conversa`);
      if (e.type === "human") note(`Passa para você: ${e.reason}`);
    }
    if (!result.waiting) note("Fim do fluxo");

    setLines(next);
    setWaiting(result.waiting);
    setEnded(!result.waiting);
  }

  return (
    <TestChat
      title="Testar o fluxo"
      hint="Nada daqui vai para o WhatsApp."
      empty="Escreva a primeira mensagem, como se fosse a Maria."
      lines={lines}
      ready={!ended}
      onSend={send}
      onReset={() => { setLines([]); setWaiting(null); setEnded(false); }}
    />
  );
}
