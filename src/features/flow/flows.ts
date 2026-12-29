import { getSupabase, unwrap } from "../../lib/store";

import { parseGraph } from "./engine";
import type { FlowGraph } from "./engine";

export interface Flow {
  id: number;
  name: string;
  active: number;
  graph: FlowGraph;
}

const COLUMNS = "id,name,active,graph";
const EMPTY: FlowGraph = { nodes: [{ id: "start", type: "start", x: 0, y: 0, data: { when: "NEW" } }], edges: [] };

const read = (row: Omit<Flow, "graph"> & { graph: string }): Flow => ({ ...row, graph: parseGraph(row.graph) ?? EMPTY });

export async function listFlows(onlyActive = false): Promise<Flow[]> {
  const query = getSupabase().from("chat_flows").select(COLUMNS);

  return (unwrap(await (onlyActive ? query.eq("active", 1) : query).order("id")) as (Omit<Flow, "graph"> & { graph: string })[]).map(read);
}

export async function createFlow(name: string, graph: FlowGraph): Promise<Flow> {
  return read(unwrap(await getSupabase().from("chat_flows").insert({ name, graph: JSON.stringify(graph) }).select(COLUMNS).single()) as Omit<Flow, "graph"> & { graph: string });
}

export async function updateFlow(id: number, changes: { name?: string; active?: number; graph?: FlowGraph }): Promise<void> {
  const { graph, ...rest } = changes;

  unwrap(await getSupabase().from("chat_flows").update({ ...rest, ...(graph ? { graph: JSON.stringify(graph) } : {}) }).eq("id", id));
}

export async function deleteFlow(id: number): Promise<void> {
  unwrap(await getSupabase().from("chat_flows").delete().eq("id", id));
}

/** Modelo para não começar do zero. */
export const menuTemplate = (): FlowGraph => ({
  nodes: [
    { id: "start", type: "start", x: 0, y: 140, data: { when: "NEW" } },
    { id: "menu", type: "menu", x: 320, y: 100, data: { text: "Olá, {{nome}}! Como posso ajudar?", options: [{ id: "a", label: "Conhecer os serviços" }, { id: "b", label: "Falar com uma pessoa" }] } },
    { id: "ask", type: "ask", x: 680, y: 0, data: { text: "Qual serviço você procura?", key: "Interesse" } },
    { id: "agent", type: "agent", x: 1020, y: 0, data: { agentId: null } },
    { id: "human", type: "human", x: 680, y: 260, data: { text: "Certo! Vou chamar uma pessoa da equipe." } },
  ],
  edges: [
    { from: "start", port: "out", to: "menu" },
    { from: "menu", port: "a", to: "ask" },
    { from: "menu", port: "b", to: "human" },
    { from: "ask", port: "out", to: "agent" },
  ],
});
export const emptyGraph = (): FlowGraph => structuredClone(EMPTY);
