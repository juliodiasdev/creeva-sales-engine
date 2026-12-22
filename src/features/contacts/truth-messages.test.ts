import { describe, expect, it } from "vitest";

import { claimsPersonalExperience, claimsResearch, forbiddenContent } from "../../lib/contentGuard";
import { validateDraft } from "../agent/agent.validation";
import { validateOutreach, validatePlan } from "../ai/ai.validation";
import { verifyAgainstPage } from "../enrichment/findings.validation";
import type { Finding } from "../enrichment/findings.validation";
import type { ServiceMatch } from "../services/offers.engine";
import { buildTemplateApproaches } from "./approaches.engine";

const base = { companyName: "Clínica Sorriso", segment: "Odontologia", agency: "Creava Digital", seller: "Júlio" };
const ALL = ["WHATSAPP", "INSTAGRAM", "EMAIL", "PHONE", "LINKEDIN"] as never;

const match = (signal: string): ServiceMatch =>
  ({ key: "SITE_LOJA", score: 5, reasons: ["r"], signals: [signal] }) as unknown as ServiceMatch;

const FALSE_CLAIMS = /Conheci|achei interessante|Vi o perfil|Dei uma olhada|Vi que/;

describe("mensagens-modelo: nada que o app não sabe", () => {
  it("sem sinal nenhum, a abertura é neutra em todos os canais (ninguém 'conheceu' nem 'achou interessante')", () => {
    const out = buildTemplateApproaches({ ...base, matches: [], availableChannels: ALL });

    expect(out).toHaveLength(5);

    for (const a of out) expect(a.message, a.channel).not.toMatch(FALSE_CLAIMS);

    expect(out.find((a) => a.channel === "WHATSAPP")!.message).toMatch(/Estou entrando em contato com a Clínica Sorriso para me apresentar\./);
    expect(out.find((a) => a.channel === "PHONE")!.message).toMatch(/Queria me apresentar e entender como vocês captam clientes hoje/);
    expect(out.find((a) => a.channel === "LINKEDIN")!.message).toMatch(/Gostaria de me conectar com a Clínica Sorriso\./);
  });

  it("sem nome do vendedor, o e-mail não inventa um nome", () => {
    const email = buildTemplateApproaches({ ...base, seller: "", matches: [], availableChannels: ["EMAIL"] as never })[0].message;

    expect(email).toMatch(/Escrevo em nome da Creava Digital\./);
    expect(email).not.toMatch(/Meu nome é/);
  });

  it("com sinal, diz o que a checagem automática mostrou, sem 'não vi' nem 'não tem'", () => {
    for (const signal of ["NO_WHATSAPP", "NO_CLEAR_CTA", "NO_FORM", "WEAK_CONVERSION_PATH"]) {
      const msg = buildTemplateApproaches({ ...base, matches: [match(signal)], availableChannels: ["WHATSAPP"] as never })[0].message;

      expect(msg, signal).toMatch(/na página inicial do site/);
      expect(msg, signal).not.toMatch(/não vi|não achei|não tem/);
    }

    const owned = buildTemplateApproaches({ ...base, matches: [match("BROKEN_LINK")], availableChannels: ["PHONE"] as never })[0].message;
    expect(owned).toMatch(/Fiz uma checagem rápida e o site da empresa não abriu quando tentei acessar/);
  });
});

describe("guarda de conteúdo", () => {
  it("bloqueia prazo, tempo de mercado, 'já atendemos' e garantia", () => {
    for (const text of ["Entregamos em 15 dias", "Temos 10 anos de mercado", "Já atendemos várias clínicas", "Garantimos mais clientes", "em duas semanas"]) {
      expect(forbiddenContent(text), text).not.toBeNull();
    }

    expect(forbiddenContent("Posso te mostrar em uma conversa de 15 minutos?")).toBeNull();
  });

  it("separa 'vi sua mensagem' (normal numa conversa) de 'conheci/pesquisei a empresa' (inventado sem evidência)", () => {
    expect(claimsPersonalExperience("Vi que o site de vocês não tem formulário")).toBe(true);
    expect(claimsPersonalExperience("Conheci a empresa e achei ótima")).toBe(true);
    expect(claimsResearch("Vi sua mensagem agora, obrigado!")).toBe(false);
    expect(claimsResearch("Pesquisei o Instagram de vocês")).toBe(true);
  });
});

describe("IA: 'vi / conheci' só com evidência; hipótese vira pergunta", () => {
  it("mensagem da IA que diz ter visto a empresa sem evidência é rejeitada; com evidência passa", () => {
    expect(() => validateOutreach({ message: "Vi o site de vocês e gostei", evidence_used: [] }, ["NO_HTTPS"])).toThrow(/sem citar evidência/);
    expect(validateOutreach({ message: "Vi que o site abre sem HTTPS.", evidence_used: ["NO_HTTPS"] }, ["NO_HTTPS"]).evidence_used).toEqual(["NO_HTTPS"]);
  });

  it("no plano: abordagem com 'conheci' sem evidência cai; gargalo só de AUTOMATION_GAP exige pergunta", () => {
    const plan = validatePlan(
      {
        summary: "s", main_problem: "Sem evidência suficiente", opportunity: "o", recommended_offer: "r", outreach_angle: "a", confidence: 0.4,
        bottlenecks: [
          { title: "Atendimento sem automação", evidence: ["AUTOMATION_GAP"], service_key: "SISTEMA_AUTOMACAO", impact: "i", confidence: 0.4 },
          { title: "Atendimento sem automação", evidence: ["AUTOMATION_GAP"], service_key: "SISTEMA_AUTOMACAO", impact: "i", confidence: 0.4, question: "Como respondem fora do horário?" },
          { title: "Site sem HTTPS", evidence: ["NO_HTTPS"], service_key: "SITE_LOJA", impact: "i", confidence: 0.9 },
        ],
        approaches: [
          { channel: "WHATSAPP", service_key: null, angle: "a", message: "Conheci a empresa e gostei", evidence_used: [] },
          { channel: "WHATSAPP", service_key: null, angle: "a", message: "Olá! Gostaria de me apresentar.", evidence_used: [] },
        ],
      },
      { serviceKeys: ["SISTEMA_AUTOMACAO", "SITE_LOJA"], channels: ["WHATSAPP"], signalTypes: ["AUTOMATION_GAP", "NO_HTTPS"] },
    );

    expect(plan.analysis.main_problem).toBe("Sem evidência suficiente");
    expect(plan.bottlenecks.map((b) => [b.title, b.question ?? null])).toEqual([
      ["Atendimento sem automação", "Como respondem fora do horário?"],
      ["Site sem HTTPS", null],
    ]);
    expect(plan.approaches).toHaveLength(1);
    expect(plan.dropped).toBe(2);
  });

  it("rascunho do agente que diz ter pesquisado a empresa sem evidência é rejeitado; 'vi sua mensagem' passa", () => {
    expect(() => validateDraft({ message: "Pesquisei a empresa de vocês e vi um problema", intent: "CONTINUE", evidence_used: [] }, { signalTypes: [] })).toThrow(/pesquisou, visitou ou conhece/);
    expect(validateDraft({ message: "Vi sua mensagem, obrigado! Como posso ajudar?", intent: "CONTINUE", evidence_used: [] }, { signalTypes: [] }).intent).toBe("CONTINUE");
  });
});

describe("busca com IA: a página citada precisa ser DESTA empresa", () => {
  const f = (field: Finding["field"], value: string, sourceUrl = "https://diretorio.example/lista"): Finding =>
    ({ field, value, url: "x", sourceUrl, evidence: "e" }) as Finding;

  it("telefone numa página que não cita a empresa não é 'confirmado'", () => {
    const other = { html: "<p>Clínica Alfa (65) 99225-0342</p>", text: "Clínica Alfa (65) 99225-0342" };
    const own = { html: "<p>Clínica Sorriso (65) 99225-0342</p>", text: "Clínica Sorriso (65) 99225-0342" };

    expect(verifyAgainstPage(f("PHONE", "65992250342"), other, "Clínica Sorriso")).toBe(false);
    expect(verifyAgainstPage(f("PHONE", "65992250342"), own, "Clínica Sorriso")).toBe(true);
    expect(verifyAgainstPage(f("EMAIL", "a@sorriso.com.br"), { html: "a@sorriso.com.br", text: "contato" }, "Clínica Sorriso")).toBe(false);
  });

  it("perfil de rede só conta como ENDEREÇO da rede, com handle de 4+ letras e a página citando a empresa", () => {
    const page = (html: string) => ({ html, text: html.replace(/<[^>]+>/g, " ") });

    expect(verifyAgainstPage(f("INSTAGRAM", "clinicasorriso"), page(`<p>Clínica Sorriso</p><a href="https://www.instagram.com/clinicasorriso/">ig</a>`), "Clínica Sorriso")).toBe(true);
    expect(verifyAgainstPage(f("INSTAGRAM", "clinicasorriso"), page(`<p>Clínica Sorriso segue clinicasorriso</p>`), "Clínica Sorriso")).toBe(false);
    expect(verifyAgainstPage(f("INSTAGRAM", "abc"), page(`<p>Clínica Sorriso</p><a href="https://instagram.com/abc">x</a>`), "Clínica Sorriso")).toBe(false);
    expect(verifyAgainstPage(f("INSTAGRAM", "outraempresa"), page(`<p>Outra</p><a href="https://instagram.com/outraempresa">x</a>`), "Clínica Sorriso")).toBe(false);
  });
});
