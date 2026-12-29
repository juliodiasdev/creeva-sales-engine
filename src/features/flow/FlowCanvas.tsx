import { useCallback, useMemo } from "react";
import { Background, BackgroundVariant, Controls, Handle, MarkerType, Position, ReactFlow } from "@xyflow/react";
import type { Connection, Edge, Node, NodeProps, OnEdgesChange, OnNodesChange } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { Bot, CircleHelp, GitBranch, Hand, ListOrdered, MessageSquare, Play, Tag } from "lucide-react";
import type { LucideIcon } from "lucide-react";

import type { FlowEdge, FlowGraph, FlowNode, NodeData, NodeType } from "./engine";

export const BLOCKS: Record<NodeType, { label: string; hint: string; icon: LucideIcon }> = {
  start: { label: "Início", hint: "Quando o fluxo começa", icon: Play },
  message: { label: "Mensagem", hint: "Envia um texto", icon: MessageSquare },
  menu: { label: "Menu", hint: "Opções numeradas", icon: ListOrdered },
  ask: { label: "Pergunta", hint: "Guarda a resposta", icon: CircleHelp },
  condition: { label: "Condição", hint: "Se a resposta tem uma palavra", icon: GitBranch },
  tag: { label: "Etiqueta", hint: "Marca o contato", icon: Tag },
  agent: { label: "Agente", hint: "Um agente assume", icon: Bot },
  human: { label: "Passar para você", hint: "O bot para nesta conversa", icon: Hand },
};

export type BlockData = NodeData & { kind: NodeType; agentName?: string; problem?: string } & Record<string, unknown>;
export type CanvasNode = Node<BlockData, "block">;

/** Saídas do bloco, na ordem em que aparecem. */
export function portsOf(kind: NodeType, data: NodeData): { id: string; label: string }[] {
  switch (kind) {
    case "menu": return [...(data.options ?? []).map((o, i) => ({ id: o.id, label: `${i + 1}. ${o.label || "Opção"}` })), { id: "other", label: "Outra resposta" }];
    case "condition": return [{ id: "yes", label: "Sim" }, { id: "no", label: "Não" }];
    case "agent":
    case "human": return [];
    default: return [{ id: "out", label: "" }];
  }
}

function summary(d: BlockData): string {
  switch (d.kind) {
    case "start": return d.when === "WORDS" ? `Mensagem com: ${d.words || "…"}` : "Conversa nova";
    case "condition": return `Tem: ${d.words || "…"}`;
    case "tag": return d.tag || "Escreva a etiqueta";
    case "agent": return d.agentName ?? "Agente padrão";
    default: return d.text || (d.kind === "human" ? "Sem mensagem" : "Escreva a mensagem");
  }
}

function Block({ data, selected }: NodeProps<CanvasNode>) {
  const { label, icon: Icon } = BLOCKS[data.kind];
  const ports = portsOf(data.kind, data);
  const single = ports.length === 1 && !ports[0].label;

  return (
    <div className="block" data-kind={data.kind} data-selected={selected} data-problem={!!data.problem} title={data.problem}>
      {data.kind !== "start" && <Handle type="target" position={Position.Left} />}
      <strong><Icon size={15} strokeWidth={2} aria-hidden="true" />{label}</strong>
      <p>{summary(data)}</p>
      {single && <Handle type="source" id="out" position={Position.Right} />}
      {!single && ports.map((p) => (
        <span key={p.id} className="block-port">
          {p.label}
          <Handle type="source" id={p.id} position={Position.Right} />
        </span>
      ))}
    </div>
  );
}

const NODE_TYPES = { block: Block };

export const toCanvas = (n: FlowNode): CanvasNode => ({
  id: n.id,
  type: "block",
  position: { x: n.x, y: n.y },
  deletable: n.type !== "start",
  data: { ...n.data, kind: n.type },
});

export const toCanvasEdge = (e: FlowEdge): Edge => ({ id: `${e.from}:${e.port}`, source: e.from, sourceHandle: e.port, target: e.to });

/** Do desenho para o que é salvo. Ligação de uma opção que não existe mais é descartada. */
export function toGraph(nodes: CanvasNode[], edges: Edge[]): FlowGraph {
  const ports = new Map(nodes.map((n) => [n.id, portsOf(n.data.kind, n.data).map((p) => p.id)]));

  return {
    nodes: nodes.map((n) => {
      const { kind, agentName: _name, problem: _problem, ...data } = n.data;

      return { id: n.id, type: kind, x: Math.round(n.position.x), y: Math.round(n.position.y), data: data as NodeData };
    }),
    edges: edges
      .filter((e) => ports.has(e.target) && ports.get(e.source)?.includes(e.sourceHandle ?? "out"))
      .map((e) => ({ from: e.source, port: e.sourceHandle ?? "out", to: e.target })),
  };
}

interface Props {
  nodes: CanvasNode[];
  edges: Edge[];
  onNodesChange: OnNodesChange<CanvasNode>;
  onEdgesChange: OnEdgesChange;
  onConnect: (c: Connection) => void;
}

export function FlowCanvas({ nodes, edges, onNodesChange, onEdgesChange, onConnect }: Props) {
  const valid = useCallback((c: Connection | Edge) => c.source !== c.target, []);
  const edgeOptions = useMemo(() => ({ markerEnd: { type: MarkerType.ArrowClosed } }), []);

  return (
    <ReactFlow
      nodes={nodes}
      edges={edges}
      nodeTypes={NODE_TYPES}
      onNodesChange={onNodesChange}
      onEdgesChange={onEdgesChange}
      onConnect={onConnect}
      isValidConnection={valid}
      defaultEdgeOptions={edgeOptions}
      deleteKeyCode={["Backspace", "Delete"]}
      fitView
      fitViewOptions={{ maxZoom: 1, padding: "48px" }}
      minZoom={0.3}
      maxZoom={1.5}
      proOptions={{ hideAttribution: false }}
    >
      <Background variant={BackgroundVariant.Dots} gap={22} size={1.2} />
      <Controls showInteractive={false} position="bottom-left" />
    </ReactFlow>
  );
}
