import { describe, expect, it, vi } from "vitest";

import {
  EvolutionError,
  checkNumbers,
  connectInstance,
  createInstance,
  describeEvolutionError,
  getConnectionState,
  sendText,
  setWebhook,
  typingDelayMs,
} from "./evolution.api";
import type { EvolutionConfig } from "./evolution.api";
import { parseEvolutionPayload } from "./evolution.webhook";

const cfg: EvolutionConfig = { baseUrl: "https://evo.example.com/", apiKey: "KEY", instance: "creava" };

const res = (status: number, body: unknown = {}) =>
  ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;

const calls = (f: ReturnType<typeof vi.fn>) =>
  f.mock.calls.map(([url, init]) => ({ url: url as string, init: init as RequestInit, body: init?.body ? JSON.parse(String(init.body)) : undefined }));

describe("Evolution API: cliente", () => {
  it("manda a apikey e junta o endereço sem barra duplicada", async () => {
    const f = vi.fn().mockResolvedValue(res(200, { instance: { instanceName: "creava", state: "open" } }));

    expect(await getConnectionState(cfg, f)).toBe("open");

    const [c] = calls(f);
    expect(c.url).toBe("https://evo.example.com/instance/connectionState/creava");
    expect((c.init.headers as Record<string, string>).apikey).toBe("KEY");

    f.mockResolvedValue(res(200, { instance: { state: "algo-novo" } }));
    expect(await getConnectionState(cfg, f)).toBe("unknown");
  });

  it("QR Code: aceita data URI pronta ou base64 puro", async () => {
    const f = vi.fn().mockResolvedValueOnce(res(200, { base64: "data:image/png;base64,AAA", pairingCode: null, count: 1 }));

    expect(await connectInstance(cfg, f)).toEqual({ qr: "data:image/png;base64,AAA", pairingCode: null });

    f.mockResolvedValueOnce(res(200, { base64: "BBB", pairingCode: "ABCD-1234" }));
    expect(await connectInstance(cfg, f)).toEqual({ qr: "data:image/png;base64,BBB", pairingCode: "ABCD-1234" });
  });

  it("envio: leva o texto nos dois formatos (text e textMessage.text), com atraso de 'digitando'", async () => {
    const f = vi.fn().mockResolvedValue(res(201, { key: { id: "3EB0ABC" }, status: "PENDING" }));

    const out = await sendText(cfg, "+55 (65) 99225-0342", "Olá!", { delayMs: 2000 }, f);

    expect(out).toEqual({ id: "3EB0ABC" });
    expect(calls(f)[0].url).toBe("https://evo.example.com/message/sendText/creava");
    expect(calls(f)[0].body).toEqual({ number: "5565992250342", delay: 2000, linkPreview: false, text: "Olá!", textMessage: { text: "Olá!" } });
  });

  it("envio: se a API recusa o formato (400), tenta cada formato sozinho e para no que funciona", async () => {
    const f = vi.fn().mockResolvedValueOnce(res(400, { message: "textMessage invalid" })).mockResolvedValueOnce(res(200, { key: { id: "X1" } }));

    expect(await sendText(cfg, "5565992250342", "Oi", {}, f)).toEqual({ id: "X1" });
    expect(calls(f)).toHaveLength(2);
    expect(calls(f)[1].body).toEqual({ number: "5565992250342", delay: 1500, linkPreview: false, text: "Oi" });
  });

  it("envio sem resposta a tempo: avisa que PODE ter saído e não tenta outro formato", async () => {
    vi.useFakeTimers();

    try {
      const f = vi.fn((_u: string, init: RequestInit) => new Promise((_r, reject) => init.signal!.addEventListener("abort", () => reject(new Error("aborted")))));
      const sent = expect(sendText(cfg, "5565992250342", "Oi", {}, f as never)).rejects.toThrow(/PODE ter sido enviada/);

      await vi.advanceTimersByTimeAsync(30_000);
      await sent;
      expect(f).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("envio: versão que não devolve o ID da mensagem não quebra", async () => {
    const f = vi.fn().mockResolvedValue(res(200, { status: "PENDING" }));

    expect(await sendText(cfg, "5565992250342", "Oi", {}, f)).toEqual({ id: null });
  });

  it("envio: número ou texto inválidos nem chegam à API", async () => {
    const f = vi.fn();

    await expect(sendText(cfg, "123", "Oi", {}, f)).rejects.toThrow(/Número de destino inválido/);
    await expect(sendText(cfg, "5565992250342", "   ", {}, f)).rejects.toThrow(/não pode ficar vazia/);
    expect(f).not.toHaveBeenCalled();
  });

  it("webhook: segredo só no cabeçalho, nunca na URL; tenta o formato antigo (dentro de 'webhook') se der 400", async () => {
    const f = vi.fn().mockResolvedValueOnce(res(400, { message: "invalid" })).mockResolvedValueOnce(res(200, { success: true }));

    await setWebhook(cfg, { url: "https://x.supabase.co/functions/v1/evolution-webhook", secret: "s3 cret" }, f);

    const [first, second] = calls(f);
    expect(first.url).toBe("https://evo.example.com/webhook/set/creava");
    expect(first.body.url).toBe("https://x.supabase.co/functions/v1/evolution-webhook");
    expect(first.body.headers).toEqual({ "x-webhook-secret": "s3 cret" });
    expect(first.body.events).toEqual(expect.arrayContaining(["MESSAGES_UPSERT", "SEND_MESSAGE"]));
    expect(second.body.webhook.url).toBe(first.body.url);
  });

  it("criar instância já com o webhook configurado", async () => {
    const f = vi.fn().mockResolvedValue(res(201, {}));

    await createInstance(cfg, { url: "https://x/f", secret: "S" }, f);

    expect(calls(f)[0].body).toMatchObject({ instanceName: "creava", integration: "WHATSAPP-BAILEYS", qrcode: true, webhook: { enabled: true, headers: { "x-webhook-secret": "S" } } });
  });

  it("contato com número oculto: envia para o identificador inteiro", async () => {
    const f = vi.fn().mockResolvedValue(res(200, { key: { id: "X" } }));

    await sendText(cfg, "9988@lid", "Oi", {}, f);
    expect(calls(f)[0].body.number).toBe("9988@lid");
  });

  it("checar números: devolve o número no formato do WhatsApp (com ou sem o 9)", async () => {
    const f = vi.fn().mockResolvedValue(res(200, [{ number: "556592250342", exists: true }, { number: "5511900000000", exists: false }]));

    expect(await checkNumbers(cfg, ["5565992250342", "5511900000000"], f)).toEqual([
      { number: "556592250342", exists: true },
      { number: "5511900000000", exists: false },
    ]);
  });

  it("erros em português: chave, instância inexistente, licença e rede", async () => {
    expect(describeEvolutionError(401, {})).toMatch(/recusou a chave/);
    expect(describeEvolutionError(404, { response: { message: ["The \"creava\" instance does not exist"] } })).toMatch(/instância não existe/);
    expect(describeEvolutionError(503, { code: "LICENSE_REQUIRED", register_url: "x" })).toMatch(/ativação de licença/);
    expect(describeEvolutionError(403, { response: { message: ['This name "creava" is already in use.'] } })).toMatch(/já existe/);
    expect(describeEvolutionError(500, { message: "boom" })).toMatch(/falhou \(500\): boom/);

    const license = vi.fn().mockResolvedValue(res(503, { code: "LICENSE_REQUIRED" }));
    await expect(getConnectionState(cfg, license)).rejects.toMatchObject({ code: "LICENSE_REQUIRED", status: 503 });

    const down = vi.fn().mockRejectedValue(new Error("ECONNREFUSED"));
    await expect(getConnectionState(cfg, down)).rejects.toThrow(/Não foi possível falar com a Evolution API \(ECONNREFUSED\)/);

    await expect(getConnectionState({ ...cfg, apiKey: "" }, vi.fn())).rejects.toBeInstanceOf(EvolutionError);
  });

  it("atraso de digitação proporcional ao texto, entre 1,5 s e 7 s", () => {
    expect(typingDelayMs("oi")).toBe(1500);
    expect(typingDelayMs("x".repeat(100))).toBe(3500);
    expect(typingDelayMs("x".repeat(1000))).toBe(7000);
  });
});

const upsert = (message: Record<string, unknown>, key: Record<string, unknown> = {}, extra: Record<string, unknown> = {}, event = "messages.upsert") => ({
  event,
  instance: "creava",
  data: { key: { remoteJid: "5565992250342@s.whatsapp.net", fromMe: false, id: "ID1", ...key }, pushName: "Maria", message, messageTimestamp: 1_760_000_000, ...extra },
});

describe("Evolution API: leitura do webhook", () => {
  it("texto simples e texto longo (extendedTextMessage)", () => {
    const [a] = parseEvolutionPayload(upsert({ conversation: "Oi!" }));

    expect(a).toMatchObject({ kind: "IN", wamid: "ID1", phone: "5565992250342", name: "Maria", body: "Oi!", media: null, status: "received" });
    expect(a.eventAt).toBe(new Date(1_760_000_000 * 1000).toISOString());

    expect(parseEvolutionPayload(upsert({ extendedTextMessage: { text: "Veja https://x.com" } }))[0].body).toBe("Veja https://x.com");
  });

  it("aceita o nome do evento nos dois formatos e a mensagem dentro de uma lista", () => {
    const body = upsert({ conversation: "A" }).data;

    expect(parseEvolutionPayload({ event: "MESSAGES_UPSERT", instance: "creava", data: body })).toHaveLength(1);
    expect(parseEvolutionPayload({ event: "messages.upsert", data: { messages: [body, { ...body, key: { ...body.key, id: "ID2" } }] } })).toHaveLength(2);
    expect(parseEvolutionPayload({ event: "messages.upsert", data: [body] })).toHaveLength(1);
  });

  it("mídia vira a legenda ou o nome do tipo", () => {
    const m = (message: Record<string, unknown>) => parseEvolutionPayload(upsert(message))[0];

    expect(m({ audioMessage: { seconds: 5 } })).toMatchObject({ media: "audio", body: "Áudio" });
    expect(m({ imageMessage: { caption: "meu carro" } })).toMatchObject({ media: "image", body: "meu carro" });
    expect(m({ videoMessage: {} })).toMatchObject({ media: "video", body: "Vídeo" });
    expect(m({ documentMessage: { caption: "orçamento" } })).toMatchObject({ media: "document", body: "orçamento" });
    expect(m({ stickerMessage: {} })).toMatchObject({ media: "sticker" });
    expect(m({ locationMessage: {} })).toMatchObject({ media: "location" });
    expect(m({ buttonsResponseMessage: { selectedDisplayText: "Sim" } })).toMatchObject({ body: "Sim", media: null });
  });

  it("ignora grupos, status, canais, reações e mensagens de sistema", () => {
    const body = { conversation: "oi" };

    expect(parseEvolutionPayload(upsert(body, { remoteJid: "120363@g.us" }))).toEqual([]);
    expect(parseEvolutionPayload(upsert(body, { remoteJid: "status@broadcast" }))).toEqual([]);
    expect(parseEvolutionPayload(upsert(body, { remoteJid: "123@newsletter" }))).toEqual([]);
    expect(parseEvolutionPayload(upsert({ reactionMessage: { text: "👍" } }))).toEqual([]);
    expect(parseEvolutionPayload(upsert({ protocolMessage: { type: 0 } }))).toEqual([]);
    expect(parseEvolutionPayload(upsert({ conversation: "x" }, { id: undefined }))).toEqual([]);
    expect(parseEvolutionPayload({ event: "connection.update", data: { state: "open" } })).toEqual([]);
    expect(parseEvolutionPayload("lixo")).toEqual([]);
    expect(parseEvolutionPayload(null)).toEqual([]);
  });

  it("número escondido (@lid): usa o alternativo quando a Evolution informa; sem ele, guarda o identificador", () => {
    const withAlt = parseEvolutionPayload(upsert({ conversation: "oi" }, { remoteJid: "9988@lid", remoteJidAlt: "5565992250342@s.whatsapp.net" }));
    expect(withAlt[0].phone).toBe("5565992250342");

    // `sender` é o número da própria instância: usá-lo atribuiria a mensagem (e um "pare") a você mesmo
    const bySender = parseEvolutionPayload({ ...upsert({ conversation: "oi" }, { remoteJid: "9988@lid" }), sender: "5565992250342@s.whatsapp.net" });
    expect(bySender[0].phone).toBe("9988@lid");

    const hidden = parseEvolutionPayload(upsert({ conversation: "oi" }, { remoteJid: "9988@lid" }));
    expect(hidden[0].phone).toBe("9988@lid");
  });

  it("JID com sufixo de dispositivo (:12) e c.us viram o número", () => {
    expect(parseEvolutionPayload(upsert({ conversation: "oi" }, { remoteJid: "5565992250342:12@s.whatsapp.net" }))[0].phone).toBe("5565992250342");
    expect(parseEvolutionPayload(upsert({ conversation: "oi" }, { remoteJid: "5565992250342@c.us" }))[0].phone).toBe("5565992250342");
  });

  it("mensagem sua pelo celular (fromMe) e envio pela API são tipos diferentes", () => {
    const human = parseEvolutionPayload(upsert({ conversation: "Oi, aqui é o Júlio" }, { fromMe: true }))[0];
    expect(human).toMatchObject({ kind: "OUT_HUMAN", status: "sent", name: null });

    const api = parseEvolutionPayload(upsert({ conversation: "Olá" }, { fromMe: true }, {}, "send.message"))[0];
    expect(api).toMatchObject({ kind: "OUT_API", status: "sent" });
  });

  it("ignora eventos de outra instância do mesmo servidor", () => {
    expect(parseEvolutionPayload(upsert({ conversation: "oi" }), { instances: ["outra"] })).toEqual([]);
    expect(parseEvolutionPayload(upsert({ conversation: "oi" }), { instances: ["creava"] })).toHaveLength(1);
  });

  it("confirmações de entrega e leitura (messages.update)", () => {
    const events = parseEvolutionPayload({
      event: "messages.update",
      instance: "creava",
      data: { keyId: "ID9", remoteJid: "5565992250342@s.whatsapp.net", status: "DELIVERY_ACK", fromMe: true },
    });

    expect(events).toEqual([expect.objectContaining({ kind: "STATUS", wamid: "ID9", phone: "5565992250342", status: "delivered" })]);

    const read = parseEvolutionPayload({ event: "MESSAGES_UPDATE", data: [{ keyId: "ID9", remoteJid: "5565992250342@s.whatsapp.net", status: "READ" }, { keyId: "ID8", remoteJid: "5565992250342@s.whatsapp.net", status: "ERROR" }] });
    expect(read.map((e) => e.status)).toEqual(["read", "failed"]);
  });

  it("timestamp como objeto (Long) também funciona", () => {
    const [e] = parseEvolutionPayload(upsert({ conversation: "oi" }, {}, { messageTimestamp: { low: 1_760_000_000, high: 0 } }));

    expect(e.eventAt).toBe(new Date(1_760_000_000 * 1000).toISOString());
  });
});
