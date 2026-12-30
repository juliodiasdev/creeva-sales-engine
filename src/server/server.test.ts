import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createTestDb } from "../test/testDb";

vi.mock("../lib/supabase", async () => {
  const { testClient } = await import("../test/testDb");

  return { getSupabase: () => testClient() };
});

import { AUDIO_NOTE, OPT_OUT_CONFIRMATION, toTurns, withinHours } from "../features/bot/bot.service";
import type { BotDeps } from "../features/bot/bot.service";
import { loadBotSettings, saveBotSettings } from "../features/bot/bot.settings";
import { createAgent } from "../features/bot/agents";
import { isOptOut } from "../features/bot/optout";
import { createFlow, menuTemplate, updateFlow } from "../features/flow/flows";
import { claudeClient } from "../features/ai/anthropic.client";
import { activateChannel, loadChannels, setNextChannel } from "../features/chat/channel";
import { listContacts } from "../features/chat/chat.queries";
import { ensureContact, insertMessage, lastMessages, updateContact } from "../features/chat/chat.repository";

import { handleSendRequest } from "./evolutionSend.handler";
import { handleWebhookRequest, safeEqual } from "./evolutionWebhook.handler";
import { readSecret, writeSecret } from "./secrets";

const PHONE = "5565992250342";
const now = () => new Date();

const event = (id: string, message: object, key: object = {}, extra: object = {}) => ({
  event: "messages.upsert",
  instance: "creava",
  data: {
    key: { remoteJid: `${PHONE}@s.whatsapp.net`, fromMe: false, id, ...key },
    pushName: "Maria",
    message,
    messageTimestamp: Math.floor(Date.now() / 1000),
    ...extra,
  },
});

let db: DatabaseSync;
const send = vi.fn();
const claude = vi.fn();
const answer = (message: string, handoff = false, handoff_reason = "") => ({ message, handoff, handoff_reason });
const contact = () => db.prepare("SELECT * FROM chat_contacts ORDER BY id LIMIT 1").get() as any;
const messages = () => db.prepare("SELECT * FROM chat_messages ORDER BY id").all() as any[];

beforeEach(async () => {
  db = createTestDb();
  send.mockReset().mockImplementation(async () => ({ id: `out-${send.mock.calls.length}` }));
  claude.mockReset().mockResolvedValue(answer("Olá! Como posso ajudar?"));
});

describe("webhook", () => {
  let pending: Promise<unknown>[];
  let sleep: BotDeps["sleep"];
  let owner: string | null;

  const post = async (payload: unknown, opts: { secret?: string; query?: string; raw?: string } = {}) => {
    const res = await handleWebhookRequest(
      new Request(`https://x.supabase.co/functions/v1/evolution-webhook${opts.query ?? ""}`, {
        method: "POST",
        headers: opts.query ? {} : { "x-webhook-secret": opts.secret ?? "segredo" },
        body: opts.raw ?? JSON.stringify(payload),
      }),
      { secret: "segredo", instance: "creava" },
      { deps: { claude, send, sleep: (ms) => sleep(ms), now, debounceMs: 1 }, owner: async () => owner, background: (p) => void pending.push(p) },
    );

    await Promise.all(pending);

    return res;
  };

  const say = (id: string, text: string, key: object = {}) => post(event(id, { conversation: text }, key));

  beforeEach(async () => {
    pending = [];
    owner = "5565911112222";
    sleep = async () => undefined;
    await saveBotSettings({ enabled: true, audience: "ALL", disclosure: false });
  });

  it("só aceita quem tem o segredo; o gerado pelo servidor substitui o inicial", async () => {
    expect((await post({}, { secret: "errado" })).status).toBe(401);
    expect((await post({}, { query: "?secret=segredo" })).status).toBe(200);
    expect((await post({}, { raw: "{" })).status).toBe(400);

    await writeSecret("evolution_webhook_secret", "novo");
    expect((await post({})).status).toBe(401);
    expect((await post({}, { secret: "novo" })).status).toBe(200);
    expect(safeEqual("abc", "abd")).toBe(false);
  });

  it("qualquer pessoa que escreve vira contato, e o bot responde", async () => {
    await say("A", "Oi, tudo bem?");

    expect(contact()).toMatchObject({ phone: PHONE, name: "Maria", last_message: "Olá! Como posso ajudar?", last_direction: "OUT" });
    expect(messages().map((m) => [m.author, m.status, m.wamid, m.seen])).toEqual([
      ["CONTACT", "received", "A", 0],
      ["BOT", "sent", "out-1", 1],
    ]);
    expect(send).toHaveBeenCalledWith(PHONE, "Olá! Como posso ajudar?", expect.any(Number), "creava");
  });

  it("entrega repetida não duplica nem responde de novo; com e sem o 9 é a mesma pessoa", async () => {
    await say("A", "Oi");
    await say("A", "Oi");
    expect(claude).toHaveBeenCalledTimes(1);

    await say("B", "Outra", { remoteJid: "556592250342@s.whatsapp.net" });
    expect(db.prepare("SELECT count(*) n FROM chat_contacts").get()).toEqual({ n: 1 });
    // Envia para o número do jeito que o WhatsApp usa.
    expect(send.mock.calls[1][0]).toBe("556592250342");
  });

  it("bot desligado, contato não liberado ou em Nunca: guarda e fica quieto", async () => {
    await saveBotSettings({ enabled: false });
    await say("A", "Oi");
    await saveBotSettings({ enabled: true, audience: "SELECTED" });
    await say("B", "Oi?");
    await saveBotSettings({ audience: "ALL" });
    await updateContact(contact().id, { bot_mode: "OFF" });
    await say("C", "Alguém?");

    expect(messages()).toHaveLength(3);
    expect(send).not.toHaveBeenCalled();

    await saveBotSettings({ audience: "SELECTED" });
    await updateContact(contact().id, { bot_mode: "ON" });
    await say("D", "Oi!");
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("mensagens seguidas geram uma resposta só, com tudo junto", async () => {
    let release = () => undefined as void;

    sleep = () => new Promise<void>((r) => { release = r as () => void; });

    const first = say("A", "Oi");
    await new Promise((r) => setTimeout(r, 20));

    const releaseFirst = release;
    sleep = async () => undefined;
    pending = [];
    await say("B", "Quanto custa?");
    releaseFirst();
    await first;

    expect(claude).toHaveBeenCalledTimes(1);
    expect(claude.mock.calls[0][0].turns).toEqual([{ role: "user", content: "Oi\nQuanto custa?" }]);
  });

  it("passa para você quando o Claude pede, falha ou responde fora do formato; e silencia depois", async () => {
    claude.mockResolvedValueOnce(answer("Vou chamar alguém da equipe.", true, "Quer negociar o preço."));
    await say("A", "Faz por menos?");
    expect(contact().handoff_reason).toBe("Quer negociar o preço.");
    expect(send).toHaveBeenCalledTimes(1);

    await say("B", "Oi?");
    expect(claude).toHaveBeenCalledTimes(1);

    await updateContact(contact().id, { handoff_reason: null });
    claude.mockRejectedValueOnce(new Error("sem crédito"));
    await say("C", "Oi");
    expect(contact().handoff_reason).toMatch(/sem crédito/);

    await updateContact(contact().id, { handoff_reason: null });
    claude.mockResolvedValueOnce({ texto: "x" });
    await say("D", "Oi");
    expect(contact().handoff_reason).toMatch(/fora do formato/);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("se você assume enquanto o Claude escreve, a resposta dele não sai", async () => {
    claude.mockImplementationOnce(async () => {
      await updateContact(contact().id, { handoff_reason: "Você assumiu a conversa." });

      return answer("Resposta do bot");
    });
    await say("A", "Oi");

    expect(send).not.toHaveBeenCalled();
    expect(messages()).toHaveLength(1);
  });

  it("falha no envio: marca como não enviada e passa para você", async () => {
    send.mockRejectedValueOnce(new Error("fora do ar"));
    await say("A", "Oi");

    expect(messages()[1].status).toBe("failed");
    expect(contact().handoff_reason).toMatch(/fora do ar/);
  });

  it("pedido de parar: confirma uma vez, bloqueia e vale mesmo com o bot desligado", async () => {
    await say("A", "Pare, por favor");
    expect(contact().opted_out).toBe(1);
    expect(send.mock.calls.map((c) => c[1])).toEqual([OPT_OUT_CONFIRMATION]);

    await say("B", "Pare");
    expect(send).toHaveBeenCalledTimes(1);

    await saveBotSettings({ enabled: false });
    await updateContact(contact().id, { opted_out: 0 });
    await say("C", "não me mande mais mensagens");
    expect(contact().opted_out).toBe(1);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("áudio recebe um aviso; o segundo e as outras mídias passam para você", async () => {
    await post(event("A", { audioMessage: {} }));
    expect(send.mock.calls[0][1]).toBe(AUDIO_NOTE);
    expect(messages()[0]).toMatchObject({ body: "Áudio", media: "audio" });
    expect(JSON.parse(messages()[0].raw).key.id).toBe("A");

    await post(event("B", { audioMessage: {} }));
    expect(contact().handoff_reason).toMatch(/arquivo/);
    expect(claude).not.toHaveBeenCalled();
  });

  it("limites: respostas seguidas (zera quando você devolve), por dia, horário e mensagem atrasada", async () => {
    await saveBotSettings({ maxReplies: 1 });
    await say("A", "1");
    await say("B", "2");
    expect(contact().handoff_reason).toMatch(/já respondeu 1/);

    await updateContact(contact().id, { handoff_reason: null, bot_since: new Date(Date.now() + 5).toISOString() });
    await say("C", "3");
    expect(send).toHaveBeenCalledTimes(2);

    await saveBotSettings({ maxReplies: 30, dailyLimit: 2 });
    await say("D", "4");
    expect(contact().handoff_reason).toMatch(/por dia/);

    await updateContact(contact().id, { handoff_reason: null });
    await saveBotSettings({ dailyLimit: 100 });

    const old = event("E", { conversation: "5" }, {}, { messageTimestamp: Math.floor(Date.now() / 1000) - 8 * 3600 });
    await updateContact(contact().id, { bot_since: null });
    db.exec("DELETE FROM chat_messages");
    await post(old);
    expect(contact().handoff_reason).toMatch(/atraso/);
    expect(withinHours(9, 8, 18)).toBe(true);
    expect(withinHours(18, 8, 18)).toBe(false);
    expect(withinHours(2, 18, 8)).toBe(true);
    expect(withinHours(23, 0, 24)).toBe(true);
  });

  it("número novo: recebe e responde pela conexão dele; o anterior deixa de contar", async () => {
    await setNextChannel("creava-2");
    owner = null;
    expect((await post({ ...event("N1", { conversation: "Oi" }), instance: "creava-2" })).status).toBe(503);
    expect(messages()).toHaveLength(0);

    owner = "5565911112222";
    await post({ ...event("N1", { conversation: "Oi" }), instance: "creava-2" });
    expect(contact()).toMatchObject({ channel: owner, phone: PHONE });
    expect(send).toHaveBeenLastCalledWith(PHONE, expect.any(String), expect.any(Number), "creava-2");

    await activateChannel("creava-2", "creava");
    await say("V1", "Pelo antigo");
    await post({ ...event("N2", { conversation: "De novo" }), instance: "creava-2" });
    expect(messages().map((m) => m.wamid)).toEqual(["N1", "out-1", "N2", "out-2"]);
    expect(new Set(messages().map((m) => m.contact_id)).size).toBe(1);
  });

  it("a mesma mensagem cabe nas listas dos dois números", async () => {
    const [a, b] = [await ensureContact(PHONE, null, "111"), await ensureContact(PHONE, null, "222")];
    const m = { wamid: "X", direction: "IN", author: "CONTACT", body: "Oi", status: "received" } as const;

    expect(await insertMessage({ ...m, contactId: a.id })).not.toBeNull();
    expect(await insertMessage({ ...m, contactId: b.id })).not.toBeNull();
    expect(await insertMessage({ ...m, contactId: b.id })).toBeNull();
  });

  it("primeira resposta se apresenta, as outras não", async () => {
    await createAgent({ name: "Lia", tone: "", instructions: "", model: "claude-haiku-5-5" });
    await saveBotSettings({ disclosure: true, company: "Loja" });
    await say("A", "Oi");
    await say("B", "Tem site?");

    expect(send.mock.calls[0][1]).toBe("Olá! Como posso ajudar?\n\n_Lia, assistente virtual da Loja_");
    expect(send.mock.calls[1][1]).toBe("Olá! Como posso ajudar?");
  });

  it("você responde pelo celular: entra no histórico e o bot silencia; o eco do bot não conta", async () => {
    await say("A", "Oi");
    await say("out-1", "Olá! Como posso ajudar?", { fromMe: true });
    expect(messages()).toHaveLength(2);
    expect(contact().handoff_reason).toBeNull();

    await say("P1", "Aqui é o César", { fromMe: true });
    expect(messages()[2]).toMatchObject({ author: "PHONE", wamid: "P1", direction: "OUT" });
    expect(contact()).toMatchObject({ handoff_reason: "Você respondeu pelo celular.", name: "Maria" });
  });

  it("eco que chega antes de o envio ser anotado também é reconhecido", async () => {
    const c = await ensureContact(PHONE);

    await insertMessage({ contactId: c.id, direction: "OUT", author: "HUMAN", body: "Já vou", status: "sending" });
    await say("X9", "Já vou", { fromMe: true });
    expect(messages()).toHaveLength(1);
  });

  it("entregue e lida só avançam", async () => {
    const status = (s: string) => post({ event: "messages.update", instance: "creava", data: { keyId: "out-1", remoteJid: `${PHONE}@s.whatsapp.net`, status: s } });

    await say("A", "Oi");
    await status("READ");
    await status("DELIVERY_ACK");
    expect(messages()[1].status).toBe("read");
  });

  it("cada pessoa pode ter um agente; sem escolha, vale o padrão", async () => {
    await createAgent({ name: "Lia", tone: "", instructions: "", model: "claude-sonnet-5-6" });
    const suporte = await createAgent({ name: "Rui", tone: "Calmo", instructions: "", model: "claude-haiku-5-5" });

    await say("A", "Oi");
    expect(claude.mock.calls[0][0].system).toContain("Você é Lia");
    await updateContact(contact().id, { agent_id: suporte.id });
    await say("B", "Oi");
    expect(claude.mock.calls[1][0].system).toContain("Você é Rui");
    await updateContact(contact().id, { agent_id: null });
    await saveBotSettings({ agentId: suporte.id });
    await say("C", "Oi");
    expect(claude.mock.calls[2][0].system).toContain("Você é Rui");
  });

  it("fluxo: menu, pergunta, anotação e agente; só roda quando está ligado", async () => {
    const lia = await createAgent({ name: "Lia", tone: "", instructions: "", model: "claude-sonnet-5-6" });
    const graph = menuTemplate();

    graph.nodes.find((n) => n.type === "agent")!.data.agentId = lia.id;
    const flow = await createFlow("Menu", graph);

    await say("A", "Oi");
    expect(claude).toHaveBeenCalledTimes(1);

    db.exec("DELETE FROM chat_messages");
    await updateFlow(flow.id, { active: 1 });
    await say("B", "Oi");
    expect(claude).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[1][1]).toBe("Olá, Maria! Como posso ajudar?\n\n1. Conhecer os serviços\n2. Falar com uma pessoa");

    await say("C", "1");
    expect(send.mock.calls[2][1]).toBe("Qual serviço você procura?");
    await say("D", "Um site");
    expect(contact()).toMatchObject({ notes: "Interesse: Um site", agent_id: lia.id, flow_state: null });
    expect(claude).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenCalledTimes(4);

    await say("E", "Quanto custa?");
    expect(claude).toHaveBeenCalledTimes(3);
  });

  it("fluxo que passa para uma pessoa silencia o bot; se você assume no meio, o fluxo para", async () => {
    const flow = await createFlow("Menu", menuTemplate());

    await updateFlow(flow.id, { active: 1 });
    await say("A", "Oi");
    await say("B", "falar com uma pessoa");
    expect(send.mock.calls[1][1]).toBe("Certo! Vou chamar uma pessoa da equipe.");
    expect(contact()).toMatchObject({ handoff_reason: "O fluxo passou a conversa para você.", flow_state: null });
    await say("C", "Oi?");
    expect(send).toHaveBeenCalledTimes(2);
    expect(claude).not.toHaveBeenCalled();
  });

  it("mensagem antiga que chega depois não troca a prévia da lista", async () => {
    const c = await ensureContact(PHONE);

    await insertMessage({ contactId: c.id, wamid: "n", direction: "IN", author: "CONTACT", body: "nova", status: "received", sentAt: "2026-12-28T10:00:00.000Z" });
    await insertMessage({ contactId: c.id, wamid: "v", direction: "IN", author: "CONTACT", body: "velha", status: "received", sentAt: "2026-12-28T09:00:00.000Z" });
    expect(contact().last_message).toBe("nova");
    expect((await lastMessages(c.id, 10)).map((m) => m.body)).toEqual(["velha", "nova"]);
  });
});

describe("evolution-send", () => {
  const evo = vi.fn();
  const env = { apiUrl: "https://evo", apiKey: "KEY", instance: "creava", supabaseUrl: "https://x.supabase.co", anonKey: "anon" };
  const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

  const fetchImpl = (async (url: string, init?: RequestInit) => {
    if (url.endsWith("/auth/v1/user")) {
      const ok = (init?.headers as Record<string, string>).Authorization === "Bearer ok";

      return reply(ok ? { id: "u", role: "authenticated" } : {}, ok ? 200 : 401);
    }

    return evo(url, init);
  }) as typeof fetch;

  const call = async (body: object, auth = "Bearer ok") => {
    const res = await handleSendRequest(
      new Request("https://x/f", { method: "POST", headers: { authorization: auth }, body: JSON.stringify(body) }),
      env,
      { fetchImpl, claude },
    );

    return { status: res.status, body: (await res.json()) as any };
  };

  beforeEach(() => void evo.mockReset().mockImplementation(async () => reply({ key: { id: "W1" } })));

  it("sem login não faz nada", async () => {
    for (const auth of ["", "Bearer anon"]) expect((await call({ action: "status" }, auth)).status).toBe(401);
    expect(evo).not.toHaveBeenCalled();
  });

  it("enviar: grava, manda e o bot silencia", async () => {
    await saveBotSettings({ enabled: true, audience: "ALL" });
    const c = await ensureContact(PHONE);

    expect((await call({ action: "send", contactId: c.id, text: " Oi " })).body).toEqual({ ok: true });
    expect(messages()[0]).toMatchObject({ body: "Oi", author: "HUMAN", status: "sent", wamid: "W1" });
    expect(contact().handoff_reason).toBe("Você assumiu a conversa.");
  });

  it("enviar: recusa quem pediu para parar, texto vazio e contato inexistente", async () => {
    const c = await ensureContact(PHONE);

    expect((await call({ action: "send", contactId: c.id, text: " " })).status).toBe(400);
    expect((await call({ action: "send", to: PHONE, text: "oi" })).status).toBe(404);
    await updateContact(c.id, { opted_out: 1 });
    expect((await call({ action: "send", contactId: c.id, text: "oi" })).status).toBe(403);
    expect(evo).not.toHaveBeenCalled();
  });

  it("refazer ligação: segredo novo vai no cabeçalho e só vale depois de a Evolution aceitar", async () => {
    evo.mockResolvedValueOnce(reply({ message: "x" }, 500));
    expect((await call({ action: "repair" })).status).toBe(502);
    expect(await readSecret("evolution_webhook_secret")).toBeNull();

    expect((await call({ action: "repair" })).body).toEqual({ ok: true });

    const sent = JSON.parse(evo.mock.calls[1][1].body);
    const secret = await readSecret("evolution_webhook_secret");

    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    expect(sent.headers["x-webhook-secret"]).toBe(secret);
    expect(sent.url).toBe("https://x.supabase.co/functions/v1/evolution-webhook");
  });

  describe("trocar de número", () => {
    /** Evolution de mentira: estado de cada conexão. */
    let states: Record<string, string>;
    /** Número de cada conexão. */
    let owners: Record<string, string>;
    const PESSOAL = "5565900000000";
    const NOVO = "5565911112222";
    /** O celular leu o QR Code que está na tela. */
    const read = async (number: string) => {
      const { next } = await loadChannels();

      states[next!] = "open";
      owners[next!] = number;

      return (await call({ action: "status" })).body;
    };
    const calls = () => evo.mock.calls.map(([url, init]) => `${init.method} ${String(url).replace("https://evo", "")}`);
    const novoCanal = () => Object.keys(states).find((n) => n !== "creava")!;
    const connects = () => calls().filter((c) => c.includes("/instance/connect/"));

    beforeEach(() => {
      states = { creava: "open" };
      owners = { creava: PESSOAL };
      evo.mockImplementation(async (url: string, init: RequestInit) => {
        const name = url.split("/").pop()!;

        if (url.includes("connectionState")) return states[name] ? reply({ instance: { state: states[name] } }) : reply({ message: "instance does not exist" }, 404);
        if (url.endsWith("/instance/create")) states[JSON.parse(String(init.body)).instanceName] = "connecting";
        if (url.includes("/instance/connect/")) return reply({ base64: "QR" });
        if (url.includes("fetchInstances")) {
          const owner = owners[new URL(url).searchParams.get("instanceName")!];

          return reply([{ ownerJid: owner ? `${owner}:7@s.whatsapp.net` : null }]);
        }
        if (url.includes("/instance/logout/")) states[name] = "close";

        return reply({});
      });
    });

    it("o novo só vale quando entra; cada número tem a sua lista e dá para voltar", async () => {
      await writeSecret("evolution_webhook_secret", "s");
      await ensureContact(PHONE, "Do pessoal");

      expect((await call({ action: "switch" })).body.qr).toMatch(/QR$/);
      expect((await call({ action: "status" })).body).toMatchObject({ channel: "creava", pending: true, state: "open" });
      expect(calls().some((c) => c.includes("logout"))).toBe(false);
      // O segredo não muda: o número atual continua recebendo.
      expect(await readSecret("evolution_webhook_secret")).toBe("s");

      // Entrou, mas a Evolution ainda não disse o número: espera.
      states[novoCanal()] = "open";
      expect((await call({ action: "status" })).body).toMatchObject({ channel: "creava", pending: true });
      expect(await read(NOVO)).toMatchObject({ channel: NOVO, pending: false, previous: true, synced: false, number: NOVO });
      expect(await listContacts()).toEqual([]);

      const novo = await ensureContact(PHONE, "Do novo", NOVO);
      expect((await listContacts()).map((c) => c.name)).toEqual(["Do novo"]);
      await call({ action: "send", contactId: novo.id, text: "oi" });
      expect(calls()).toContain(`POST /message/sendText/${novoCanal()}`);
      // Conversa do número anterior não sai pelo novo.
      expect((await call({ action: "send", contactId: contact().id, text: "oi" })).status).toBe(409);

      // Voltar é na hora, sem QR Code, e a lista de antes reaparece.
      expect((await call({ action: "switch-back" })).body.ok).toBe(true);
      expect((await call({ action: "status" })).body).toMatchObject({ channel: "creava", previous: true });
      expect((await listContacts()).map((c) => c.name)).toEqual(["Do pessoal"]);
      expect(calls().some((c) => c.startsWith("DELETE"))).toBe(false);

      await call({ action: "switch-back" });
      await call({ action: "previous-logout" });
      expect(calls().filter((c) => c.startsWith("DELETE"))).toEqual(["DELETE /instance/logout/creava"]);
      expect((await call({ action: "status" })).body).toMatchObject({ channel: NOVO, previous: false });
      expect((await call({ action: "switch-back" })).status).toBe(409);
    });

    it("renovar o QR Code nunca abre outra conexão", async () => {
      await call({ action: "switch" });
      await call({ action: "switch", renew: true });
      expect(connects()).toHaveLength(2);

      states[novoCanal()] = "close";
      expect((await call({ action: "switch", renew: true })).body.qr).toBeNull();
      expect(connects()).toHaveLength(2);
      states.creava = "close";
      expect((await call({ action: "connect", renew: true })).body.qr).toBeNull();
      expect(connects()).toHaveLength(2);
    });

    it("desconectar e ler com outro celular também não mistura; o mesmo número reencontra a sua lista", async () => {
      await call({ action: "switch" });
      await read(PESSOAL);
      await ensureContact(PHONE, "Do pessoal", PESSOAL);

      vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 60_000 });
      await call({ action: "logout" });
      expect((await call({ action: "connect" })).body.qr).toMatch(/QR$/);
      expect(await read(NOVO)).toMatchObject({ channel: NOVO, number: NOVO, previous: false });
      expect(await listContacts()).toEqual([]);

      vi.setSystemTime(Date.now() + 60_000);
      await call({ action: "logout" });
      await call({ action: "connect" });
      expect(await read(PESSOAL)).toMatchObject({ channel: PESSOAL, previous: false });
      expect((await listContacts()).map((c) => c.name)).toEqual(["Do pessoal"]);
      // Nenhuma conexão foi usada por dois números.
      expect(connects().length).toBe(new Set(connects()).size);
      vi.useRealTimers();
    });

    it("lista já misturada: ler de novo com o mesmo celular começa limpo e solta a conexão velha", async () => {
      owners.creava = NOVO;
      await ensureContact(PHONE, "Misturado");
      await call({ action: "switch" });
      expect(await read(NOVO)).toMatchObject({ channel: NOVO, previous: false, synced: false });
      expect(await listContacts()).toEqual([]);
      expect(states.creava).toBe("close");
    });

    it("já conectado: pedir QR Code não abre nada", async () => {
      expect((await call({ action: "connect" })).body.qr).toBeNull();
      expect(connects()).toHaveLength(0);
    });

    it("cancelar apaga só a conexão nova", async () => {
      await call({ action: "switch" });
      await call({ action: "switch-cancel" });
      expect(calls().filter((c) => c.startsWith("DELETE"))).toEqual([`DELETE /instance/delete/${novoCanal()}`]);
      expect((await call({ action: "status" })).body).toMatchObject({ channel: "creava", pending: false });
    });
  });

  const ago = (minutes: number) => Math.floor(Date.now() / 1000) - minutes * 60;
  const wa = (id: string, text: string, minutes: number, key: object = {}) => ({ key: { id, remoteJid: `${PHONE}@s.whatsapp.net`, fromMe: false, ...key }, message: { conversation: text }, messageTimestamp: ago(minutes) });

  it("puxar do WhatsApp: agenda e conversas, uma linha por pessoa, sem grupos nem duplicar", async () => {
    const c = await ensureContact(PHONE, "Perfil");
    await insertMessage({ contactId: c.id, wamid: "velha", direction: "IN", author: "CONTACT", body: "Antes", status: "received", sentAt: new Date(ago(600) * 1000).toISOString() });
    db.prepare("UPDATE chat_contacts SET custom_name = 'Meu nome', bot_mode = 'ON'").run();

    evo.mockImplementation(async (url: string) => reply(url.includes("findContacts")
      ? [
          { remoteJid: `${PHONE}@s.whatsapp.net`, pushName: "Maria Agenda", profilePicUrl: "https://pps.whatsapp.net/a.jpg" },
          { remoteJid: "5565988887777@s.whatsapp.net", pushName: "João", profilePicUrl: null },
          { remoteJid: "5565911112222@s.whatsapp.net", pushName: "5565911112222" },
          { remoteJid: "123@g.us", pushName: "Família" },
        ]
      : [
          { remoteJid: "777@lid", pushName: null, lastMessage: wa("L1", "Pelo identificador", 60, { remoteJid: "777@lid", remoteJidAlt: "556592250342@s.whatsapp.net", fromMe: true }) },
          { remoteJid: `${PHONE}@s.whatsapp.net`, lastMessage: wa("L0", "Mais velha", 90) },
          { remoteJid: "123@g.us", lastMessage: wa("G", "grupo", 5, { remoteJid: "123@g.us" }) },
          { remoteJid: "5565933334444@s.whatsapp.net", lastMessage: wa("N", "Agora", 0, { remoteJid: "5565933334444@s.whatsapp.net" }) },
        ]));

    for (let i = 0; i < 2; i++) expect((await call({ action: "sync" })).body).toEqual({ ok: true, contacts: 3, chats: 2 });

    const all = db.prepare("SELECT * FROM chat_contacts ORDER BY id").all() as any[];

    expect(all).toHaveLength(3);
    expect(all[0]).toMatchObject({ name: "Maria Agenda", custom_name: "Meu nome", bot_mode: "ON", photo_url: "https://pps.whatsapp.net/a.jpg", chat_jid: "777@lid", last_message: "Pelo identificador", last_direction: "OUT" });
    expect(all.find((x) => x.name === "João").last_message).toBeNull();
    // A que acabou de chegar fica para o webhook, senão o bot não responderia.
    expect(messages().map((m) => [m.wamid, m.seen])).toEqual([["velha", 0], ["L1", 1]]);
    expect((await call({ action: "status" })).body.synced).toBe(true);
  });

  it("abrir a conversa traz as mensagens antigas, já como lidas", async () => {
    const c = await ensureContact(PHONE);

    evo.mockImplementation(async () => reply({ messages: { records: [wa("H2", "Tudo bem?", 50), wa("H1", "Oi", 60, { fromMe: true })] } }));
    expect((await call({ action: "history", contactId: c.id })).body.count).toBe(2);
    await call({ action: "history", contactId: c.id });
    expect((await lastMessages(c.id, 9)).map((m) => [m.author, m.body, m.seen])).toEqual([["PHONE", "Oi", 1], ["CONTACT", "Tudo bem?", 1]]);
  });

  it("nova conversa: só com número que tem WhatsApp", async () => {
    evo.mockResolvedValueOnce(reply([{ number: PHONE, exists: false }]));
    expect((await call({ action: "start", phone: "65 99225-0342" })).body.error).toMatch(/não tem WhatsApp/);

    evo.mockResolvedValueOnce(reply([{ number: "556592250342", exists: true }]));
    expect((await call({ action: "start", phone: "65 99225-0342" })).body.ok).toBe(true);
    expect(contact()).toMatchObject({ phone: PHONE, wa_number: "556592250342" });
  });

  it("arquivo: baixa pela mensagem original", async () => {
    const c = await ensureContact(PHONE);
    const m = await insertMessage({ contactId: c.id, wamid: "M", direction: "IN", author: "CONTACT", body: "Foto", media: "image", raw: '{"key":{"id":"M"}}', status: "received" });

    evo.mockResolvedValueOnce(reply({ base64: "AAAA", mimetype: "image/jpeg" }));
    expect((await call({ action: "media", messageId: m!.id })).body).toEqual({ ok: true, base64: "AAAA", mimetype: "image/jpeg", fileName: null });
    expect(JSON.parse(evo.mock.calls[0][1].body).message).toEqual({ key: { id: "M" } });
  });

  it("chave do Claude: confere antes de guardar e nunca devolve", async () => {
    const key = "sk-ant-api03-0123456789abcdefghij";

    expect((await call({ action: "claude-key", key: "abc" })).status).toBe(400);

    evo.mockResolvedValueOnce(reply({ error: { message: "invalid" } }, 401));
    expect((await call({ action: "claude-key", key })).body.error).toMatch(/recusada/);
    expect((await call({ action: "claude-status" })).body).toEqual({ ok: true, configured: false });

    expect((await call({ action: "claude-key", key })).body).toEqual({ ok: true });
    expect((await call({ action: "claude-status" })).body).toEqual({ ok: true, configured: true });
  });

  it("testar o agente usa o texto ainda não salvo e não manda nada ao WhatsApp", async () => {
    const res = await call({ action: "bot-test", agent: { name: "Lia", tone: "Animada", instructions: "Abrimos às 8h", model: "claude-haiku-5-5" }, turns: [{ role: "user", content: "Que horas abre?" }] });

    expect(res.body.answer.message).toBe("Olá! Como posso ajudar?");
    expect(claude.mock.calls[0][0].model).toBe("claude-haiku-5-5");
    for (const part of ["Você é Lia", "Animada", "Abrimos às 8h"]) expect(claude.mock.calls[0][0].system).toContain(part);
    expect(evo).not.toHaveBeenCalled();
    expect(messages()).toHaveLength(0);
  });
});

describe("peças do bot", () => {
  it("configuração inicial é a segura: desligado e só para liberados", async () => {
    expect(await loadBotSettings()).toMatchObject({ enabled: false, audience: "SELECTED", agentId: null, hoursStart: 0, hoursEnd: 24 });
  });

  it("histórico para o Claude: começa pela pessoa e alterna", () => {
    const m = (direction: "IN" | "OUT", body: string, media: "image" | null = null) => ({ direction, body, media });

    expect(toTurns([m("OUT", "x"), m("IN", "a"), m("IN", "Foto", "image"), m("OUT", "b"), m("IN", "c")])).toEqual([
      { role: "user", content: "a\n[arquivo enviado: Foto]" },
      { role: "assistant", content: "b" },
      { role: "user", content: "c" },
    ]);
  });

  it("pedido de parar x atendimento normal", () => {
    for (const t of ["Pare", "SAIR", "sair, por favor", "Para de mandar mensagem", "me tira dessa lista", "não quero mais receber mensagens"]) expect(isOptOut(t), t).toBe(true);
    for (const t of ["Quero cancelar meu pedido", "cancelar", "não quero esse modelo", "chega amanhã?", "para enviar para casa", "pode parar aqui na frente?"]) expect(isOptOut(t), t).toBe(false);
  });

  it("Claude: tenta de novo em sobrecarga; resposta cortada ou sem chave vira erro", async () => {
    const f = vi.fn()
      .mockResolvedValueOnce(new Response("{}", { status: 529 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ stop_reason: "end_turn", content: [{ type: "text", text: '{"a":1}' }] })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ stop_reason: "max_tokens", content: [] })));
    const request = { model: "m", system: "s", turns: [], schema: {} };
    const client = claudeClient({ apiKey: "k", fetchImpl: f, sleep: async () => undefined });

    expect(await client(request)).toEqual({ a: 1 });
    await expect(client(request)).rejects.toThrow(/incompleta/);
    await expect(claudeClient({ fetchImpl: f })(request)).rejects.toThrow(/Falta a chave/);
  });
});

describe("arquivos gerados e banco", () => {
  const root = path.resolve(__dirname, "../..");

  it("supabase/functions está em dia com o código (npm run build:functions)", async () => {
    const { FUNCTIONS, bundle } = await import(/* @vite-ignore */ path.join(root, "scripts/build-functions.mjs"));

    for (const fn of FUNCTIONS) {
      expect(fs.readFileSync(path.join(root, "supabase/functions", fn.name, "index.ts"), "utf8") === (await bundle(fn)).code, fn.name).toBe(true);
    }
  });

  it("as tabelas dos testes têm as mesmas colunas do schema.sql", () => {
    const sql = fs.readFileSync(path.join(root, "supabase/schema.sql"), "utf8");

    for (const table of ["settings", "app_secrets", "chat_agents", "chat_flows", "chat_contacts", "chat_messages"]) {
      const body = sql.match(new RegExp(`create table if not exists ${table} \\(([\\s\\S]*?)\\n\\);`))![1];
      const columns = [...body.matchAll(/^ {2}([a-z_]+) /gm)].map((m) => m[1]);
      const actual = (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);

      expect(actual, table).toEqual(columns);
    }
  });
});
