import * as cheerio from "cheerio";
import { httpFetch } from "../../lib/http";
import { recordApiUsage } from "../jobs/apiUsage.service";

import {
  extractWebsiteFacts,
  failedWebsiteFacts,
  mergeWebsiteFacts,
} from "./website.facts";

import type { WebsiteFacts } from "./website.facts";

const MAX_HTML_BYTES = 1_500_000;
const TIMEOUT_MS = 15_000;
const RETRY_DELAY_MS = 1_500;

// Navegador comum: muitos sites recusam User-Agent de robô e parecem "fora do ar" sem estar.
const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

function withProtocol(url: string): string {
  return /^https?:\/\//i.test(url) ? url : `https://${url}`;
}

async function fetchHtmlOnce(
  url: string,
): Promise<{ html: string; finalUrl: string; status: number; ms: number } | { error: string; status: number | null; finalUrl: string | null }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const started = Date.now();

  try {
    const response = await httpFetch(url, {
      signal: controller.signal,
      headers: { "User-Agent": BROWSER_UA, "Accept-Language": "pt-BR,pt;q=0.9" },
    });

    // Tempo até o servidor começar a responder, medido ANTES de gravar uso ou baixar o corpo.
    const responseMs = Date.now() - started;

    await recordApiUsage({
      provider: "WEBSITE",
      operation: "fetch",
    });

    const finalUrl = response.url || url;

    if (!response.ok) {
      return { error: `HTTP ${response.status}`, status: response.status, finalUrl };
    }

    const html = (await response.text()).slice(0, MAX_HTML_BYTES);

    return {
      html,
      finalUrl,
      status: response.status,
      ms: responseMs,
    };
  } catch (err) {
    return {
      error: err instanceof Error ? err.message : "Falha de rede",
      status: null,
      finalUrl: null,
    };
  } finally {
    clearTimeout(timer);
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Uma falha de REDE (sem resposta do servidor) é tentada de novo uma vez e, se o endereço
 * era https, também em http. Resposta HTTP de erro não é repetida: ela é a resposta do site.
 */
async function fetchHtml(url: string) {
  let result = await fetchHtmlOnce(url);

  if ("error" in result && result.status === null) {
    await sleep(RETRY_DELAY_MS);
    result = await fetchHtmlOnce(url);

    if ("error" in result && result.status === null && url.startsWith("https://")) {
      const plain = await fetchHtmlOnce(`http://${url.slice("https://".length)}`);

      if (!("error" in plain)) result = plain;
    }
  }

  return result;
}

/**
 * Busca a página inicial (e a página de contato, se houver) e extrai
 * fatos. HTML externo é tratado só como texto/DOM de leitura: nada é
 * renderizado nem executado.
 */
export async function crawlWebsite(
  rawUrl: string,
): Promise<WebsiteFacts> {
  const url = withProtocol(rawUrl.trim());

  const home = await fetchHtml(url);

  if ("error" in home) {
    return {
      ...failedWebsiteFacts(url, home.error, home.status),
      finalUrl: home.finalUrl,
      fetchedAt: new Date().toISOString(),
    };
  }

  const facts = {
    ...extractWebsiteFacts(home.html, {
      url,
      finalUrl: home.finalUrl,
      httpStatus: home.status,
    }),
    loadMs: home.ms,
    fetchedAt: new Date().toISOString(),
  };

  if (facts.contactPageUrl && facts.contactPageUrl !== home.finalUrl) {
    const contact = await fetchHtml(facts.contactPageUrl);

    if (!("error" in contact)) {
      return mergeWebsiteFacts(
        facts,
        extractWebsiteFacts(contact.html, {
          url: facts.contactPageUrl,
          finalUrl: contact.finalUrl,
          httpStatus: contact.status,
        }),
      );
    }
  }

  return facts;
}

/**
 * Abre uma página só para CONFERIR um dado citado pela busca com IA.
 * Devolve o HTML (para ver links) e o texto visível; null se não abrir.
 */
export async function fetchPageText(
  url: string,
): Promise<{ html: string; text: string } | null> {
  const result = await fetchHtml(withProtocol(url));

  if ("error" in result) return null;

  const $ = cheerio.load(result.html);

  $("script, style, noscript").remove();

  return { html: result.html, text: $("body").text().replace(/\s+/g, " ").trim() };
}
