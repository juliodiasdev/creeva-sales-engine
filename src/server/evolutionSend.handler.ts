import {
  EvolutionError,
  checkNumbers,
  connectInstance,
  createInstance,
  digits,
  getConnectionState,
  sendText,
  setWebhook,
} from "../features/evolution/evolution.api";
import type { EvolutionConfig } from "../features/evolution/evolution.api";
import { phoneVariants } from "../features/whatsapp/phone";

/**
 * Envio e administração da Evolution API pelo servidor: a chave da Evolution fica SÓ aqui
 * (segredos da função), nunca no app. Só quem está logado no app pode chamar.
 * Arquivo gerado por `npm run build:functions` — deixe "Verify JWT" LIGADO.
 */

export interface SendEnv {
  apiUrl: string;
  apiKey: string;
  instance: string;
  webhookSecret: string;
  supabaseUrl: string;
  anonKey: string;
  serviceKey: string;
}

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

export async function isLoggedInUser(
  authorization: string | null,
  env: SendEnv,
  fetchImpl: typeof fetch,
): Promise<boolean> {
  if (!authorization?.startsWith("Bearer ")) return false;

  const res = await fetchImpl(`${env.supabaseUrl}/auth/v1/user`, {
    headers: { apikey: env.anonKey, Authorization: authorization },
  });

  if (!res.ok) return false;

  const user = (await res.json()) as { id?: string; role?: string };

  return !!user?.id && user.role === "authenticated";
}

const rest = (env: SendEnv) => ({
  apikey: env.serviceKey,
  Authorization: `Bearer ${env.serviceKey}`,
  "Content-Type": "application/json",
});

/** O número está na lista de "não contatar"? (defesa extra: vale mesmo se o app falhar). */
async function isSuppressed(env: SendEnv, phone: string, fetchImpl: typeof fetch): Promise<boolean> {
  const values = phoneVariants(phone);

  if (values.length === 0) return false;

  const res = await fetchImpl(
    `${env.supabaseUrl}/rest/v1/suppressions?kind=eq.PHONE&value=in.(${values.join(",")})&select=id&limit=1`,
    { headers: rest(env) },
  );

  if (!res.ok) throw new Error("Não foi possível conferir a lista de não contatar.");

  return ((await res.json()) as unknown[]).length > 0;
}

const errorMessage = (err: unknown) => (err instanceof Error ? err.message : "Erro inesperado.");

export async function handleSendRequest(
  req: Request,
  env: SendEnv,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ ok: false, error: "Método não permitido." }, 405);

  if (!(await isLoggedInUser(req.headers.get("authorization"), env, fetchImpl))) {
    return json({ ok: false, error: "Faça login no app para usar o WhatsApp." }, 401);
  }

  let body: { action?: string; to?: string; text?: string; numbers?: string[]; delayMs?: number };

  try {
    body = await req.json();
  } catch {
    return json({ ok: false, error: "Pedido inválido." }, 400);
  }

  const configured = {
    url: !!env.apiUrl,
    key: !!env.apiKey,
    instance: !!env.instance,
    webhookSecret: !!env.webhookSecret,
  };

  if (body.action === "ping" && !(configured.url && configured.key && configured.instance)) {
    return json({ ok: true, configured, state: null });
  }

  if (!(configured.url && configured.key && configured.instance)) {
    return json({ ok: false, error: "Evolution API ainda não configurada no servidor (segredos da função)." }, 503);
  }

  const cfg: EvolutionConfig = { baseUrl: env.apiUrl, apiKey: env.apiKey, instance: env.instance };
  const webhookUrl = `${env.supabaseUrl}/functions/v1/evolution-webhook`;

  try {
    switch (body.action) {
      case "ping": {
        // Estado da conexão; falha de rede ou de chave vira texto, não erro da função.
        try {
          return json({ ok: true, configured, state: await getConnectionState(cfg, fetchImpl), webhookUrl });
        } catch (err) {
          return json({ ok: true, configured, state: null, error: errorMessage(err), webhookUrl });
        }
      }

      case "connect":
        return json({ ok: true, ...(await connectInstance(cfg, fetchImpl)) });

      case "create": {
        if (!env.webhookSecret) {
          return json({ ok: false, error: "Defina o segredo EVOLUTION_WEBHOOK_SECRET na função antes de criar a instância." }, 503);
        }

        try {
          await createInstance(cfg, { url: `${webhookUrl}?secret=${encodeURIComponent(env.webhookSecret)}`, secret: env.webhookSecret }, fetchImpl);
        } catch (err) {
          // Já existe: só garante o webhook.
          if (!/já existe/i.test(errorMessage(err))) throw err;
        }

        await setWebhook(cfg, { url: webhookUrl, secret: env.webhookSecret }, fetchImpl);

        return json({ ok: true });
      }

      case "webhook": {
        if (!env.webhookSecret) {
          return json({ ok: false, error: "Defina o segredo EVOLUTION_WEBHOOK_SECRET na função." }, 503);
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

        if (to.length < 10 || to.length > 15) return json({ ok: false, error: "Número de destino inválido." }, 400);
        if (!text || text.length > 4000) return json({ ok: false, error: "A mensagem deve ter de 1 a 4000 caracteres." }, 400);

        if (await isSuppressed(env, to, fetchImpl)) {
          return json({ ok: false, error: "Este número pediu para não ser contatado." }, 403);
        }

        const sent = await sendText(cfg, to, text, { delayMs: typeof body.delayMs === "number" ? body.delayMs : undefined }, fetchImpl);
        const now = new Date();

        // Registra o envio: é o que diferencia "o app mandou" de "você respondeu pelo celular".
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
            event_at: now.toISOString(),
          }),
        }).catch(() => undefined);

        return json({ ok: true, id: sent.id });
      }

      default:
        return json({ ok: false, error: "Ação desconhecida." }, 400);
    }
  } catch (err) {
    const status = err instanceof EvolutionError && err.code === "LICENSE_REQUIRED" ? 503 : 502;

    return json({ ok: false, error: errorMessage(err), code: err instanceof EvolutionError ? err.code : null }, status);
  }
}
