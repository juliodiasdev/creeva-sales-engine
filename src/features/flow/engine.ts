import { fold } from "../chat/display";

/**
 * O motor dos fluxos. Não fala com banco nem com WhatsApp: recebe o fluxo, onde a pessoa está e o
 * que ela escreveu, e devolve o que fazer. O mesmo código roda no servidor e no teste da tela.
 */

export type NodeType = "start" | "message" | "menu" | "ask" | "condition" | "tag" | "agent" | "human";

export interface NodeData {
  /** start: NEW = conversa nova (nada enviado por nós em 24h); WORDS = mensagem com uma das palavras. */
  when?: "NEW" | "WORDS";
  /** start e condition: palavras separadas por vírgula. */
  words?: string;
  text?: string;
  options?: { id: string; label: string }[];
  /** ask: nome do dado guardado. */
  key?: string;
  tag?: string;
  agentId?: number | null;
}

export interface FlowNode {
  id: string;
  type: NodeType;
  x: number;
  y: number;
  data: NodeData;
}

/** port: "out"; no menu, o id da opção ou "other"; na condição, "yes" ou "no". */
export interface FlowEdge {
  from: string;
  port: string;
  to: string;
}

export interface FlowGraph {
  nodes: FlowNode[];
  edges: FlowEdge[];
}

/** A pessoa está parada num menu ou numa pergunta. */
export interface FlowState {
  flowId: number;
  node: string;
  retried: boolean;
  vars: Record<string, string>;
  at: string;
}

export type FlowEffect =
  | { type: "say"; text: string }
  | { type: "tag"; tag: string }
  | { type: "note"; key: string; value: string }
  | { type: "agent"; agentId: number | null }
  | { type: "human"; reason: string };

export interface FlowResult {
  effects: FlowEffect[];
  waiting: Pick<FlowState, "node" | "retried" | "vars"> | null;
}

const MAX_STEPS = 30;

export const wordList = (words: string | undefined): string[] => (words ?? "").split(",").map((w) => fold(w.trim())).filter(Boolean);

/** Palavra ou frase inteira, sem acento e sem caixa: "oi" não casa com "coitado". */
export function hasWord(text: string, words: string | undefined): boolean {
  const clean = ` ${fold(text).replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;

  return wordList(words).some((w) => {
    const word = w.replace(/[^\p{L}\p{N}]+/gu, " ").trim();

    return word !== "" && clean.includes(` ${word} `);
  });
}

export const fill = (text: string, vars: Record<string, string>): string =>
  text.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (_, key: string) => vars[fold(key)] ?? "").trim();

export const menuText = (data: NodeData): string =>
  [data.text?.trim(), (data.options ?? []).map((o, i) => `${i + 1}. ${o.label}`).join("\n")].filter(Boolean).join("\n\n");

/** Aceita o número da opção ou o texto dela. */
export function matchOption(options: { id: string; label: string }[], input: string): string | null {
  for (const text of [input, input.split("\n").pop() ?? ""]) {
    const number = text.trim().match(/^\D{0,10}?(\d{1,2})\W*$/);
    const chosen = number ? options[Number(number[1]) - 1] : undefined;

    if (chosen) return chosen.id;

    const exact = options.filter((o) => fold(o.label.trim()) === fold(text.trim()));
    const inside = exact.length > 0 ? exact : options.filter((o) => hasWord(text, o.label.replace(/,/g, " ")));

    if (inside.length === 1) return inside[0].id;
  }

  return null;
}

/** O fluxo que esta mensagem começa: palavra tem prioridade sobre conversa nova. */
export function pickFlow<T extends { graph: FlowGraph }>(flows: T[], text: string, isNew: boolean): T | null {
  const start = (f: T) => f.graph.nodes.find((n) => n.type === "start")?.data;

  return (
    flows.find((f) => start(f)?.when === "WORDS" && hasWord(text, start(f)?.words)) ??
    (isNew ? flows.find((f) => start(f) && start(f)!.when !== "WORDS") : undefined) ??
    null
  );
}

/** Anda pelo fluxo até precisar de resposta, passar para alguém ou acabar. */
export function runFlow(graph: FlowGraph, state: Pick<FlowState, "node" | "retried" | "vars"> | null, input: string, contactName: string | null): FlowResult {
  const effects: FlowEffect[] = [];
  const vars: Record<string, string> = { nome: contactName ?? "", ...state?.vars };
  const byId = (id: string | null) => graph.nodes.find((n) => n.id === id) ?? null;
  const follow = (from: FlowNode, port = "out") => byId(graph.edges.find((e) => e.from === from.id && e.port === port)?.to ?? null);
  const say = (text: string) => void (text && effects.push({ type: "say", text }));
  const waitAt = (node: FlowNode, retried = false): FlowResult => ({ effects, waiting: { node: node.id, retried, vars } });

  let node: FlowNode | null;

  if (state) {
    const at = byId(state.node);

    if (at?.type === "menu") {
      const chosen = matchOption(at.data.options ?? [], input);

      if (chosen) node = follow(at, chosen);
      else if (follow(at, "other")) node = follow(at, "other");
      else if (!state.retried) {
        say(`Não entendi. Responda com o número de uma das opções.\n\n${(at.data.options ?? []).map((o, i) => `${i + 1}. ${o.label}`).join("\n")}`);

        return waitAt(at, true);
      } else {
        effects.push({ type: "human", reason: "Não escolheu nenhuma opção do menu." });

        return { effects, waiting: null };
      }
    } else if (at?.type === "ask") {
      const key = at.data.key?.trim() || "resposta";
      const value = input.trim().slice(0, 300);

      vars[fold(key)] = value;
      effects.push({ type: "note", key, value });
      node = follow(at);
    } else {
      // O bloco foi apagado enquanto a pessoa estava nele.
      return { effects, waiting: null };
    }
  } else {
    const start = graph.nodes.find((n) => n.type === "start");

    node = start ? follow(start) : null;
  }

  for (let step = 0; node; step++) {
    if (step >= MAX_STEPS) {
      effects.push({ type: "human", reason: "O fluxo entrou em círculo." });
      break;
    }

    const data: NodeData = node.data;

    switch (node.type) {
      case "menu":
        say(fill(menuText(data), vars));

        return waitAt(node);
      case "ask":
        say(fill(data.text ?? "", vars));

        return waitAt(node);
      case "message":
        say(fill(data.text ?? "", vars));
        break;
      case "tag":
        if (data.tag?.trim()) effects.push({ type: "tag", tag: data.tag.trim().replace(/,/g, " ") });
        break;
      case "agent":
        effects.push({ type: "agent", agentId: data.agentId ?? null });

        return { effects, waiting: null };
      case "human":
        say(fill(data.text ?? "", vars));
        effects.push({ type: "human", reason: "O fluxo passou a conversa para você." });

        return { effects, waiting: null };
    }

    node = follow(node, node.type === "condition" ? (hasWord(input, data.words) ? "yes" : "no") : "out");
  }

  return { effects, waiting: null };
}

/** O que impede o fluxo de ser ligado, por bloco. */
export function flowProblems(graph: FlowGraph, agentIds: number[]): { node: string; problem: string }[] {
  const problems: { node: string; problem: string }[] = [];
  const reached = new Set<string>();
  const visit = (id: string) => {
    if (reached.has(id)) return;
    reached.add(id);
    for (const e of graph.edges) if (e.from === id) visit(e.to);
  };
  const start = graph.nodes.find((n) => n.type === "start");

  if (!start) return [{ node: "", problem: "Falta o bloco de início." }];
  visit(start.id);

  if (!graph.edges.some((e) => e.from === start.id)) problems.push({ node: start.id, problem: "Ligue o início ao primeiro bloco." });

  for (const n of graph.nodes) {
    // Bloco solto não atrapalha: ninguém chega nele.
    if (!reached.has(n.id)) continue;

    const add = (problem: string) => problems.push({ node: n.id, problem });
    const d = n.data;

    if ((n.type === "start" && d.when === "WORDS") || n.type === "condition") {
      if (wordList(d.words).length === 0) add("Escreva pelo menos uma palavra.");
    }
    if ((n.type === "message" || n.type === "menu" || n.type === "ask") && !d.text?.trim()) add("Escreva a mensagem.");
    if (n.type === "menu" && ((d.options ?? []).length === 0 || d.options!.some((o) => !o.label.trim()))) add("Preencha as opções.");
    if (n.type === "tag" && !d.tag?.trim()) add("Escreva a etiqueta.");
    if (n.type === "agent" && d.agentId != null && !agentIds.includes(d.agentId)) add("Este agente foi apagado. Escolha outro.");
  }

  return problems;
}

export function parseGraph(json: string): FlowGraph | null {
  try {
    const g = JSON.parse(json) as FlowGraph;

    return Array.isArray(g?.nodes) && Array.isArray(g?.edges) && g.nodes.every((n) => n?.id && n.type && n.data) ? g : null;
  } catch {
    return null;
  }
}
