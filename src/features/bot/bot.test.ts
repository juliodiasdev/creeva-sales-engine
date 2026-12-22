import { beforeEach, describe, expect, it, vi } from "vitest";

import { createMigratedTestDb } from "../../test/testDb";

vi.mock("../../lib/supabase", async () => {
  const { testClient } = await import("../../test/testDb");
  return { getSupabase: () => testClient() };
});
vi.mock("../../lib/http", () => ({ httpFetch: vi.fn() }));

import { getSupabase } from "../../lib/supabase";
import { importCompany } from "../companies/company.service";
import { createProspect } from "../prospects/prospect.service";
import { ensureServicesSeed } from "../services/services.service";
import { setSetting } from "../settings/settings.service";
import { countSentToday } from "../outreach/queue.service";
import { isCompanySuppressed, suppressCompany } from "../compliance/suppression.service";
import { listConversationSummaries, loadThread, recordIncomingMessage } from "../agent/conversation.service";
import { markLost } from "../workflow/workflow.service";
import type { WhatsAppEvent } from "../whatsapp/inbox.service";

import {
  AUDIO_NOTE,
  OPT_OUT_CONFIRMATION,
  handleHumanTakeover,
  handleInboundEvent,
  hourInBrazil,
  resumeBot,
  startOfDayBrazilIso,
} from "./bot.service";
import type { BotDeps } from "./bot.service";

const PHONE = "5565992250342";
const ok = (message: string, intent = "CONTINUE", handoff: string | null = null) => ({
  json: { message, intent, handoff_reason: handoff, evidence_used: [] },
  model: "claude-test",
});

let companyId: number;
let prospectId: number;
let n = 0;

const send = vi.fn();
const chat = vi.fn();

const deps = (over: Partial<BotDeps> = {}): BotDeps => ({
  chat: chat as never,
  send: (...a) => send(...a),
  sleep: async () => undefined,
  now: () => new Date("2026-10-13T15:00:00Z"), // 12h em Brasília
  debounceMs: 0,
  ...over,
});

async function incoming(body: string, phone = PHONE): Promise<WhatsAppEvent> {
  const rows = (
    await getSupabase()
      .from("whatsapp_events")
      .insert({ wamid: `in-${++n}`, direction: "IN", status: "received", phone, body, event_at: new Date().toISOString() })
      .select("*")
  ).data as WhatsAppEvent[];

  return rows[0];
}

const botMessages = async () => (await loadThread(companyId)).messages.filter((m) => m.author === "BOT");
const handoffReason = async () => (await loadThread(companyId)).conversation?.handoff_reason ?? null;

beforeEach(async () => {
  await createMigratedTestDb();
  await ensureServicesSeed();
  send.mockReset().mockResolvedValue({ id: "wamid-out-1" });
  chat.mockReset().mockResolvedValue(ok("Olá! Como posso ajudar?"));
  companyId = (await importCompany({ name: "Clínica Sorriso", city: "Cuiabá", phone: "(65) 99225-0342" }, "MANUAL")).id;
  prospectId = await createProspect(companyId);
  await setSetting("bot_auto_reply", "1");
  await setSetting("whatsapp_provider", "EVOLUTION");
});

describe("bot de respostas (Evolution API)", () => {
  it("desligado: só importa a mensagem; quem responde é você", async () => {
    await setSetting("bot_auto_reply", "0");

    const r = await handleInboundEvent(await incoming("Oi! Como funciona?"), deps());

    expect(r).toEqual({ action: "OFF" });
    expect(send).not.toHaveBeenCalled();
    expect(chat).not.toHaveBeenCalled();
    expect((await loadThread(companyId)).messages.map((m) => m.body)).toEqual(["Oi! Como funciona?"]);
  });

  it("ligado: responde, registra no histórico e no funil, e se apresenta como assistente só na 1ª vez", async () => {
    const r = await handleInboundEvent(await incoming("Oi! Como funciona?"), deps());

    expect(r).toMatchObject({ action: "REPLIED", intent: "CONTINUE" });

    const [phone, text, delay] = send.mock.calls[0];
    expect(phone).toBe(PHONE);
    expect(text).toBe("Olá! Como posso ajudar?\n\n— Assistente virtual da Creava Digital");
    expect(delay).toBeGreaterThanOrEqual(1500);

    expect((await botMessages()).map((m) => [m.status, m.author, m.body])).toEqual([["SENT", "BOT", text]]);

    // o envio fica registrado (prova de que a mensagem foi nossa)
    const out = (await getSupabase().from("whatsapp_events").select("wamid,direction,status,body").eq("direction", "OUT")).data as any[];
    expect(out).toEqual([{ wamid: "wamid-out-1", direction: "OUT", status: "sent", body: text }]);

    // 2ª resposta: sem a apresentação de novo
    send.mockResolvedValue({ id: "wamid-out-2" });
    chat.mockResolvedValue(ok("Posso explicar melhor."));
    await handleInboundEvent(await incoming("E como começa?"), deps());

    expect(send.mock.calls[1][1]).toBe("Posso explicar melhor.");
  });

  it("responde mesmo sem diagnóstico da IA (o briefing só não traz gargalos)", async () => {
    await handleInboundEvent(await incoming("Oi"), deps());

    const content = chat.mock.calls[0][1][0].content as string;
    const briefing = JSON.parse(content.split("BRIEFING (dados reais):\n")[1].split("\n\nHISTÓRICO")[0]);

    expect(briefing.analise_da_ia_nao_confirmada).toBeNull();
    expect(briefing.gargalos).toEqual([]);
  });

  it("número que não é de nenhuma empresa em abordagem: não responde", async () => {
    const r = await handleInboundEvent(await incoming("Quem é você?", "5511977776666"), deps());

    expect(r).toMatchObject({ action: "NOT_IMPORTED" });
    expect(send).not.toHaveBeenCalled();
  });

  it("pedido formal de parar: suprime a empresa, confirma UMA vez e não chama a IA", async () => {
    const r = await handleInboundEvent(await incoming("PARE de me mandar mensagem"), deps());

    expect(r).toEqual({ action: "SILENT", reason: "pediu para parar" });
    expect(await isCompanySuppressed(companyId)).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][1]).toBe(OPT_OUT_CONFIRMATION);
    expect(chat).not.toHaveBeenCalled();

    // insistir não gera outra confirmação
    await handleInboundEvent(await incoming("parem agora"), deps());
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("o bot respeita a lista de 'não contatar' mesmo se a confirmação estiver desligada", async () => {
    await setSetting("bot_optout_confirm", "0");

    await handleInboundEvent(await incoming("descadastrar"), deps());

    expect(await isCompanySuppressed(companyId)).toBe(true);
    expect(send).not.toHaveBeenCalled();
  });

  it("um 'não tenho interesse' sem as palavras formais NUNCA recebe resposta automática: vai para você", async () => {
    const r = await handleInboundEvent(await incoming("não tenho interesse, obrigado"), deps());

    expect(r).toMatchObject({ action: "HANDOFF", replied: false });
    expect(send).not.toHaveBeenCalled();
    expect(await handoffReason()).toMatch(/pedido para parar/);
  });

  it("áudio: pede texto uma vez; no segundo, passa para você; outras mídias passam direto", async () => {
    const audio = "[áudio recebido: abra no WhatsApp para ouvir]";

    const first = await handleInboundEvent(await incoming(audio), deps());
    expect(first).toMatchObject({ action: "SILENT" });
    expect(send.mock.calls[0][1]).toBe(AUDIO_NOTE);
    expect(chat).not.toHaveBeenCalled();

    const second = await handleInboundEvent(await incoming(audio), deps());
    expect(second).toMatchObject({ action: "HANDOFF", replied: false });
    expect(send).toHaveBeenCalledTimes(1);

    await resumeBot(companyId);
    const image = await handleInboundEvent(await incoming("[imagem recebida]"), deps());
    expect(image).toMatchObject({ action: "HANDOFF" });
  });

  it("o Claude pede HANDOFF: a mensagem educada vai e o bot silencia até você retomar", async () => {
    chat.mockResolvedValue(ok("Vou pedir para o responsável te chamar.", "HANDOFF", "Perguntou o valor"));

    const r = await handleInboundEvent(await incoming("Quanto custa?"), deps());

    expect(r).toMatchObject({ action: "HANDOFF", replied: true });
    expect(send).toHaveBeenCalledTimes(1);
    expect(await handoffReason()).toBe("Perguntou o valor");

    const next = await handleInboundEvent(await incoming("Alô?"), deps());
    expect(next).toEqual({ action: "SILENT", reason: "conversa está com você" });
    expect(send).toHaveBeenCalledTimes(1);

    await resumeBot(companyId);
    chat.mockResolvedValue(ok("Voltei!"));
    expect(await handleInboundEvent(await incoming("Pode ser"), deps())).toMatchObject({ action: "REPLIED" });
  });

  it("HANDOFF sem motivo é resposta inválida: nada é enviado e a conversa passa para você", async () => {
    chat.mockResolvedValue(ok("Já aviso o responsável.", "HANDOFF", null));

    const r = await handleInboundEvent(await incoming("Preciso falar com um humano"), deps());

    expect(r).toMatchObject({ action: "HANDOFF", replied: false });
    expect(send).not.toHaveBeenCalled();
    expect(await handoffReason()).toMatch(/não conseguiu escrever/);
  });

  it("quem aceita conversar (BOOK_MEETING): o bot responde e entrega para você marcar o horário", async () => {
    chat.mockResolvedValue(ok("Que bom! Posso te mostrar em 15 minutos?", "BOOK_MEETING"));

    const r = await handleInboundEvent(await incoming("Pode ser, me explica"), deps());

    expect(r).toMatchObject({ action: "HANDOFF", reason: "reunião", replied: true });
    expect(await handoffReason()).toMatch(/combinar o horário/);
  });

  it("limites: respostas seguidas por conversa e respostas por dia", async () => {
    await setSetting("bot_max_replies", "2");

    await handleInboundEvent(await incoming("a"), deps());
    await handleInboundEvent(await incoming("b"), deps());
    const third = await handleInboundEvent(await incoming("c"), deps());

    expect(third).toMatchObject({ action: "HANDOFF", replied: false });
    expect(send).toHaveBeenCalledTimes(2);
    expect(await handoffReason()).toMatch(/respondeu 2 vezes seguidas/);

    await resumeBot(companyId);
    await setSetting("bot_max_replies", "10");
    await setSetting("bot_daily_limit", "2");

    const daily = await handleInboundEvent(await incoming("d"), deps());
    expect(daily).toMatchObject({ action: "HANDOFF" });
    expect(await handoffReason()).toMatch(/Limite diário/);
  });

  it("fora do horário configurado: não responde e avisa você", async () => {
    await setSetting("bot_hours_start", "7");
    await setSetting("bot_hours_end", "22");

    const night = await handleInboundEvent(await incoming("oi"), deps({ now: () => new Date("2026-10-14T02:30:00Z") })); // 23h30 BRT

    expect(night).toMatchObject({ action: "HANDOFF", replied: false });
    expect(send).not.toHaveBeenCalled();
    expect(await handoffReason()).toMatch(/Fora do horário do bot/);
  });

  it("duas mensagens seguidas: só a ÚLTIMA gera resposta", async () => {
    const first = await incoming("Oi");
    const sleep = vi.fn().mockImplementationOnce(async () => {
      // a 2ª mensagem chega (e é importada pela sua própria execução) durante a espera
      await recordIncomingMessage(companyId, "Tudo bem? Queria saber mais");
    });

    const r = await handleInboundEvent(first, deps({ sleep }));

    expect(r).toEqual({ action: "SILENT", reason: "chegou outra mensagem: ela responde" });
    expect(send).not.toHaveBeenCalled();
  });

  it("falha ao enviar: o rascunho é descartado, nada vai ao histórico como enviado e a conversa passa para você", async () => {
    send.mockRejectedValue(new Error("Evolution fora do ar"));

    const r = await handleInboundEvent(await incoming("Oi"), deps());

    expect(r).toMatchObject({ action: "HANDOFF", replied: false });
    expect(await botMessages()).toEqual([]);
    expect(await handoffReason()).toMatch(/Falha ao enviar pelo WhatsApp: Evolution fora do ar/);
  });

  it("a IA falha ou escreve algo proibido: o bot não envia e passa para você", async () => {
    chat.mockResolvedValue(ok("Fazemos por R$ 2.000 ao mês", "CONTINUE"));

    const r = await handleInboundEvent(await incoming("Quanto é?"), deps());

    expect(r).toMatchObject({ action: "HANDOFF", replied: false });
    expect(send).not.toHaveBeenCalled();
    expect(await handoffReason()).toMatch(/não conseguiu escrever/);
  });

  it("empresa perdida, cliente ou em proposta é conversa sua: o bot não fala", async () => {
    await markLost(prospectId, "PRICE");

    const r = await handleInboundEvent(await incoming("Mudei de ideia"), deps());

    expect(r).toEqual({ action: "SILENT", reason: "etapa do funil é conversa sua" });
    expect(send).not.toHaveBeenCalled();
  });

  it("o mesmo evento entregue duas vezes é tratado uma vez", async () => {
    const event = await incoming("Oi");

    await handleInboundEvent(event, deps());
    const again = await handleInboundEvent(event, deps());

    expect(again).toMatchObject({ action: "NOT_IMPORTED", reason: "SKIPPED" });
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe("travas de segurança do bot", () => {
  it("voltar para o WhatsApp oficial (Meta) desliga o bot, mesmo com a opção marcada", async () => {
    await setSetting("whatsapp_provider", "META");

    expect(await handleInboundEvent(await incoming("Oi"), deps())).toEqual({ action: "OFF" });
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    ["marcou 'não contatar'", () => suppressCompany(companyId, "teste"), "não contatar"],
    ["desligou o bot", () => setSetting("bot_auto_reply", "0"), "bot desligado"],
    ["mudou a etapa do funil", () => markLost(prospectId, "PRICE"), "etapa do funil é conversa sua"],
  ])("você %s enquanto o Claude escrevia: nada é enviado", async (_n, act, reason) => {
    chat.mockImplementation(async () => {
      await act();

      return ok("Olá!");
    });

    expect(await handleInboundEvent(await incoming("Oi"), deps())).toEqual({ action: "SILENT", reason });
    expect(send).not.toHaveBeenCalled();
    expect(await botMessages()).toEqual([]);
  });

  it.each(["Sair, por favor", "quero sair", "SAIR obrigado", "me tira dessa lista", "Boa tarde, sair"])(
    "'%s' é pedido de parar: suprime e não chama a IA",
    async (text) => {
      await handleInboundEvent(await incoming(text), deps());

      expect(await isCompanySuppressed(companyId)).toBe(true);
      expect(chat).not.toHaveBeenCalled();
    },
  );

  it.each(["prefiro que vocês removam meu contato", "como faço pra sair disso?"])(
    "'%s' não suprime sozinho, mas também não recebe resposta automática",
    async (text) => {
      expect(await handleInboundEvent(await incoming(text), deps())).toMatchObject({ action: "HANDOFF", replied: false });
      expect(await isCompanySuppressed(companyId)).toBe(false);
      expect(send).not.toHaveBeenCalled();
    },
  );

  it("mensagem entregue com horas de atraso (número reconectado) vai para você", async () => {
    const event = { ...(await incoming("Oi")), event_at: "2026-10-13T03:00:00Z" };

    expect(await handleInboundEvent(event, deps())).toMatchObject({ action: "HANDOFF", replied: false });
    expect(send).not.toHaveBeenCalled();
    expect(await handoffReason()).toMatch(/Mensagem antiga/);
  });

  it("depois do aviso de áudio, a primeira resposta ainda se identifica como assistente virtual", async () => {
    await handleInboundEvent(await incoming("[áudio recebido: abra no WhatsApp para ouvir]"), deps());
    await handleInboundEvent(await incoming("Como funciona?"), deps());

    expect(send.mock.calls[1][1]).toMatch(/— Assistente virtual da /);
  });

  it("o bot respondeu e passou para você: a conversa aparece como 'aguardando você'", async () => {
    chat.mockResolvedValue(ok("Que bom! Vamos marcar?", "BOOK_MEETING"));
    await handleInboundEvent(await incoming("Quero conversar"), deps());

    expect((await listConversationSummaries())[0].awaitingReply).toBe(true);

    await resumeBot(companyId);
    expect((await listConversationSummaries())[0].awaitingReply).toBe(false);
  });

  it("respostas do bot não gastam o limite diário da fila de primeiros contatos", async () => {
    await handleInboundEvent(await incoming("Oi"), deps());

    expect(await botMessages()).toHaveLength(1);
    expect(await countSentToday()).toBe(0);
  });
});

describe("você respondeu pelo celular", () => {
  const human = (body: string, wamid = "h1") => ({ phone: PHONE, body, wamid });

  it("mensagem que não partiu do app nem do bot: entra no histórico e o bot silencia", async () => {
    const r = await handleHumanTakeover(human("Oi, aqui é o Júlio, posso ajudar?"), deps(), 0);

    expect(r).toEqual({ action: "TAKEOVER" });

    const thread = await loadThread(companyId);
    expect(thread.messages.map((m) => [m.direction, m.author, m.body])).toEqual([["OUT", "HUMAN", "Oi, aqui é o Júlio, posso ajudar?"]]);
    expect(thread.conversation?.handoff_reason).toMatch(/respondeu pelo celular/);

    // e o bot não responde mais nessa conversa
    expect(await handleInboundEvent(await incoming("Pode ser"), deps())).toEqual({ action: "SILENT", reason: "conversa está com você" });
  });

  it("mensagem enviada pelo próprio bot (mesmo ID ou mesmo texto) não é 'você assumiu'", async () => {
    await handleInboundEvent(await incoming("Oi"), deps());
    const sentText = send.mock.calls[0][1] as string;

    expect(await handleHumanTakeover(human("qualquer coisa", "wamid-out-1"), deps(), 0)).toEqual({ action: "OURS" });
    expect(await handleHumanTakeover(human(sentText, "outro-id"), deps(), 0)).toEqual({ action: "OURS" });
    expect(await handoffReason()).toBeNull();
  });

  it("número que não é de empresa em abordagem é ignorado; retomar o bot limpa a pausa", async () => {
    expect(await handleHumanTakeover({ phone: "5511977776666", body: "oi", wamid: "x" }, deps(), 0)).toEqual({ action: "UNKNOWN" });

    await handleHumanTakeover(human("Olá"), deps(), 0);
    await resumeBot(companyId);

    expect(await handoffReason()).toBeNull();
  });
});

describe("horário de Brasília", () => {
  it("calcula a hora e o início do dia em Brasília", () => {
    expect(hourInBrazil(new Date("2026-10-13T15:00:00Z"))).toBe(12);
    expect(hourInBrazil(new Date("2026-10-14T02:30:00Z"))).toBe(23);
    expect(startOfDayBrazilIso(new Date("2026-10-14T02:30:00Z"))).toBe("2026-10-13T03:00:00.000Z");
    expect(startOfDayBrazilIso(new Date("2026-10-13T15:00:00Z"))).toBe("2026-10-13T03:00:00.000Z");
  });
});
