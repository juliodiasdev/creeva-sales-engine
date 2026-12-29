/**
 * Cliente da Evolution API v2 (gateway de WhatsApp). Sem dependências: roda no app, nos
 * testes e nas Edge Functions do Supabase (Deno). Os formatos seguem a documentação oficial;
 * onde ela não é clara (corpo do envio, webhook), o cliente tenta o outro formato uma vez.
 *
 * Importante: a Evolution API NÃO é a API oficial da Meta. Ela usa o protocolo do WhatsApp
 * Web, e o WhatsApp pode restringir números que enviam mensagens em massa para quem não pediu.
 */

export interface EvolutionConfig {
  /** Endereço do servidor, ex.: https://evolution.suaempresa.com.br */
  baseUrl: string;
  /** Chave global (AUTHENTICATION_API_KEY) ou da instância. */
  apiKey: string;
  instance: string;
}

export class EvolutionError extends Error {
  constructor(
    message: string,
    readonly status: number | null = null,
    readonly code: string | null = null,
  ) {
    super(message);
    this.name = "EvolutionError";
  }
}

export type ConnectionState = "open" | "connecting" | "close" | "unknown";

type Fetch = typeof fetch;

const TIMEOUT_MS = 25_000;

export const normalizeBaseUrl = (url: string): string => url.trim().replace(/\/+$/, "");

/** Número só com dígitos (com DDI). */
export const digits = (value: string): string => value.replace(/\D/g, "");

/** Texto em português para as falhas mais comuns da Evolution API. */
export function describeEvolutionError(status: number | null, body: unknown): string {
  const data = (body ?? {}) as Record<string, any>;
  const detail = String(
    data.response?.message?.[0] ?? data.message ?? data.error ?? data.response?.message ?? "",
  ).slice(0, 300);

  if (status === 503 && /LICENSE_REQUIRED/i.test(JSON.stringify(data))) {
    return "A Evolution API (versão 2.4 ou mais nova) pede ativação de licença. Ative a licença no painel dela ou use uma versão anterior (2.3.x).";
  }

  // "This name ... is already in use" (403) ao criar uma instância que já existe.
  if ((status === 400 || status === 403) && /already (in use|exists)|já existe/i.test(detail)) {
    return "Essa instância já existe na Evolution API.";
  }

  if (status === 401 || status === 403) {
    return "A Evolution API recusou a chave (apikey). Confira a chave global ou da instância.";
  }

  if (status === 404) {
    return /instance/i.test(detail)
      ? "Essa instância não existe na Evolution API. Crie a instância (ou confira o nome)."
      : "Endereço não encontrado na Evolution API. Confira a URL do servidor e a versão (v2).";
  }

  if (status !== null && status >= 500) {
    return `A Evolution API falhou (${status})${detail ? `: ${detail}` : ""}. Veja os logs do servidor dela.`;
  }

  return `A Evolution API recusou o pedido${status ? ` (${status})` : ""}${detail ? `: ${detail}` : ""}.`;
}

export interface EvoResponse<T = any> {
  status: number;
  ok: boolean;
  data: T;
}

/** Uma chamada HTTP à Evolution API. Rede fora do ar vira erro em português. */
export async function evoRequest<T = any>(
  cfg: EvolutionConfig,
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: string,
  body?: unknown,
  fetchImpl: Fetch = fetch,
): Promise<EvoResponse<T>> {
  if (!cfg.baseUrl || !cfg.apiKey) {
    throw new EvolutionError("A Evolution API ainda não está configurada (endereço e chave).");
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    const res = await fetchImpl(`${normalizeBaseUrl(cfg.baseUrl)}${path}`, {
      method,
      headers: {
        apikey: cfg.apiKey,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });

    const data = (await res.json().catch(() => ({}))) as T;

    return { status: res.status, ok: res.ok, data };
  } catch (err) {
    throw new EvolutionError(
      controller.signal.aborted
        ? "A Evolution API demorou demais para responder."
        : `Não foi possível falar com a Evolution API (${err instanceof Error ? err.message : "falha de rede"}). Confira o endereço do servidor.`,
      null,
      controller.signal.aborted ? "TIMEOUT" : null,
    );
  } finally {
    clearTimeout(timer);
  }
}

function must<T>(res: EvoResponse<T>): T {
  if (res.ok) return res.data;

  const code = /LICENSE_REQUIRED/i.test(JSON.stringify(res.data)) ? "LICENSE_REQUIRED" : null;

  throw new EvolutionError(describeEvolutionError(res.status, res.data), res.status, code);
}

const enc = encodeURIComponent;

/** Estado da conexão do WhatsApp da instância. */
export async function getConnectionState(
  cfg: EvolutionConfig,
  fetchImpl?: Fetch,
): Promise<ConnectionState> {
  const data = must(
    await evoRequest<{ instance?: { state?: string }; state?: string }>(
      cfg,
      "GET",
      `/instance/connectionState/${enc(cfg.instance)}`,
      undefined,
      fetchImpl,
    ),
  );

  const state = String(data?.instance?.state ?? data?.state ?? "");

  return state === "open" || state === "connecting" || state === "close" ? state : "unknown";
}

export interface QrResult {
  /** data:image/png;base64,... pronto para <img>. */
  qr: string | null;
  /** Código de pareamento (quando a versão devolve). */
  pairingCode: string | null;
}

/** Pede o QR Code para conectar o WhatsApp (WhatsApp → Aparelhos conectados). */
export async function connectInstance(cfg: EvolutionConfig, fetchImpl?: Fetch): Promise<QrResult> {
  const data = must(
    await evoRequest<{ base64?: string; pairingCode?: string | null; qrcode?: { base64?: string } }>(
      cfg,
      "GET",
      `/instance/connect/${enc(cfg.instance)}`,
      undefined,
      fetchImpl,
    ),
  );

  const qr = data?.base64 ?? data?.qrcode?.base64 ?? null;

  return {
    qr: typeof qr === "string" && qr.startsWith("data:image") ? qr : qr ? `data:image/png;base64,${qr}` : null,
    pairingCode: typeof data?.pairingCode === "string" ? data.pairingCode : null,
  };
}

/** Número conectado na instância (null quando a Evolution não informa). */
export async function getOwnerNumber(cfg: EvolutionConfig, fetchImpl?: Fetch): Promise<string | null> {
  const data = must(
    await evoRequest<any>(cfg, "GET", `/instance/fetchInstances?instanceName=${enc(cfg.instance)}`, undefined, fetchImpl),
  );
  const jid = (Array.isArray(data) ? data[0] : data)?.ownerJid;

  return typeof jid === "string" ? digits(jid.split("@")[0].split(":")[0]) || null : null;
}

/** Eventos que o bot usa. */
export const WEBHOOK_EVENTS = [
  "MESSAGES_UPSERT",
  "SEND_MESSAGE",
  "MESSAGES_UPDATE",
  "CONNECTION_UPDATE",
  "QRCODE_UPDATED",
];

/** Cria a instância (se ainda não existir) já com o webhook configurado. */
export async function createInstance(
  cfg: EvolutionConfig,
  webhook?: { url: string; secret: string },
  fetchImpl?: Fetch,
): Promise<void> {
  must(
    await evoRequest(
      cfg,
      "POST",
      "/instance/create",
      {
        instanceName: cfg.instance,
        integration: "WHATSAPP-BAILEYS",
        qrcode: true,
        ...(webhook
          ? {
              webhook: {
                enabled: true,
                url: webhook.url,
                events: WEBHOOK_EVENTS,
                headers: { "x-webhook-secret": webhook.secret },
              },
            }
          : {}),
      },
      fetchImpl,
    ),
  );
}

/**
 * Aponta o webhook da instância para a função do Supabase. O segredo vai SÓ no cabeçalho:
 * na URL ele ficaria escrito nos registros de acesso do servidor.
 */
export async function setWebhook(
  cfg: EvolutionConfig,
  webhook: { url: string; secret: string },
  fetchImpl?: Fetch,
): Promise<void> {
  const flat = {
    enabled: true,
    url: webhook.url,
    events: WEBHOOK_EVENTS,
    headers: { "x-webhook-secret": webhook.secret },
    base64: false,
  };
  const path = `/webhook/set/${enc(cfg.instance)}`;

  let res = await evoRequest(cfg, "POST", path, flat, fetchImpl);

  // Versões 2.0–2.2 esperavam o corpo dentro de "webhook".
  if (res.status === 400) {
    res = await evoRequest(cfg, "POST", path, { webhook: flat }, fetchImpl);
  }

  must(res);
}

export interface NumberCheck {
  number: string;
  exists: boolean;
}

/** Quais números têm WhatsApp. `number` vem no formato certo (com ou sem o 9º dígito). */
export async function checkNumbers(
  cfg: EvolutionConfig,
  numbers: string[],
  fetchImpl?: Fetch,
): Promise<NumberCheck[]> {
  const data = must(
    await evoRequest<NumberCheck[] | { numbers?: NumberCheck[] }>(
      cfg,
      "POST",
      `/chat/whatsappNumbers/${enc(cfg.instance)}`,
      { numbers: numbers.map(digits) },
      fetchImpl,
    ),
  );

  const list = Array.isArray(data) ? data : (data?.numbers ?? []);

  return list.map((n: any) => ({
    number: digits(String(n?.number ?? n?.jid ?? "")),
    exists: n?.exists === true,
  }));
}

export interface SentText {
  /** ID da mensagem no WhatsApp; null quando a versão não devolve. */
  id: string | null;
}

/** Atraso (ms) de "digitando…" proporcional ao tamanho: parece conversa, não robô. */
export const typingDelayMs = (text: string): number =>
  Math.min(7000, Math.max(1500, Math.round(text.length * 35)));

/**
 * Envia um texto. A documentação mostra o texto em `textMessage.text`; as versões 2.x usam
 * `text`. O primeiro pedido leva os dois; se a API recusar (400), tenta cada formato sozinho.
 */
export async function sendText(
  cfg: EvolutionConfig,
  to: string,
  text: string,
  options: { delayMs?: number } = {},
  fetchImpl?: Fetch,
): Promise<SentText> {
  // "…@lid": contato com o número oculto, a Evolution aceita o identificador inteiro.
  const number = to.endsWith("@lid") ? to : digits(to);

  if (!to.endsWith("@lid") && (number.length < 10 || number.length > 15)) {
    throw new EvolutionError("Número de destino inválido.");
  }

  if (!text.trim()) throw new EvolutionError("A mensagem não pode ficar vazia.");

  const base = { number, delay: options.delayMs ?? typingDelayMs(text), linkPreview: false };
  const path = `/message/sendText/${enc(cfg.instance)}`;
  const attempts = [
    { ...base, text, textMessage: { text } },
    { ...base, text },
    { ...base, textMessage: { text } },
  ];

  let res: EvoResponse | null = null;

  for (const body of attempts) {
    try {
      res = await evoRequest(cfg, "POST", path, body, fetchImpl);
    } catch (err) {
      // Sem resposta não dá para saber se saiu: quem lê precisa conferir antes de repetir.
      if (err instanceof EvolutionError && err.code === "TIMEOUT") {
        throw new EvolutionError(
          "A Evolution API demorou demais para responder: a mensagem PODE ter sido enviada. Confira no WhatsApp antes de enviar de novo.",
          null,
          "TIMEOUT",
        );
      }

      throw err;
    }

    if (res.status !== 400) break;
  }

  const data = must(res!) as { key?: { id?: string }; id?: string };

  return { id: data?.key?.id ?? data?.id ?? null };
}

export interface MediaFile {
  base64: string;
  mimetype: string;
  fileName: string | null;
}

/** Baixa o arquivo (foto, áudio, documento…) de uma mensagem recebida. */
export async function downloadMedia(cfg: EvolutionConfig, message: unknown, fetchImpl?: Fetch): Promise<MediaFile> {
  const data = must(
    await evoRequest<{ base64?: string; mimetype?: string; fileName?: string }>(
      cfg,
      "POST",
      `/chat/getBase64FromMediaMessage/${enc(cfg.instance)}`,
      { message, convertToMp4: false },
      fetchImpl,
    ),
  );

  if (!data?.base64) throw new EvolutionError("O WhatsApp não tem mais este arquivo.");

  return { base64: data.base64, mimetype: data.mimetype ?? "application/octet-stream", fileName: data.fileName ?? null };
}

/** Desconecta o número (o mesmo que "Sair" em Aparelhos conectados). */
export async function deleteInstance(cfg: EvolutionConfig, fetchImpl?: Fetch): Promise<void> {
  must(await evoRequest(cfg, "DELETE", `/instance/delete/${enc(cfg.instance)}`, undefined, fetchImpl));
}

export async function logoutInstance(cfg: EvolutionConfig, fetchImpl?: Fetch): Promise<void> {
  must(await evoRequest(cfg, "DELETE", `/instance/logout/${enc(cfg.instance)}`, undefined, fetchImpl));
}

/** Agenda que a Evolution guardou do WhatsApp conectado. */
export async function listWaContacts(cfg: EvolutionConfig, fetchImpl?: typeof fetch): Promise<any[]> {
  const data = must(await evoRequest<any>(cfg, "POST", `/chat/findContacts/${enc(cfg.instance)}`, { where: {} }, fetchImpl));

  return Array.isArray(data) ? data : [];
}

/** Conversas, cada uma com a última mensagem. */
export async function listWaChats(cfg: EvolutionConfig, fetchImpl?: typeof fetch): Promise<any[]> {
  const data = must(await evoRequest<any>(cfg, "POST", `/chat/findChats/${enc(cfg.instance)}`, {}, fetchImpl));

  return Array.isArray(data) ? data : [];
}

/** Mensagens de uma conversa, das mais novas para as mais antigas. */
export async function listWaMessages(cfg: EvolutionConfig, remoteJid: string, limit: number, fetchImpl?: typeof fetch): Promise<any[]> {
  const data = must(
    await evoRequest<any>(cfg, "POST", `/chat/findMessages/${enc(cfg.instance)}`, { where: { key: { remoteJid } }, page: 1, offset: limit }, fetchImpl),
  );
  const list = data?.messages?.records ?? data?.messages ?? data;

  return Array.isArray(list) ? list : [];
}
