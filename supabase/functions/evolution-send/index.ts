// Envia mensagens e administra a Evolution API (conectar, webhook). Deixe "Verify JWT" LIGADO.
//
// ARQUIVO GERADO por `npm run build:functions` a partir do código do app: não edite aqui.
// Autossuficiente: cole no editor de Edge Functions do Supabase.
// Segredos (Edge Functions → Secrets): EVOLUTION_API_URL, EVOLUTION_API_KEY, EVOLUTION_INSTANCE, EVOLUTION_WEBHOOK_SECRET
// O Supabase já injeta SUPABASE_URL, SUPABASE_ANON_KEY e SUPABASE_SERVICE_ROLE_KEY.
// src/features/evolution/evolution.api.ts
var EvolutionError = class extends Error {
  constructor(message, status = null, code = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.name = "EvolutionError";
  }
  status;
  code;
};
var TIMEOUT_MS = 25e3;
var normalizeBaseUrl = (url) => url.trim().replace(/\/+$/, "");
var digits = (value) => value.replace(/\D/g, "");
function describeEvolutionError(status, body) {
  const data = body ?? {};
  const detail = String(
    data.response?.message?.[0] ?? data.message ?? data.error ?? data.response?.message ?? ""
  ).slice(0, 300);
  if (status === 503 && /LICENSE_REQUIRED/i.test(JSON.stringify(data))) {
    return "A Evolution API (vers\xE3o 2.4 ou mais nova) pede ativa\xE7\xE3o de licen\xE7a. Ative a licen\xE7a no painel dela ou use uma vers\xE3o anterior (2.3.x).";
  }
  if ((status === 400 || status === 403) && /already (in use|exists)|já existe/i.test(detail)) {
    return "Essa inst\xE2ncia j\xE1 existe na Evolution API.";
  }
  if (status === 401 || status === 403) {
    return "A Evolution API recusou a chave (apikey). Confira a chave global ou da inst\xE2ncia.";
  }
  if (status === 404) {
    return /instance/i.test(detail) ? "Essa inst\xE2ncia n\xE3o existe na Evolution API. Crie a inst\xE2ncia (ou confira o nome)." : "Endere\xE7o n\xE3o encontrado na Evolution API. Confira a URL do servidor e a vers\xE3o (v2).";
  }
  if (status !== null && status >= 500) {
    return `A Evolution API falhou (${status})${detail ? `: ${detail}` : ""}. Veja os logs do servidor dela.`;
  }
  return `A Evolution API recusou o pedido${status ? ` (${status})` : ""}${detail ? `: ${detail}` : ""}.`;
}
async function evoRequest(cfg, method, path, body, fetchImpl = fetch) {
  if (!cfg.baseUrl || !cfg.apiKey) {
    throw new EvolutionError("A Evolution API ainda n\xE3o est\xE1 configurada (endere\xE7o e chave).");
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetchImpl(`${normalizeBaseUrl(cfg.baseUrl)}${path}`, {
      method,
      headers: {
        apikey: cfg.apiKey,
        ...body === void 0 ? {} : { "Content-Type": "application/json" }
      },
      body: body === void 0 ? void 0 : JSON.stringify(body),
      signal: controller.signal
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, ok: res.ok, data };
  } catch (err) {
    throw new EvolutionError(
      controller.signal.aborted ? "A Evolution API demorou demais para responder." : `N\xE3o foi poss\xEDvel falar com a Evolution API (${err instanceof Error ? err.message : "falha de rede"}). Confira o endere\xE7o do servidor.`,
      null,
      controller.signal.aborted ? "TIMEOUT" : null
    );
  } finally {
    clearTimeout(timer);
  }
}
function must(res) {
  if (res.ok) return res.data;
  const code = /LICENSE_REQUIRED/i.test(JSON.stringify(res.data)) ? "LICENSE_REQUIRED" : null;
  throw new EvolutionError(describeEvolutionError(res.status, res.data), res.status, code);
}
var enc = encodeURIComponent;
async function getConnectionState(cfg, fetchImpl) {
  const data = must(
    await evoRequest(
      cfg,
      "GET",
      `/instance/connectionState/${enc(cfg.instance)}`,
      void 0,
      fetchImpl
    )
  );
  const state = String(data?.instance?.state ?? data?.state ?? "");
  return state === "open" || state === "connecting" || state === "close" ? state : "unknown";
}
async function connectInstance(cfg, fetchImpl) {
  const data = must(
    await evoRequest(
      cfg,
      "GET",
      `/instance/connect/${enc(cfg.instance)}`,
      void 0,
      fetchImpl
    )
  );
  const qr = data?.base64 ?? data?.qrcode?.base64 ?? null;
  return {
    qr: typeof qr === "string" && qr.startsWith("data:image") ? qr : qr ? `data:image/png;base64,${qr}` : null,
    pairingCode: typeof data?.pairingCode === "string" ? data.pairingCode : null
  };
}
var WEBHOOK_EVENTS = [
  "MESSAGES_UPSERT",
  "SEND_MESSAGE",
  "MESSAGES_UPDATE",
  "CONNECTION_UPDATE",
  "QRCODE_UPDATED"
];
async function createInstance(cfg, webhook, fetchImpl) {
  must(
    await evoRequest(
      cfg,
      "POST",
      "/instance/create",
      {
        instanceName: cfg.instance,
        integration: "WHATSAPP-BAILEYS",
        qrcode: true,
        ...webhook ? {
          webhook: {
            enabled: true,
            url: webhook.url,
            events: WEBHOOK_EVENTS,
            headers: { "x-webhook-secret": webhook.secret }
          }
        } : {}
      },
      fetchImpl
    )
  );
}
async function setWebhook(cfg, webhook, fetchImpl) {
  const url = `${webhook.url}${webhook.url.includes("?") ? "&" : "?"}secret=${enc(webhook.secret)}`;
  const flat = {
    enabled: true,
    url,
    events: WEBHOOK_EVENTS,
    headers: { "x-webhook-secret": webhook.secret },
    base64: false
  };
  const path = `/webhook/set/${enc(cfg.instance)}`;
  let res = await evoRequest(cfg, "POST", path, flat, fetchImpl);
  if (res.status === 400) {
    res = await evoRequest(cfg, "POST", path, { webhook: flat }, fetchImpl);
  }
  must(res);
}
async function checkNumbers(cfg, numbers, fetchImpl) {
  const data = must(
    await evoRequest(
      cfg,
      "POST",
      `/chat/whatsappNumbers/${enc(cfg.instance)}`,
      { numbers: numbers.map(digits) },
      fetchImpl
    )
  );
  const list = Array.isArray(data) ? data : data?.numbers ?? [];
  return list.map((n) => ({
    number: digits(String(n?.number ?? n?.jid ?? "")),
    exists: n?.exists === true
  }));
}
var typingDelayMs = (text) => Math.min(7e3, Math.max(1500, Math.round(text.length * 35)));
async function sendText(cfg, to, text, options = {}, fetchImpl) {
  const number = digits(to);
  if (number.length < 10 || number.length > 15) {
    throw new EvolutionError("N\xFAmero de destino inv\xE1lido.");
  }
  if (!text.trim()) throw new EvolutionError("A mensagem n\xE3o pode ficar vazia.");
  const base = { number, delay: options.delayMs ?? typingDelayMs(text), linkPreview: false };
  const path = `/message/sendText/${enc(cfg.instance)}`;
  const attempts = [
    { ...base, text, textMessage: { text } },
    { ...base, text },
    { ...base, textMessage: { text } }
  ];
  let res = null;
  for (const body of attempts) {
    try {
      res = await evoRequest(cfg, "POST", path, body, fetchImpl);
    } catch (err) {
      if (err instanceof EvolutionError && err.code === "TIMEOUT") {
        throw new EvolutionError(
          "A Evolution API demorou demais para responder: a mensagem PODE ter sido enviada. Confira no WhatsApp antes de enviar de novo.",
          null,
          "TIMEOUT"
        );
      }
      throw err;
    }
    if (res.status !== 400) break;
  }
  const data = must(res);
  return { id: data?.key?.id ?? data?.id ?? null };
}

// src/lib/normalize.ts
function normalizePhone(phone) {
  let digits2 = (phone ?? "").replace(/\D/g, "");
  if (/^0?(800|300|500|900)\d{6,8}$/.test(digits2)) return null;
  if (digits2.length > 11 && digits2.startsWith("55")) {
    digits2 = digits2.slice(2);
  }
  digits2 = digits2.replace(/^0+/, "");
  return digits2.length >= 10 && digits2.length <= 11 ? digits2 : null;
}

// src/features/whatsapp/phone.ts
function phoneVariants(raw) {
  const base = normalizePhone(raw);
  if (!base) return [];
  const variants = /* @__PURE__ */ new Set([base]);
  if (base.length === 10 && /[6-9]/.test(base[2])) {
    variants.add(`${base.slice(0, 2)}9${base.slice(2)}`);
  } else if (base.length === 11 && base[2] === "9") {
    variants.add(`${base.slice(0, 2)}${base.slice(3)}`);
  }
  return [...variants];
}

// src/server/evolutionSend.handler.ts
var CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS"
};
var json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
async function isLoggedInUser(authorization, env, fetchImpl) {
  if (!authorization?.startsWith("Bearer ")) return false;
  const res = await fetchImpl(`${env.supabaseUrl}/auth/v1/user`, {
    headers: { apikey: env.anonKey, Authorization: authorization }
  });
  if (!res.ok) return false;
  const user = await res.json();
  return !!user?.id && user.role === "authenticated";
}
var rest = (env) => ({
  apikey: env.serviceKey,
  Authorization: `Bearer ${env.serviceKey}`,
  "Content-Type": "application/json"
});
async function isSuppressed(env, phone, fetchImpl) {
  const values = phoneVariants(phone);
  if (values.length === 0) return false;
  const res = await fetchImpl(
    `${env.supabaseUrl}/rest/v1/suppressions?kind=eq.PHONE&value=in.(${values.join(",")})&select=id&limit=1`,
    { headers: rest(env) }
  );
  if (!res.ok) throw new Error("N\xE3o foi poss\xEDvel conferir a lista de n\xE3o contatar.");
  return (await res.json()).length > 0;
}
var errorMessage = (err) => err instanceof Error ? err.message : "Erro inesperado.";
async function handleSendRequest(req, env, fetchImpl = fetch) {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ ok: false, error: "M\xE9todo n\xE3o permitido." }, 405);
  if (!await isLoggedInUser(req.headers.get("authorization"), env, fetchImpl)) {
    return json({ ok: false, error: "Fa\xE7a login no app para usar o WhatsApp." }, 401);
  }
  let body;
  try {
    body = await req.json();
  } catch {
    return json({ ok: false, error: "Pedido inv\xE1lido." }, 400);
  }
  const configured = {
    url: !!env.apiUrl,
    key: !!env.apiKey,
    instance: !!env.instance,
    webhookSecret: !!env.webhookSecret
  };
  if (body.action === "ping" && !(configured.url && configured.key && configured.instance)) {
    return json({ ok: true, configured, state: null });
  }
  if (!(configured.url && configured.key && configured.instance)) {
    return json({ ok: false, error: "Evolution API ainda n\xE3o configurada no servidor (segredos da fun\xE7\xE3o)." }, 503);
  }
  const cfg = { baseUrl: env.apiUrl, apiKey: env.apiKey, instance: env.instance };
  const webhookUrl = `${env.supabaseUrl}/functions/v1/evolution-webhook`;
  try {
    switch (body.action) {
      case "ping": {
        try {
          return json({ ok: true, configured, state: await getConnectionState(cfg, fetchImpl), webhookUrl });
        } catch (err) {
          return json({ ok: true, configured, state: null, error: errorMessage(err), webhookUrl });
        }
      }
      case "connect":
        return json({ ok: true, ...await connectInstance(cfg, fetchImpl) });
      case "create": {
        if (!env.webhookSecret) {
          return json({ ok: false, error: "Defina o segredo EVOLUTION_WEBHOOK_SECRET na fun\xE7\xE3o antes de criar a inst\xE2ncia." }, 503);
        }
        try {
          await createInstance(cfg, { url: `${webhookUrl}?secret=${encodeURIComponent(env.webhookSecret)}`, secret: env.webhookSecret }, fetchImpl);
        } catch (err) {
          if (!/já existe/i.test(errorMessage(err))) throw err;
        }
        await setWebhook(cfg, { url: webhookUrl, secret: env.webhookSecret }, fetchImpl);
        return json({ ok: true });
      }
      case "webhook": {
        if (!env.webhookSecret) {
          return json({ ok: false, error: "Defina o segredo EVOLUTION_WEBHOOK_SECRET na fun\xE7\xE3o." }, 503);
        }
        await setWebhook(cfg, { url: webhookUrl, secret: env.webhookSecret }, fetchImpl);
        return json({ ok: true, webhookUrl });
      }
      case "check": {
        const numbers = (Array.isArray(body.numbers) ? body.numbers : []).map(String).slice(0, 50);
        return json({ ok: true, numbers: await checkNumbers(cfg, numbers, fetchImpl) });
      }
      case "send": {
        const to = digits(String(body.to ?? ""));
        const text = String(body.text ?? "").trim();
        if (to.length < 10 || to.length > 15) return json({ ok: false, error: "N\xFAmero de destino inv\xE1lido." }, 400);
        if (!text || text.length > 4e3) return json({ ok: false, error: "A mensagem deve ter de 1 a 4000 caracteres." }, 400);
        if (await isSuppressed(env, to, fetchImpl)) {
          return json({ ok: false, error: "Este n\xFAmero pediu para n\xE3o ser contatado." }, 403);
        }
        const sent = await sendText(cfg, to, text, { delayMs: typeof body.delayMs === "number" ? body.delayMs : void 0 }, fetchImpl);
        const now = /* @__PURE__ */ new Date();
        await fetchImpl(`${env.supabaseUrl}/rest/v1/whatsapp_events?on_conflict=wamid,direction,status`, {
          method: "POST",
          headers: { ...rest(env), Prefer: "resolution=ignore-duplicates,return=minimal" },
          body: JSON.stringify({
            wamid: sent.id ?? `app-${now.getTime()}-${Math.random().toString(36).slice(2, 8)}`,
            direction: "OUT",
            status: "sent",
            phone: to,
            body: text,
            processed: 1,
            event_at: now.toISOString()
          })
        }).catch(() => void 0);
        return json({ ok: true, id: sent.id });
      }
      default:
        return json({ ok: false, error: "A\xE7\xE3o desconhecida." }, 400);
    }
  } catch (err) {
    const status = err instanceof EvolutionError && err.code === "LICENSE_REQUIRED" ? 503 : 502;
    return json({ ok: false, error: errorMessage(err), code: err instanceof EvolutionError ? err.code : null }, status);
  }
}

// scripts/functions/evolution-send.entry.ts
Deno.serve(
  (req) => handleSendRequest(req, {
    apiUrl: Deno.env.get("EVOLUTION_API_URL") ?? "",
    apiKey: Deno.env.get("EVOLUTION_API_KEY") ?? "",
    instance: Deno.env.get("EVOLUTION_INSTANCE") ?? "",
    webhookSecret: Deno.env.get("EVOLUTION_WEBHOOK_SECRET") ?? "",
    supabaseUrl: Deno.env.get("SUPABASE_URL") ?? "",
    anonKey: Deno.env.get("SUPABASE_ANON_KEY") ?? "",
    serviceKey: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? ""
  })
);
