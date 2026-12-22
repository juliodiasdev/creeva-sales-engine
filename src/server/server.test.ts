import { beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";

import { createMigratedTestDb } from "../test/testDb";

vi.mock("../lib/supabase", async () => {
  const { testClient } = await import("../test/testDb");
  return { getSupabase: () => testClient() };
});
vi.mock("../lib/http", () => ({ httpFetch: vi.fn() }));

import { getSupabase } from "../lib/supabase";
import { importCompany } from "../features/companies/company.service";
import { createProspect } from "../features/prospects/prospect.service";
import { ensureServicesSeed } from "../features/services/services.service";
import { setSetting } from "../features/settings/settings.service";
import { loadThread } from "../features/agent/conversation.service";
import { suppressPhone } from "../features/compliance/suppression.service";
import type { BotDeps } from "../features/bot/bot.service";

import { handleSendRequest } from "./evolutionSend.handler";
import type { SendEnv } from "./evolutionSend.handler";
import { handleWebhookRequest, safeEqual } from "./evolutionWebhook.handler";

const PHONE = "5565992250342";

const upsert = (id: string, message: Record<string, unknown>, key: Record<string, unknown> = {}, event = "messages.upsert", instance = "creava") => ({
  event,
  instance,
  data: { key: { remoteJid: `${PHONE}@s.whatsapp.net`, fromMe: false, id, ...key }, pushName: "Maria", message, messageTimestamp: Date.parse("2026-10-13T14:59:00Z") / 1000 },
});

describe("webhook da Evolution", () => {
  const sendBot = vi.fn();
  const chat = vi.fn();
  let companyId: number;
  let pending: Promise<unknown>[];

  const runtime = () => ({
    deps: { chat: chat as never, send: (...a: unknown[]) => sendBot(...a), sleep: async () => undefined, now: () => new Date("2026-10-13T15:00:00Z"), debounceMs: 0 } as BotDeps,
    background: (p: Promise<unknown>) => void pending.push(p),
  });

  const post = async (payload: unknown, opts: { secret?: string | null; query?: string; method?: string; raw?: string } = {}) => {
    const headers: Record<string, string> = {};

    if (opts.secret !== null && opts.query === undefined) headers["x-webhook-secret"] = opts.secret ?? "segredo";

    const res = await handleWebhookRequest(
      new Request(`https://x.supabase.co/functions/v1/evolution-webhook${opts.query ?? ""}`, {
        method: opts.method ?? "POST",
        headers,
        body: opts.method === "GET" ? undefined : (opts.raw ?? JSON.stringify(payload)),
      }),
      { secret: "segredo", instance: "creava" },
      runtime(),
    );

    await Promise.all(pending);

    return res;
  };

  const events = async () => (await getSupabase().from("whatsapp_events").select("*").order("id")).data as any[];

  beforeEach(async () => {
    await createMigratedTestDb();
    await ensureServicesSeed();
    pending = [];
    sendBot.mockReset().mockResolvedValue({ id: "out-1" });
    chat.mockReset().mockResolvedValue({ json: { message: "Olá! Como posso ajudar?", intent: "CONTINUE", handoff_reason: null, evidence_used: [] }, model: "m" });
    companyId = (await importCompany({ name: "Clínica Sorriso", city: "Cuiabá", phone: "(65) 99225-0342" }, "MANUAL")).id;
    await createProspect(companyId);
    await setSetting("bot_auto_reply", "1");
    await setSetting("whatsapp_provider", "EVOLUTION");
  });

  it("só aceita quem tem o segredo (cabeçalho ou ?secret=) e só POST", async () => {
    expect((await post({}, { secret: "errado" })).status).toBe(401);
    expect((await post({}, { secret: null })).status).toBe(401);
    expect((await post({}, { method: "GET" })).status).toBe(405);
    expect((await post(upsert("A", { conversation: "oi" }), { query: "?secret=segredo" })).status).toBe(200);
    expect((await post(upsert("B", { conversation: "oi" }), { query: "?secret=errado" })).status).toBe(401);
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
  });

  it("mensagem recebida: grava o evento, o bot responde e o histórico fica completo", async () => {
    const res = await post(upsert("IN1", { conversation: "Oi! Como funciona?" }));

    expect(res.status).toBe(200);
    expect(sendBot).toHaveBeenCalledTimes(1);
    expect(sendBot.mock.calls[0][0]).toBe(PHONE);

    const thread = await loadThread(companyId);
    expect(thread.messages.map((m) => [m.direction, m.author])).toEqual([["IN", "LEAD"], ["OUT", "BOT"]]);

    const rows = await events();
    expect(rows.find((r) => r.wamid === "IN1")).toMatchObject({ direction: "IN", status: "received", processed: 1, phone: PHONE, name: "Maria" });
    expect(rows.find((r) => r.wamid === "out-1")).toMatchObject({ direction: "OUT", status: "sent" });
  });

  it("a mesma entrega repetida pela Evolution não aciona o bot de novo", async () => {
    await post(upsert("IN2", { conversation: "Oi" }));
    await post(upsert("IN2", { conversation: "Oi" }));

    expect(sendBot).toHaveBeenCalledTimes(1);
    expect((await events()).filter((r) => r.wamid === "IN2")).toHaveLength(1);
  });

  it("bot desligado: só guarda; você responde no app", async () => {
    await setSetting("bot_auto_reply", "0");

    await post(upsert("IN3", { conversation: "Oi" }));

    expect(sendBot).not.toHaveBeenCalled();
    expect((await loadThread(companyId)).messages.map((m) => m.author)).toEqual(["LEAD"]);
  });

  it("mensagem que você escreveu pelo celular silencia o bot; a do próprio envio do bot não", async () => {
    await post(upsert("H1", { conversation: "Oi, aqui é o Júlio" }, { fromMe: true }));
    expect((await loadThread(companyId)).conversation?.handoff_reason).toMatch(/respondeu pelo celular/);
    expect((await events()).find((r) => r.wamid === "H1")).toMatchObject({ direction: "OUT", status: "human" });

    // evento de envio (send.message) é o app/bot: nunca vira "você assumiu"
    await post(upsert("S1", { conversation: "Texto do app" }, { fromMe: true }, "send.message"));
    expect((await events()).find((r) => r.wamid === "S1")).toMatchObject({ direction: "OUT", status: "sent" });
    expect((await loadThread(companyId)).messages.filter((m) => m.author === "HUMAN")).toHaveLength(1);
  });

  it("entrega, leitura e falha de entrega são guardadas; só a falha fica pendente para você ver", async () => {
    await post({ event: "messages.update", instance: "creava", data: [
      { keyId: "M1", remoteJid: `${PHONE}@s.whatsapp.net`, status: "READ" },
      { keyId: "M2", remoteJid: `${PHONE}@s.whatsapp.net`, status: "ERROR" },
    ] });

    const rows = (await events()).filter((r) => r.direction === "STATUS");

    expect(rows.map((r) => [r.wamid, r.status, r.processed])).toEqual([["M1", "read", 1], ["M2", "failed", 0]]);
  });

  it("ignora grupos, outras instâncias, eventos desconhecidos; recusa JSON ruim e corpo gigante", async () => {
    await post(upsert("G1", { conversation: "oi" }, { remoteJid: "120363@g.us" }));
    await post(upsert("O1", { conversation: "oi" }, {}, "messages.upsert", "outra-instancia"));
    await post({ event: "connection.update", data: { state: "open" } });

    expect(await events()).toEqual([]);
    expect((await post(null, { raw: "{ruim" })).status).toBe(400);
    expect((await post(null, { raw: JSON.stringify({ x: "a".repeat(2_100_000) }) })).status).toBe(413);
  });
});

describe("envio pela Evolution (função com login)", () => {
  const env: SendEnv = {
    apiUrl: "https://evo.example.com",
    apiKey: "EVO-KEY",
    instance: "creava",
    webhookSecret: "segredo",
    supabaseUrl: "https://x.supabase.co",
    anonKey: "anon",
    serviceKey: "service",
  };

  const reply = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;

  /** Roteia as chamadas: Supabase (login, suppressions, eventos) e Evolution. */
  const server = (opts: { loggedIn?: boolean; suppressed?: boolean; evolution?: (url: string, init: RequestInit) => Response } = {}) =>
    vi.fn(async (url: string, init: RequestInit = {}) => {
      if (url.endsWith("/auth/v1/user")) {
        return opts.loggedIn === false ? reply(401, {}) : reply(200, { id: "u1", role: "authenticated" });
      }

      if (url.includes("/rest/v1/suppressions")) return reply(200, opts.suppressed ? [{ id: 1 }] : []);
      if (url.includes("/rest/v1/whatsapp_events")) return reply(201, {});

      return (opts.evolution ?? (() => reply(200, {})))(url, init);
    });

  const call = (fetchImpl: ReturnType<typeof server>, body: unknown, e: SendEnv = env, authorization = "Bearer token") =>
    handleSendRequest(
      new Request("https://x.supabase.co/functions/v1/evolution-send", { method: "POST", headers: { authorization }, body: JSON.stringify(body) }),
      e,
      fetchImpl as never,
    ).then(async (r) => ({ status: r.status, body: (await r.json()) as any }));

  const evoCalls = (f: ReturnType<typeof server>) => f.mock.calls.filter(([u]) => String(u).startsWith("https://evo.example.com"));

  it("sem login no app não envia nada", async () => {
    const f = server({ loggedIn: false });

    expect((await call(f, { action: "ping" })).status).toBe(401);
    expect((await call(f, { action: "send", to: PHONE, text: "oi" }, env, "")).status).toBe(401);
    expect(evoCalls(f)).toHaveLength(0);
  });

  it("status: mostra o que falta configurar e o estado da conexão (falha da Evolution vira texto, não erro)", async () => {
    const f = server();

    expect((await call(f, { action: "ping" }, { ...env, apiKey: "" })).body).toMatchObject({ ok: true, configured: { url: true, key: false }, state: null });

    const open = server({ evolution: () => reply(200, { instance: { state: "open" } }) });
    expect((await call(open, { action: "ping" })).body).toMatchObject({ ok: true, state: "open", webhookUrl: "https://x.supabase.co/functions/v1/evolution-webhook" });

    const bad = server({ evolution: () => reply(401, {}) });
    const r = await call(bad, { action: "ping" });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, state: null });
    expect(r.body.error).toMatch(/recusou a chave/);
  });

  it("enviar: confere a lista de não contatar, manda pela Evolution e registra o envio", async () => {
    const f = server({ evolution: () => reply(201, { key: { id: "3EB0X" } }) });

    const r = await call(f, { action: "send", to: "+55 65 99225-0342", text: "Olá, tudo bem?", delayMs: 2500 });

    expect(r).toEqual({ status: 200, body: { ok: true, id: "3EB0X" } });

    const [url, init] = evoCalls(f)[0];
    expect(url).toBe("https://evo.example.com/message/sendText/creava");
    expect((init.headers as Record<string, string>).apikey).toBe("EVO-KEY");
    expect(JSON.parse(String(init.body))).toMatchObject({ number: PHONE, text: "Olá, tudo bem?", delay: 2500 });

    const logged = f.mock.calls.find(([u]) => String(u).includes("/rest/v1/whatsapp_events"))!;
    expect(JSON.parse(String(logged[1]!.body))).toMatchObject({ wamid: "3EB0X", direction: "OUT", status: "sent", phone: PHONE, body: "Olá, tudo bem?" });
  });

  it("número na lista de não contatar: recusa SEM chamar a Evolution", async () => {
    const f = server({ suppressed: true });

    const r = await call(f, { action: "send", to: PHONE, text: "Oi" });

    expect(r.status).toBe(403);
    expect(r.body.error).toMatch(/pediu para não ser contatado/);
    expect(evoCalls(f)).toHaveLength(0);
  });

  it("valida número e texto; licença exigida pela Evolution vira aviso claro", async () => {
    const f = server();

    expect((await call(f, { action: "send", to: "123", text: "oi" })).status).toBe(400);
    expect((await call(f, { action: "send", to: PHONE, text: "  " })).status).toBe(400);
    expect((await call(f, { action: "nada" })).status).toBe(400);

    const licensed = server({ evolution: () => reply(503, { code: "LICENSE_REQUIRED" }) });
    const r = await call(licensed, { action: "send", to: PHONE, text: "oi" });

    expect(r.status).toBe(503);
    expect(r.body).toMatchObject({ ok: false, code: "LICENSE_REQUIRED" });
    expect(r.body.error).toMatch(/ativação de licença/);
  });

  it("conectar devolve o QR Code; criar instância já configura o webhook (e aproveita a que já existe)", async () => {
    const qr = server({ evolution: () => reply(200, { base64: "data:image/png;base64,QR", pairingCode: null }) });

    expect((await call(qr, { action: "connect" })).body).toEqual({ ok: true, qr: "data:image/png;base64,QR", pairingCode: null });

    const exists = server({
      evolution: (url) => (url.endsWith("/instance/create") ? reply(403, { response: { message: ['This name "creava" is already in use.'] } }) : reply(200, { success: true })),
    });
    // instância que já existe: segue e só garante o webhook
    expect((await call(exists, { action: "create" })).body).toEqual({ ok: true });
    expect(evoCalls(exists).some(([u]) => String(u).includes("/webhook/set/"))).toBe(true);

    // erro que não é "já existe" NÃO é engolido
    const refused = server({ evolution: () => reply(401, {}) });
    expect((await call(refused, { action: "create" })).status).toBe(502);

    const ok = server({ evolution: () => reply(201, {}) });
    expect((await call(ok, { action: "create" })).body).toEqual({ ok: true });

    const hook = evoCalls(ok).find(([u]) => String(u).includes("/webhook/set/"))!;
    expect(JSON.parse(String(hook[1].body)).url).toBe("https://x.supabase.co/functions/v1/evolution-webhook?secret=segredo");

    expect((await call(ok, { action: "create" }, { ...env, webhookSecret: "" })).status).toBe(503);
  });

  it("checar números", async () => {
    const f = server({ evolution: () => reply(200, [{ number: PHONE, exists: true }]) });

    expect((await call(f, { action: "check", numbers: [PHONE] })).body).toEqual({ ok: true, numbers: [{ number: PHONE, exists: true }] });
  });
});

describe("funções geradas", () => {
  it("os arquivos em supabase/functions são exatamente o que o código do app gera hoje", async () => {
    const { FUNCTIONS, bundle } = await import("../../scripts/build-functions.mjs");

    for (const fn of FUNCTIONS) {
      const file = path.resolve(__dirname, "../../supabase/functions", fn.name, "index.ts");
      const { code } = await bundle(fn);

      expect(fs.readFileSync(file, "utf8"), `${fn.name} desatualizado: rode npm run build:functions`).toBe(code);
      // nada do app que só existe no navegador/Tauri pode ir para o servidor
      expect(code).not.toMatch(/@tauri-apps|localStorage|window\./);
    }
  });
});
