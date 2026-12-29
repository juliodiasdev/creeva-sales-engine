import { describe, expect, it } from "vitest";

import { flowProblems, hasWord, matchOption, pickFlow, runFlow } from "./engine";
import type { FlowGraph, FlowNode } from "./engine";
import { menuTemplate } from "./flows";

const node = (id: string, type: FlowNode["type"], data: FlowNode["data"] = {}): FlowNode => ({ id, type, x: 0, y: 0, data });
const options = [{ id: "a", label: "Preços" }, { id: "b", label: "Falar com alguém" }];

describe("motor dos fluxos", () => {
  it("palavras inteiras, sem acento nem caixa", () => {
    expect(hasWord("Olá, PREÇO?", "orçamento, preco")).toBe(true);
    expect(hasWord("coitado", "oi")).toBe(false);
    expect(hasWord("qualquer", " , ")).toBe(false);
  });

  it("opção pelo número ou pelo texto; ambíguo ou fora da lista não vale", () => {
    for (const t of ["1", "1.", "opção 1", "precos", "quero ver preços", "Oi\n1"]) expect(matchOption(options, t), t).toBe("a");
    for (const t of ["3", "não sei", "preços ou falar com alguém", "2026"]) expect(matchOption(options, t), t).toBeNull();
  });

  it("menu: repete uma vez e depois passa para você; com saída para outra resposta, segue", () => {
    const g = menuTemplate();
    const first = runFlow(g, null, "oi", "Ana");
    const again = runFlow(g, first.waiting, "sei lá", "Ana");

    expect(again.effects).toMatchObject([{ type: "say", text: expect.stringContaining("Não entendi") }]);
    expect(runFlow(g, again.waiting, "sei lá", "Ana")).toMatchObject({ effects: [{ type: "human" }], waiting: null });

    g.edges.push({ from: "menu", port: "other", to: "human" });
    expect(runFlow(g, first.waiting, "sei lá", "Ana").effects.map((e) => e.type)).toEqual(["say", "human"]);
  });

  it("condição, etiqueta e dado guardado na mensagem", () => {
    const g: FlowGraph = {
      nodes: [node("s", "start"), node("q", "ask", { text: "Seu bairro?", key: "Bairro" }), node("c", "condition", { words: "centro" }), node("t", "tag", { tag: "Perto" }), node("m", "message", { text: "{{ bairro }} fica perto, {{nome}}!" }), node("n", "message", { text: "Longe" })],
      edges: [{ from: "s", port: "out", to: "q" }, { from: "q", port: "out", to: "c" }, { from: "c", port: "yes", to: "t" }, { from: "t", port: "out", to: "m" }, { from: "c", port: "no", to: "n" }],
    };
    const { waiting } = runFlow(g, null, "oi", "Ana");

    expect(runFlow(g, waiting, "Centro", "Ana")).toEqual({ effects: [{ type: "note", key: "Bairro", value: "Centro" }, { type: "tag", tag: "Perto" }, { type: "say", text: "Centro fica perto, Ana!" }], waiting: null });
    expect(runFlow(g, waiting, "CPA", "Ana").effects[1]).toEqual({ type: "say", text: "Longe" });
  });

  it("círculo sem espera não roda para sempre; bloco apagado solta a pessoa", () => {
    const g: FlowGraph = { nodes: [node("s", "start"), node("t", "tag", { tag: "x" })], edges: [{ from: "s", port: "out", to: "t" }, { from: "t", port: "out", to: "t" }] };

    expect(runFlow(g, null, "oi", null).effects.at(-1)).toMatchObject({ type: "human" });
    expect(runFlow(g, { node: "sumiu", retried: false, vars: {} }, "oi", null)).toEqual({ effects: [], waiting: null });
  });

  it("qual fluxo começa, e o que falta para ligar", () => {
    const novo = { graph: menuTemplate() };
    const palavra = { graph: { nodes: [node("s", "start", { when: "WORDS", words: "promoção" })], edges: [] } as FlowGraph };

    expect(pickFlow([novo, palavra], "Tem promocao?", true)).toBe(palavra);
    expect(pickFlow([novo, palavra], "Oi", true)).toBe(novo);
    expect(pickFlow([novo, palavra], "Oi", false)).toBeNull();
    expect(flowProblems(novo.graph, [])).toEqual([]);
    expect(flowProblems(palavra.graph, [])).toHaveLength(1);
  });
});
