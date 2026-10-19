import { beforeEach, describe, expect, it, vi } from "vitest";

import { createMigratedTestDb } from "../../test/testDb";

vi.mock("../../lib/supabase", async () => {
  const { testClient } = await import("../../test/testDb");
  return { getSupabase: () => testClient() };
});
const httpFetch = vi.fn();
vi.mock("../../lib/http", () => ({ httpFetch: (...a: unknown[]) => httpFetch(...a) }));

import { isGenericHost, normalizePhone } from "../../lib/normalize";
import { segmentIs } from "../../lib/segment";
import { crawlWebsite } from "./website.crawler";
import { extractWebsiteFacts, isWhatsAppContactLink } from "./website.facts";
import { deriveSignals } from "../signals/signals.engine";
import { assessPresence } from "../presence/presence.engine";
import type { Company } from "../companies/company.types";

const page = (body: string, head = "") =>
  `<!doctype html><html><head><title>x</title><meta name="viewport" content="width=device-width">${head}</head><body>${body}</body></html>`;

const read = (html: string) =>
  extractWebsiteFacts(html, { url: "https://a.com.br", finalUrl: "https://a.com.br/", httpStatus: 200 });

const response = (status: number, body = "") =>
  ({ ok: status >= 200 && status < 300, status, url: "https://a.com.br/", text: async () => body }) as Response;

const company = (over: Partial<Company> = {}): Company =>
  ({ id: 1, name: "Clínica Sorriso", segment: "Odontologia", category: "Dentista", website: "https://a.com.br", phone: "(65) 3333-1111", address: "x", rating: 4.8, reviews_count: 120, ...over }) as Company;

describe("leitura do site: só dado verdadeiro", () => {
  it("copyright usa o MAIOR ano ('© 2012 - 2026' é 2026) e ignora scripts", () => {
    expect(read(page("<footer>© 2012 - 2026 Clínica</footer>")).copyrightYear).toBe(2026);
    expect(read(page("<footer>Copyright 2015–2024 · desenvolvido por X © 2019</footer>")).copyrightYear).toBe(2024);
    expect(read(page("<p>oi</p><script>var c='© 2001 x'</script>")).copyrightYear).toBeNull();
  });

  it("telefone e e-mail vêm só do texto visível, e e-mail colado a outro texto é descartado", () => {
    const facts = read(page(
      `<p>Fale: (65) 99225-0342 ou contato@clinica.com.br</p><p>privacidade@clinica.com.brPolítica de dados</p>`,
      `<script>var id=1234567890123; var t="65 99999 8888 x"</script><style>.a{content:"6599911 2233"}</style>`,
    ));

    expect(facts.phones.join(" ")).toMatch(/99225-0342/);
    expect(facts.phones.join(" ")).not.toMatch(/9999 8888|99911/);
    expect(facts.emails).toEqual(["contato@clinica.com"] .map(() => "contato@clinica.com.br"));
  });

  it("WhatsApp: número ou link curto contam; compartilhar e grupo não", () => {
    expect(isWhatsAppContactLink("https://wa.me/5565992250342")).toBe(true);
    expect(isWhatsAppContactLink("https://wa.link/abc123")).toBe(true);
    expect(isWhatsAppContactLink("https://wa.me/message/XYZ123")).toBe(true);
    expect(isWhatsAppContactLink("https://api.whatsapp.com/send?phone=5565992250342&text=oi")).toBe(true);
    expect(isWhatsAppContactLink("https://web.whatsapp.com/send?phone=5565992250342")).toBe(true);
    expect(isWhatsAppContactLink("https://wa.me/?text=veja%20este%20site")).toBe(false);
    expect(isWhatsAppContactLink("https://api.whatsapp.com/send?text=oi")).toBe(false);
    expect(isWhatsAppContactLink("whatsapp://send?text=oi")).toBe(false);
    expect(isWhatsAppContactLink("https://chat.whatsapp.com/convite")).toBe(false);
  });

  it("'Agende sua consulta' é convite, não agenda online; link de agendamento e ferramenta são", () => {
    expect(read(page(`<p>Agende sua consulta pelo WhatsApp</p><a href="https://wa.me/5565992250342">Agende sua consulta</a>`)).hasBooking).toBe(false);
    expect(read(page(`<a href="/agendamento-online">Agendar</a>`)).hasBooking).toBe(true);
    expect(read(page("<p>oi</p>", `<script src="https://assets.calendly.com/assets/external/widget.js"></script>`)).hasBooking).toBe(true);
  });

  it("loja online só com plataforma, carrinho ou finalização; a palavra solta não basta", () => {
    expect(read(page("<p>Veja nosso carrinho de ofertas e o checkout rápido do PIX</p>")).sellsOnline).toBe(false);
    expect(read(page("<button>Adicionar ao carrinho</button>")).sellsOnline).toBe(true);
    expect(read(page(`<a href="/checkout/">Finalizar</a>`)).sellsOnline).toBe(true);
    expect(read(page("<p>oi</p><script>var x='vtex'</script>")).sellsOnline).toBe(false);
  });

  it("Google Tag Manager sozinho não é Analytics; SDK do Facebook não é Pixel", () => {
    const gtm = read(page("<p>oi</p>", `<script src="https://www.googletagmanager.com/gtm.js?id=GTM-1"></script>`));
    expect(gtm.technologies).toContain("Google Tag Manager");
    expect(gtm.technologies).not.toContain("Google Analytics");

    const sdk = read(page("<p>oi</p>", `<script src="https://connect.facebook.net/pt_BR/sdk.js"></script>`));
    expect(sdk.technologies).not.toContain("Meta Pixel");

    const real = read(page("<p>oi</p>", `<script src="https://connect.facebook.net/en_US/fbevents.js"></script><script>gtag('config','G-1')</script>`));
    expect(real.technologies).toEqual(expect.arrayContaining(["Meta Pixel", "Google Analytics"]));
  });

  it("página montada por JavaScript é marcada e NÃO gera 'não achei botão, formulário ou WhatsApp'", () => {
    const spa = read(`<!doctype html><html><head><title>App</title><meta name="viewport" content="width=device-width"><script src="/a.js"></script><script src="/b.js"></script><script src="/c.js"></script></head><body><div id="root"></div></body></html>`);

    expect(spa.renderedByScript).toBe(true);

    const types = deriveSignals({ website: "https://a.com.br", rating: null, reviews_count: null }, spa, 2026).map((s) => s.type);
    expect(types).not.toEqual(expect.arrayContaining(["NO_WHATSAPP"]));
    expect(types).not.toContain("NO_CLEAR_CTA");
    expect(types).not.toContain("NO_FORM");
    expect(types).not.toContain("WEAK_CONVERSION_PATH");

    const r = assessPresence({ company: company(), channels: [], facts: spa, now: new Date("2026-10-13T12:00:00Z") });
    const site = r.dimensions.find((d) => d.key === "SITE")!;
    for (const id of ["site.cta", "site.whatsapp", "site.form"]) {
      expect(site.checks.find((c) => c.id === id)!.status).toBe("UNKNOWN");
    }
  });

  it("site com texto normal e sem botão continua gerando os sinais (a leitura vale)", () => {
    const text = "x ".repeat(400);
    const plain = read(page(`<p>${text}</p>`));

    expect(plain.renderedByScript).toBe(false);
    expect(deriveSignals({ website: "https://a.com.br", rating: null, reviews_count: null }, plain, 2026).map((s) => s.type)).toEqual(expect.arrayContaining(["NO_WHATSAPP", "NO_CLEAR_CTA", "NO_FORM"]));
  });
});

describe("endereços e telefones", () => {
  it("diretórios, marketplaces e encurtadores não são 'o site da empresa'; Google Sites é", () => {
    for (const url of ["https://www.ifood.com.br/delivery/x", "https://www.doctoralia.com.br/dr", "https://wa.link/abc", "https://www.tripadvisor.com.br/x"]) {
      expect(isGenericHost(url), url).toBe(true);
    }

    expect(isGenericHost("https://sites.google.com/view/clinica")).toBe(false);
    expect(isGenericHost("https://clinica.com.br")).toBe(false);
  });

  it("0800 não vira telefone com DDD 80", () => {
    expect(normalizePhone("0800 707 1234")).toBeNull();
    expect(normalizePhone("(65) 3333-1111")).toBe("6533331111");
  });

  it("segmento é por início de palavra e sem acento ('espanhol' não é spa)", () => {
    expect(segmentIs("BOOKING", { segment: "Escola de Espanhol" })).toBe(false);
    expect(segmentIs("BOOKING", { segment: "Spa e Estética" })).toBe(true);
    expect(segmentIs("RETAIL", { category: "Farmácia" })).toBe(true);
    expect(segmentIs("BOOKING", { segment: "Barbearia" })).toBe(true);
    expect(segmentIs("FOOD", { segment: "Restaurante" })).toBe(true);
  });
});

describe("leitura bloqueada não é site fora do ar", () => {
  beforeEach(async () => {
    httpFetch.mockReset();
    await createMigratedTestDb();
  });

  it("403: sem nova tentativa, marcada como bloqueada, sem sinal de site fora do ar, presença 'não medida'", async () => {
    httpFetch.mockResolvedValue(response(403));

    const facts = await crawlWebsite("a.com.br");

    expect(httpFetch).toHaveBeenCalledTimes(1);
    expect(facts).toMatchObject({ blocked: true, httpStatus: 403 });
    expect(facts.fetchedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect((httpFetch.mock.calls[0][1] as { headers: Record<string, string> }).headers["User-Agent"]).toMatch(/Mozilla\/5\.0/);

    expect(deriveSignals({ website: "https://a.com.br", rating: null, reviews_count: null }, facts, 2026).map((s) => s.type)).not.toContain("BROKEN_LINK");

    const r = assessPresence({ company: company(), channels: [], facts, now: new Date("2026-10-13T12:00:00Z") });
    const online = r.dimensions.find((d) => d.key === "SITE")!.checks.find((c) => c.id === "site.online")!;
    expect(online.status).toBe("UNKNOWN");
    expect(online.detail).toMatch(/recusou a leitura automática/);
    expect(r.blockers[0]).toMatch(/abra no navegador/);
  });

  it("falha de rede: tenta de novo e depois em http; só então vira 'não abriu', dito com cautela", async () => {
    httpFetch.mockRejectedValue(new Error("Failed to fetch"));
    vi.useFakeTimers();

    const pending = crawlWebsite("https://a.com.br");
    await vi.advanceTimersByTimeAsync(5_000);
    const facts = await pending;

    vi.useRealTimers();

    expect(httpFetch.mock.calls.map((c) => c[0])).toEqual(["https://a.com.br", "https://a.com.br", "http://a.com.br"]);
    expect(facts.error).toBe("Failed to fetch");

    const signal = deriveSignals({ website: "https://a.com.br", rating: null, reviews_count: null }, facts, 2026).find((s) => s.type === "BROKEN_LINK")!;
    expect(signal.evidence).toMatch(/não abriu na leitura automática .*mesmo após nova tentativa/);
  });

  it("falha na 1ª tentativa e sucesso na 2ª: o site está no ar", async () => {
    httpFetch.mockRejectedValueOnce(new Error("reset")).mockResolvedValue(response(200, page("<p>oi</p>")));
    vi.useFakeTimers();

    const pending = crawlWebsite("https://a.com.br");
    await vi.advanceTimersByTimeAsync(5_000);
    const facts = await pending;

    vi.useRealTimers();

    expect(facts.error).toBeNull();
    expect(facts.loadMs).not.toBeNull();
  });
});

describe("a nota só diz 'avançada' com o que foi medido", () => {
  const NOW = new Date("2026-10-13T12:00:00Z");
  const ch = (kind: string, value = "x", label: string | null = null) => ({ kind, value, label });
  const strong = [ch("PHONE", "6533331111"), ch("WHATSAPP", "65992250342", "confirmado no site"), ch("EMAIL", "c@a.com"), ch("INSTAGRAM", "a"), ch("FACEBOOK", "a"), ch("LINKEDIN", "company/a")];

  it("site cadastrado e nunca lido: nunca 'avançada' e a frase avisa que a avaliação é parcial", () => {
    const r = assessPresence({ company: company(), channels: strong, facts: null, now: NOW });

    expect(r.level).not.toBe("ADVANCED");
    expect(r.position).toMatch(/avaliação parcial: o site ainda não foi lido/);
    expect(r.moment).toBe("NEEDS_DATA");
  });

  it("revisão visual pendente aparece na frase; 'sem presença' diz 'encontrada'", () => {
    const html = page(`<img src="/a.webp" alt="logo" loading="lazy"><a href="https://wa.me/5565992250342">Fale conosco</a><a href="/privacidade">Política de privacidade</a><form></form><p>© 2026</p>`, `<meta name="description" content="d"><script src="https://www.googletagmanager.com/gtag/js"></script>`);
    const r = assessPresence({ company: company(), channels: strong, facts: read(html), now: NOW });

    expect(r.position).toMatch(/falta a revisão visual de Instagram, WhatsApp Business, Visual do site/);

    const none = assessPresence({ company: company({ website: null }), channels: [ch("PHONE")], facts: null, now: NOW });
    expect(none.level).toBe("NONE");
  });

  it("aviso leve (peso baixo) sozinho não vira 'hora de vender'", () => {
    const html = page(`<img src="/a.png" alt="" ><img src="/b.jpg" alt="foto"><a href="https://wa.me/5565992250342">Fale conosco</a><a href="/privacidade">Política de privacidade</a><form></form><p>© 2026</p><a href="/agendamento-online">Agendar</a>`, `<meta name="description" content="d"><script src="https://www.googletagmanager.com/gtag/js"></script>`);
    const r = assessPresence({ company: company(), channels: strong, facts: read(html), now: NOW });

    // só sobra o aviso das imagens (peso 1): nada pesado para vender
    expect(r.gaps.filter((g) => g.service).every((g) => g.status === "WARN" && g.weight < 3)).toBe(true);
    expect(r.moment).toBe("NO_GAP");
  });
});
