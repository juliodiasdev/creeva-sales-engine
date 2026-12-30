import { describeAnthropicError, loadClaudeKey } from "../features/ai/anthropic.client";
import type { ClaudeJson, ClaudeTurn } from "../features/ai/anthropic.client";
import { deliver, takeOver, writeAnswer } from "../features/bot/bot.service";
import type { Agent } from "../features/bot/agents";
import { MAX_INSTRUCTIONS, MODELS, loadBotSettings } from "../features/bot/bot.settings";
import { activateChannel, clearNextChannel, clearPreviousChannel, loadChannels, newChannelName, setNextChannel, setOwner } from "../features/chat/channel";
import { ensureContact, findContact } from "../features/chat/chat.repository";
import { parseTypedPhone } from "../features/chat/phone";
import { loadHistory, syncWhatsApp, wasSynced } from "../features/chat/sync";
import {
  EvolutionError,
  checkNumbers,
  connectInstance,
  createInstance,
  deleteInstance,
  downloadMedia,
  getConnectionState,
  getOwnerNumber,
  logoutInstance,
  sendText,
  setWebhook,
} from "../features/evolution/evolution.api";
import type { EvolutionConfig } from "../features/evolution/evolution.api";
import { getSupabase, unwrap } from "../lib/store";

import { randomSecret, readSecret, writeSecret } from "./secrets";

/**
 * Tudo o que o app pede ao servidor: enviar, conectar o WhatsApp, baixar arquivos, guardar a
 * chave do Claude e testar o bot. As chaves ficam SÓ aqui. Só quem está logado pode chamar.
 * Arquivo gerado por `npm run build:functions` — deixe "Verify JWT" LIGADO.
 */

export interface SendEnv {
  apiUrl: string;
  apiKey: string;
  instance: string;
  supabaseUrl: string;
  anonKey: string;
}

export interface SendDeps {
  fetchImpl: typeof fetch;
  claude: ClaudeJson;
}

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const refuse = (error: string, status = 400) => json({ ok: false, error }, status);

async function isLoggedInUser(authorization: string | null, env: SendEnv, fetchImpl: typeof fetch): Promise<boolean> {
  if (!authorization?.startsWith("Bearer ")) return false;

  const res = await fetchImpl(`${env.supabaseUrl}/auth/v1/user`, {
    headers: { apikey: env.anonKey, Authorization: authorization },
  });

  if (!res.ok) return false;

  const user = (await res.json()) as { id?: string; role?: string };

  return !!user?.id && user.role === "authenticated";
}

const errorMessage = (err: unknown) => (err instanceof Error ? err.message : "Erro inesperado.");

/** Cria um segredo novo, entrega à Evolution e só então passa a exigi-lo. */
async function renewWebhook(cfg: EvolutionConfig, url: string, fetchImpl: typeof fetch): Promise<void> {
  const secret = randomSecret();

  await setWebhook(cfg, { url, secret }, fetchImpl);
  await writeSecret("evolution_webhook_secret", secret);
}

/**
 * QR Code da conexão. Na Evolution, pedir /instance/connect com a conexão fechada abre um socket
 * novo; repetir isso durante a leitura do código cria sockets que se derrubam. Por isso só o
 * primeiro pedido abre: a renovação lê o código do socket que já está esperando.
 */
async function readQr(cfg: EvolutionConfig, renew: boolean, fetchImpl: typeof fetch) {
  if (renew && (await getConnectionState(cfg, fetchImpl)) !== "connecting") return { qr: null, pairingCode: null };

  return connectInstance(cfg, fetchImpl);
}

/**
 * O QR Code foi lido: a conexão nova passa a valer. Devolve false enquanto a Evolution ainda não
 * disse qual número entrou. Outro número: o de antes segue conectado, para dar para voltar.
 */
async function finishSwitch(cfg: EvolutionConfig, next: string, previous: string | null, fetchImpl: typeof fetch): Promise<boolean> {
  const at = (instance: string) => ({ ...cfg, instance });
  const number = await getOwnerNumber(at(next), fetchImpl);

  if (!number) return false;

  await setOwner(next, number);

  const before = await getConnectionState(cfg, fetchImpl).catch(() => null);
  const sameNumber = before === "open" && (await getOwnerNumber(cfg, fetchImpl).catch(() => null)) === number;
  const keep = before === "open" && !sameNumber;

  await activateChannel(next, keep ? cfg.instance : null);

  // Só um anterior por vez, e nunca o mesmo número ligado duas vezes.
  for (const old of [previous, sameNumber ? cfg.instance : null]) {
    if (old && old !== next) await logoutInstance(at(old), fetchImpl).catch(() => undefined);
  }

  return true;
}

interface Body {
  action?: string;
  /** Renovar o QR Code que já está na tela. */
  renew?: boolean;
  contactId?: number;
  messageId?: number;
  phone?: string;
  text?: string;
  key?: string;
  turns?: ClaudeTurn[];
  agent?: Partial<Agent>;
}

export async function handleSendRequest(req: Request, env: SendEnv, deps: SendDeps): Promise<Response> {
  const { fetchImpl } = deps;

  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return refuse("Método não permitido.", 405);

  if (!(await isLoggedInUser(req.headers.get("authorization"), env, fetchImpl))) {
    return refuse("Sua sessão expirou. Saia e entre de novo.", 401);
  }

  let body: Body;

  try {
    body = await req.json();
  } catch {
    return refuse("Pedido inválido.");
  }

  let cfg: EvolutionConfig = { baseUrl: env.apiUrl, apiKey: env.apiKey, instance: env.instance };
  const webhookUrl = `${env.supabaseUrl}/functions/v1/evolution-webhook`;

  try {
    switch (body.action) {
      case "claude-status":
        return json({ ok: true, configured: (await loadClaudeKey()) !== null });

      case "claude-key": {
        const key = String(body.key ?? "").trim();

        if (!/^sk-ant-\S{20,}$/.test(key)) return refuse("Isso não parece uma chave do Claude: ela começa com sk-ant-.");

        const res = await fetchImpl("https://api.anthropic.com/v1/models?limit=1", {
          headers: { "x-api-key": key, "anthropic-version": "2023-06-01" },
        });

        if (!res.ok) return refuse(await describeAnthropicError(res));

        await writeSecret("anthropic_api_key", key);

        return json({ ok: true });
      }

      case "bot-test": {
        const turns = (Array.isArray(body.turns) ? body.turns : [])
          .filter((t) => (t?.role === "user" || t?.role === "assistant") && typeof t.content === "string" && t.content.trim())
          .slice(-30)
          .map((t) => ({ role: t.role, content: t.content.slice(0, 2000) }));

        if (turns[turns.length - 1]?.role !== "user") return refuse("Escreva uma mensagem para testar.");

        // O agente vem da tela, mesmo sem salvar.
        const agent = {
          name: String(body.agent?.name ?? "").slice(0, 60) || "Assistente virtual",
          tone: String(body.agent?.tone ?? "").slice(0, 2000),
          instructions: String(body.agent?.instructions ?? "").slice(0, MAX_INSTRUCTIONS),
          model: MODELS.find((m) => m.id === body.agent?.model)?.id ?? MODELS[0].id,
        };
        const { company } = await loadBotSettings();

        return json({
          ok: true,
          answer: await writeAnswer(turns, agent, company, null, { claude: deps.claude, now: () => new Date() }),
        });
      }
    }

    if (!env.apiUrl || !env.apiKey || !env.instance) {
      return refuse("O servidor do WhatsApp ainda não foi configurado (segredos da função).", 503);
    }

    const { channel, current, next, previous } = await loadChannels(env.instance);

    cfg = { ...cfg, instance: current };

    switch (body.action) {
      case "status": {
        const entered =
          next !== null &&
          (await getConnectionState({ ...cfg, instance: next }, fetchImpl).catch(() => null)) === "open" &&
          (await finishSwitch(cfg, next, previous, fetchImpl));
        const now = entered ? await loadChannels(env.instance) : { channel, current, next, previous };
        const inUse = { channel: now.channel, pending: now.next !== null, previous: now.previous !== null };

        cfg = { ...cfg, instance: now.current };

        const [secret, synced] = await Promise.all([readSecret("evolution_webhook_secret"), wasSynced()]);
        const secured = secret !== null;

        // Falha de rede ou de chave vira texto, não erro da função.
        try {
          const state = await getConnectionState(cfg, fetchImpl);
          const number = state === "open" ? await getOwnerNumber(cfg, fetchImpl).catch(() => null) : null;

          return json({ ok: true, secured, synced, ...inUse, number, state });
        } catch (err) {
          return json({ ok: true, secured, synced, ...inUse, number: null, state: null, error: errorMessage(err) });
        }
      }

      // Todo QR Code usa uma conexão nova, ao lado da atual, que vale até a nova entrar (veja "status").
      case "connect":
      case "switch": {
        if (body.action === "connect" && (await getConnectionState(cfg, fetchImpl).catch(() => null)) === "open") {
          return json({ ok: true, qr: null, pairingCode: null });
        }

        const target = { ...cfg, instance: next ?? newChannelName(current) };

        if ((await getConnectionState(target, fetchImpl).catch(() => null)) === null) {
          let secret = await readSecret("evolution_webhook_secret");

          // O segredo é o mesmo para as duas: um novo faria o número atual parar de receber.
          if (secret === null) {
            await renewWebhook(cfg, webhookUrl, fetchImpl).catch(() => writeSecret("evolution_webhook_secret", randomSecret()));
            secret = await readSecret("evolution_webhook_secret");
          }

          try {
            await createInstance(target, undefined, fetchImpl);
          } catch (err) {
            if (!/já existe/i.test(errorMessage(err))) throw err;
          }

          await setWebhook(target, { url: webhookUrl, secret: secret! }, fetchImpl);
        }

        if (!next) await setNextChannel(target.instance);

        return json({ ok: true, ...(await readQr(target, body.renew === true, fetchImpl)) });
      }

      case "switch-cancel": {
        if (!next) return json({ ok: true });

        const target = { ...cfg, instance: next };

        // Já leu o código: a troca aconteceu, não há o que cancelar.
        if ((await getConnectionState(target, fetchImpl).catch(() => null)) === "open") {
          await finishSwitch(cfg, next, previous, fetchImpl);

          return json({ ok: true });
        }

        await clearNextChannel();
        await deleteInstance(target, fetchImpl).catch(() => undefined);

        return json({ ok: true });
      }

      case "switch-back":
        if (!previous) return refuse("Não há número anterior para voltar.", 409);
        if ((await getConnectionState({ ...cfg, instance: previous }, fetchImpl)) !== "open") {
          return refuse("O número anterior não está mais conectado. Use Conectar outro e leia o QR Code com ele.", 409);
        }

        await activateChannel(previous, current);

        return json({ ok: true });

      case "previous-logout": {
        if (!previous) return json({ ok: true });

        const old = { ...cfg, instance: previous };

        if ((await getConnectionState(old, fetchImpl)) !== "close") await logoutInstance(old, fetchImpl);

        await clearPreviousChannel();

        return json({ ok: true });
      }

      case "repair":
        await renewWebhook(cfg, webhookUrl, fetchImpl);

        return json({ ok: true });

      case "sync":
        return json({ ok: true, ...(await syncWhatsApp(cfg, channel, fetchImpl)) });

      case "history": {
        const contact = await findContact(Number(body.contactId) || 0);

        if (!contact) return refuse("Contato não encontrado.", 404);

        return json({ ok: true, count: await loadHistory(contact, cfg, fetchImpl) });
      }

      case "logout":
        await logoutInstance(cfg, fetchImpl);

        return json({ ok: true });

      case "start": {
        const phone = parseTypedPhone(String(body.phone ?? ""));

        if (!phone) return refuse("Número inválido. Use DDD e número, por exemplo (65) 99999-1234.");

        const [check] = await checkNumbers(cfg, [phone], fetchImpl);

        if (!check?.exists) return refuse("Este número não tem WhatsApp.");

        return json({ ok: true, contactId: (await ensureContact(check.number || phone, null, channel)).id });
      }

      case "send": {
        const text = String(body.text ?? "").trim();
        const contact = await findContact(Number(body.contactId) || 0);

        if (!contact) return refuse("Contato não encontrado. Atualize o Creava para a versão nova.", 404);
        if (contact.channel !== channel) return refuse("Esta conversa é do outro número. Atualize a lista.", 409);
        if (!text || text.length > 4000) return refuse("A mensagem deve ter de 1 a 4000 caracteres.");
        if (contact.opted_out === 1) return refuse("Esta pessoa pediu para não receber mensagens.", 403);

        // Antes de enviar: o bot não pode responder junto com você.
        await takeOver(contact, "Você assumiu a conversa.");
        await deliver(contact, text, "HUMAN", 0, (to, message, delayMs) => sendText(cfg, to, message, { delayMs }, fetchImpl));

        return json({ ok: true });
      }

      case "media": {
        const row = unwrap(
          await getSupabase().from("chat_messages").select("raw").eq("id", Number(body.messageId) || 0).maybeSingle(),
        ) as { raw: string | null } | null;

        if (!row?.raw) return refuse("Este arquivo não está mais disponível.", 404);

        return json({ ok: true, ...(await downloadMedia(cfg, JSON.parse(row.raw), fetchImpl)) });
      }

      default:
        return refuse("Ação desconhecida.");
    }
  } catch (err) {
    const status = err instanceof EvolutionError && err.code === "LICENSE_REQUIRED" ? 503 : 502;

    return refuse(errorMessage(err), status);
  }
}
