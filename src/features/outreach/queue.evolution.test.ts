import { beforeEach, describe, expect, it, vi } from "vitest";

import { createMigratedTestDb } from "../../test/testDb";

vi.mock("../../lib/supabase", async () => {
  const { testClient } = await import("../../test/testDb");
  return { getSupabase: () => testClient() };
});
vi.mock("../../lib/http", () => ({ httpFetch: vi.fn() }));

const check = vi.fn();
const sendText = vi.fn();
vi.mock("../evolution/evolution.client", () => ({
  evolutionCheckNumbers: (...a: unknown[]) => check(...a),
  evolutionSendText: (...a: unknown[]) => sendText(...a),
}));

import { getSupabase } from "../../lib/supabase";
import { listUnknownMessages, suppressUnknownMessage } from "../whatsapp/inbox.service";
import { importCompany } from "../companies/company.service";
import { saveChannelsRepository } from "../contacts/channels.repository";
import { suppressCompany } from "../compliance/suppression.service";
import { createProspect } from "../prospects/prospect.service";
import { completeTaskRepository } from "../tasks/task.repository";
import { setSetting } from "../settings/settings.service";
import { ensureServicesSeed } from "../services/services.service";
import { loadThread } from "../agent/conversation.service";
import { buildSendQueue, countSentToday, OPT_OUT_LINE } from "./queue.service";
import type { QueueItem } from "./queue.service";
import { evolutionNumber, runEvolutionBatch, sendQueueItemViaEvolution } from "./queue.evolution";
import type { BatchDeps, BatchProgress } from "./queue.evolution";

const NOW = new Date("2026-10-13T15:00:00Z"); // terça, 12h em Brasília

const deps = (over: Partial<BatchDeps> = {}): BatchDeps => ({
  sleep: vi.fn().mockResolvedValue(undefined),
  random: () => 0.5,
  now: () => NOW,
  ...over,
});

let phones = 0;

async function inQueue(name: string, whatsapp: string | null = `6599${String(1000000 + ++phones).slice(1)}`) {
  const id = (await importCompany({ name, city: "Cuiabá", segment: "Odontologia", ...(whatsapp ? { phone: whatsapp } : {}) }, "MANUAL")).id;

  if (whatsapp) {
    await saveChannelsRepository(id, [{ kind: "WHATSAPP", value: whatsapp.replace(/\D/g, ""), url: "x", label: "confirmado no site", source: "WEBSITE" }]);
  }

  await createProspect(id);

  return id;
}

const queue = async (): Promise<QueueItem[]> => (await buildSendQueue(NOW)).items;

beforeEach(async () => {
  await createMigratedTestDb();
  await ensureServicesSeed();
  check.mockReset().mockImplementation(async (numbers: string[]) => numbers.map((n) => ({ number: n, exists: true })));
  sendText.mockReset().mockResolvedValue({ id: "wamid-1" });
  await setSetting("whatsapp_provider", "EVOLUTION");
  phones = 0;
});

describe("número para a Evolution", () => {
  it("coloca o DDI 55 uma vez; link do WhatsApp Business não serve", () => {
    expect(evolutionNumber("65992250342")).toBe("5565992250342");
    expect(evolutionNumber("5565992250342")).toBe("5565992250342");
    expect(evolutionNumber("(65) 3333-1111")).toBe("556533331111");
    expect(evolutionNumber("msg/FB2KVATU7UPFH1")).toBeNull();
    expect(evolutionNumber("123")).toBeNull();
  });
});

describe("primeiro contato pela Evolution API", () => {
  it("confere se o número tem WhatsApp, envia com a opção de sair e registra no histórico e no funil", async () => {
    await inQueue("Clínica Sorriso", "(65) 99225-0342");
    const [item] = await queue();

    expect(await sendQueueItemViaEvolution(item, "Olá! Posso ajudar?", deps())).toEqual({ state: "SENT" });

    expect(check).toHaveBeenCalledWith(["5565992250342"]);

    const [to, text, delay] = sendText.mock.calls[0];
    expect(to).toBe("5565992250342");
    expect(text).toBe(`Olá! Posso ajudar?\n\n${OPT_OUT_LINE}`);
    expect(delay).toBeGreaterThanOrEqual(1500);

    expect(await countSentToday()).toBe(1);
    expect((await loadThread(item.companyId)).messages.map((m) => [m.direction, m.body])).toEqual([["OUT", text]]);
    expect((await queue())).toHaveLength(0); // saiu da fila
  });

  it("usa o número no formato que o WhatsApp devolveu (celular antigo sem o 9º dígito)", async () => {
    await inQueue("Clínica Antiga", "(65) 99225-0342");
    const [item] = await queue();
    check.mockResolvedValue([{ number: "556592250342", exists: true }]);

    await sendQueueItemViaEvolution(item, "Oi", deps());

    expect(sendText.mock.calls[0][0]).toBe("556592250342");
  });

  it("número sem WhatsApp ou link 'msg/': não envia e a tarefa continua na fila", async () => {
    await inQueue("Sem Zap", "(65) 99225-0342");
    const [item] = await queue();
    check.mockResolvedValue([{ number: "5565992250342", exists: false }]);

    expect(await sendQueueItemViaEvolution(item, "Oi", deps())).toEqual({ state: "SKIPPED", reason: "Este número não tem WhatsApp." });
    expect(sendText).not.toHaveBeenCalled();
    expect(await queue()).toHaveLength(1);

    const business = { ...item, whatsapp: { ...item.whatsapp, value: "msg/ABC123" } };
    expect(await sendQueueItemViaEvolution(business, "Oi", deps())).toMatchObject({ state: "SKIPPED" });
    expect(check).toHaveBeenCalledTimes(1);
  });

  it("barreiras antes de enviar: outro WhatsApp escolhido, lista de não contatar, horário e limite do dia", async () => {
    await inQueue("Clínica Barreira", "(65) 99225-0342");
    const [item] = await queue();

    await setSetting("whatsapp_provider", "META");
    await expect(sendQueueItemViaEvolution(item, "Oi", deps())).rejects.toThrow(/não é o WhatsApp escolhido/);
    await setSetting("whatsapp_provider", "EVOLUTION");

    await expect(sendQueueItemViaEvolution(item, "Oi", deps({ now: () => new Date("2026-10-18T15:00:00Z") }))).rejects.toThrow(/Fora do horário comercial/);

    await setSetting("daily_send_limit", "0");
    await expect(sendQueueItemViaEvolution(item, "Oi", deps())).rejects.toThrow(/Limite diário de 0/);
    await setSetting("daily_send_limit", "20");

    await suppressCompany(item.companyId, "pediu para parar");
    await expect(sendQueueItemViaEvolution(item, "Oi", deps())).rejects.toThrow(/pediu para não ser contatada/);

    expect(sendText).not.toHaveBeenCalled();
    expect(check).not.toHaveBeenCalled();
  });

  it("se o registro falhar depois do envio, o aviso diz que a mensagem FOI enviada", async () => {
    await inQueue("Clínica Registro", "(65) 99225-0342");
    const [item] = await queue();

    // a tarefa é fechada por outra janela enquanto a mensagem sai
    sendText.mockImplementation(async () => {
      await completeTaskRepository(item.taskId);

      return { id: "wamid-1" };
    });

    await expect(sendQueueItemViaEvolution(item, "Oi", deps())).rejects.toThrow(/FOI enviada, mas o registro falhou/);
    expect(sendText).toHaveBeenCalledTimes(1);
  });
});

describe("envio em lote", () => {
  const run = async (items: QueueItem[], d: BatchDeps, over: { shouldStop?: () => boolean; delaySeconds?: number } = {}) => {
    const log: BatchProgress[] = [];
    const result = await runEvolutionBatch(
      items.map((item) => ({ item, text: item.message })),
      { delaySeconds: over.delaySeconds ?? 10, onProgress: (p) => log.push(p), shouldStop: over.shouldStop ?? (() => false) },
      d,
    );

    return { result, log };
  };

  it("envia todos, espera entre eles (não depois do último) e mostra o andamento", async () => {
    for (const n of ["A", "B", "C"]) await inQueue(`Clínica ${n}`);
    const items = await queue();
    const d = deps();

    const { result, log } = await run(items, d);

    expect(result).toEqual({ sent: 3, skipped: 0, failed: 0, stoppedBecause: null });
    expect(sendText).toHaveBeenCalledTimes(3);
    // 2 intervalos de 10 s (aleatório 0,5 → fator 1,0) = 20 esperas de 1 s
    expect(d.sleep).toHaveBeenCalledTimes(20);
    expect(log.filter((p) => p.state === "SENT").map((p) => p.index)).toEqual([1, 2, 3]);
    expect(log.at(-1)).toMatchObject({ state: "SENT", index: 3, total: 3 });
    expect(log.find((p) => p.state === "WAITING")).toMatchObject({ waitSeconds: 10 });
  });

  it("o intervalo varia de 60% a 140% do informado", async () => {
    for (const n of ["A", "B"]) await inQueue(`Clínica ${n}`);
    const [low, high] = [deps({ random: () => 0 }), deps({ random: () => 1 })];

    await run(await queue(), low);
    expect(low.sleep).toHaveBeenCalledTimes(6); // 60% de 10 s

    sendText.mockClear();
    for (const n of ["C", "D"]) await inQueue(`Clínica ${n}`);
    await run(await queue(), high);
    expect(high.sleep).toHaveBeenCalledTimes(14); // 140% de 10 s
  });

  it("botão Parar: para antes da próxima mensagem", async () => {
    for (const n of ["A", "B", "C"]) await inQueue(`Clínica ${n}`);
    let stop = false;
    sendText.mockImplementation(async () => {
      stop = true;

      return { id: "x" };
    });

    const { result } = await run(await queue(), deps(), { shouldStop: () => stop });

    expect(result).toMatchObject({ sent: 1, stoppedBecause: "Você parou o envio." });
    expect(sendText).toHaveBeenCalledTimes(1);
  });

  it("3 falhas seguidas param o lote; uma falha isolada não", async () => {
    for (const n of ["A", "B", "C", "D"]) await inQueue(`Clínica ${n}`);
    sendText.mockRejectedValueOnce(new Error("Evolution fora do ar")).mockResolvedValue({ id: "ok" });

    const first = await run(await queue(), deps());
    expect(first.result).toMatchObject({ sent: 3, failed: 1, stoppedBecause: null });

    for (const n of ["E", "F", "G", "H"]) await inQueue(`Clínica ${n}`);
    sendText.mockReset().mockRejectedValue(new Error("Evolution fora do ar"));

    const second = await run(await queue(), deps());
    expect(second.result).toMatchObject({ sent: 0, failed: 3 });
    expect(second.result.stoppedBecause).toMatch(/3 falhas seguidas/);
    expect(sendText).toHaveBeenCalledTimes(3);
  });

  it("limite do dia e horário comercial param o lote inteiro (não adianta tentar as próximas)", async () => {
    for (const n of ["A", "B", "C"]) await inQueue(`Clínica ${n}`);
    await setSetting("daily_send_limit", "1");

    const { result } = await run(await queue(), deps());

    expect(result.sent).toBe(1);
    expect(result.stoppedBecause).toMatch(/Limite diário de 1/);
    expect(sendText).toHaveBeenCalledTimes(1);
  });

  it("empresa que pediu para parar e número sem WhatsApp são pulados; o lote segue", async () => {
    const a = await inQueue("Clínica A");
    await inQueue("Clínica B");
    await inQueue("Clínica C");
    const items = await queue();
    await suppressCompany(a, "pediu");
    check.mockImplementation(async (numbers: string[]) => numbers.map((n, i) => ({ number: n, exists: !items[1] || n !== evolutionNumber(items[1].whatsapp.value) })));

    const { result } = await run(items, deps());

    expect(result).toMatchObject({ sent: 1, skipped: 2, failed: 0, stoppedBecause: null });
  });
});

describe("nunca repetir nem insistir", () => {
  const event = (row: Record<string, unknown>) =>
    getSupabase().from("whatsapp_events").insert({ wamid: `w-${Math.random()}`, phone: "5565992250342", created_at: NOW.toISOString(), ...row });

  it("tarefa já concluída em outra janela: não envia de novo", async () => {
    await inQueue("Clínica", "(65) 99225-0342");
    const [item] = await queue();
    await sendQueueItemViaEvolution(item, "Oi", deps());

    expect(await sendQueueItemViaEvolution(item, "Oi", deps())).toMatchObject({ state: "SKIPPED", reason: expect.stringMatching(/já saiu da fila/) });
    expect(sendText).toHaveBeenCalledTimes(1);
  });

  it("já saiu mensagem para o número há pouco (mesmo gravado sem o 9): pula", async () => {
    await inQueue("Clínica", "(65) 99225-0342");
    const [item] = await queue();
    await event({ direction: "OUT", status: "sent", phone: "556592250342", body: "Oi", processed: 1 });

    expect(await sendQueueItemViaEvolution(item, "Oi", deps())).toMatchObject({ state: "SKIPPED", reason: expect.stringMatching(/24 horas/) });
    expect(sendText).not.toHaveBeenCalled();
  });

  it("um SAIR que chegou e ainda não foi importado vale antes do envio", async () => {
    await inQueue("Clínica", "(65) 99225-0342");
    const [item] = await queue();
    await event({ direction: "IN", status: "received", body: "SAIR", processed: 0 });

    await expect(sendQueueItemViaEvolution(item, "Oi", deps())).rejects.toThrow(/pediu para não ser contatada/);
    expect(sendText).not.toHaveBeenCalled();
  });

  it("dois lotes ao mesmo tempo: o segundo é recusado", async () => {
    await inQueue("A");
    await inQueue("B");
    const entries = (await queue()).map((item) => ({ item, text: "Oi" }));
    const options = { delaySeconds: 1, onProgress: () => undefined, shouldStop: () => false };
    const first = runEvolutionBatch(entries, options, deps());

    await expect(runEvolutionBatch(entries, options, deps())).rejects.toThrow(/em andamento/);
    expect((await first).sent).toBe(2);
  });

  it("envio sem confirmação (demorou demais): o lote para em vez de seguir ou repetir", async () => {
    await inQueue("A");
    await inQueue("B");
    sendText.mockRejectedValue(new Error("A Evolution API demorou demais: a mensagem PODE ter sido enviada."));

    const r = await runEvolutionBatch((await queue()).map((item) => ({ item, text: "Oi" })), { delaySeconds: 1, onProgress: () => undefined, shouldStop: () => false }, deps());

    expect(r.stoppedBecause).toMatch(/PODE ter sido enviada/);
    expect(sendText).toHaveBeenCalledTimes(1);
  });

  it("pedido de parar de número oculto: avisa em vez de sumir da lista sem suprimir", async () => {
    await event({ direction: "IN", status: "received", phone: null, body: "SAIR", processed: 2 });
    const [unknown] = await listUnknownMessages();

    await expect(suppressUnknownMessage(unknown.id)).rejects.toThrow(/não informou o número/);
    expect(await listUnknownMessages()).toHaveLength(1);
  });
});
