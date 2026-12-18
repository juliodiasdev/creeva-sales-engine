import { useCallback, useEffect, useState } from "react";

import { ErrorMessage } from "../../components/ErrorMessage";
import { errorMessage, formatDateTime } from "../../lib/format";
import { loadConfig } from "../../lib/supabase";
import { getSetting, setSetting } from "../settings/settings.service";
import type { SettingKey } from "../settings/settings.service";
import { lastWebhookEventAt } from "../whatsapp/inbox.service";

import { checkEvolution, evolutionConnect, evolutionCreate, evolutionSetWebhook } from "./evolution.client";
import type { EvolutionCheck } from "./evolution.client";

const SECRETS: [string, string][] = [
  ["EVOLUTION_API_URL", "endereço do seu servidor Evolution, ex.: https://evolution.suaempresa.com.br"],
  ["EVOLUTION_API_KEY", "a chave global (AUTHENTICATION_API_KEY) do servidor"],
  ["EVOLUTION_INSTANCE", "nome da instância, ex.: creava"],
  ["EVOLUTION_WEBHOOK_SECRET", "uma senha longa que você inventa (protege o webhook)"],
];

const STATE_TEXT = { open: "Conectado", connecting: "Conectando…", close: "Desconectado", unknown: "Estado desconhecido" } as const;

interface Form {
  provider: "META" | "EVOLUTION";
  bot: boolean;
  maxReplies: string;
  dailyLimit: string;
  hoursStart: string;
  hoursEnd: string;
  disclosure: boolean;
  optout: boolean;
  delay: string;
}

const KEYS: Record<keyof Form, SettingKey> = {
  provider: "whatsapp_provider",
  bot: "bot_auto_reply",
  maxReplies: "bot_max_replies",
  dailyLimit: "bot_daily_limit",
  hoursStart: "bot_hours_start",
  hoursEnd: "bot_hours_end",
  disclosure: "bot_disclosure",
  optout: "bot_optout_confirm",
  delay: "evolution_batch_delay",
};

/**
 * Evolution API: escolha do caminho de envio, conexão (QR Code), webhook e o bot de respostas.
 * A chave da Evolution fica só nos segredos da função do Supabase, nunca aqui.
 */
export function EvolutionPanel() {
  const [form, setForm] = useState<Form | null>(null);
  const [check, setCheck] = useState<EvolutionCheck | undefined>(undefined);
  const [lastEvent, setLastEvent] = useState<string | null>(null);
  const [qr, setQr] = useState<{ qr: string | null; pairingCode: string | null } | null>(null);
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const webhook = `${loadConfig()?.url ?? "https://SEU-PROJETO.supabase.co"}/functions/v1/evolution-webhook`;

  const loadForm = useCallback(async () => {
    const [provider, bot, maxReplies, dailyLimit, hoursStart, hoursEnd, disclosure, optout, delay] = await Promise.all(
      (Object.values(KEYS) as SettingKey[]).map((k) => getSetting(k)),
    );

    setForm({
      provider: provider === "EVOLUTION" ? "EVOLUTION" : "META",
      bot: bot === "1",
      maxReplies: maxReplies ?? "6",
      dailyLimit: dailyLimit ?? "100",
      hoursStart: hoursStart ?? "0",
      hoursEnd: hoursEnd ?? "24",
      disclosure: disclosure !== "0",
      optout: optout !== "0",
      delay: delay ?? "60",
    });
  }, []);

  const verify = useCallback(async () => {
    setCheck(undefined);
    setCheck(await checkEvolution());
    setLastEvent(await lastWebhookEventAt().catch(() => null));
  }, []);

  useEffect(() => {
    void loadForm().catch((err) => setError(errorMessage(err, "Erro ao carregar as configurações.")));
    void verify();
  }, [loadForm, verify]);

  async function save<K extends keyof Form>(key: K, value: Form[K]) {
    try {
      setError("");
      setForm((f) => (f ? { ...f, [key]: value } : f));
      await setSetting(KEYS[key], typeof value === "boolean" ? (value ? "1" : "0") : String(value));
    } catch (err) {
      setError(errorMessage(err, "Não foi possível salvar."));
      await loadForm();
    }
  }

  async function act(name: string, fn: () => Promise<void>) {
    try {
      setBusy(name);
      setError("");
      setNotice("");
      await fn();
    } catch (err) {
      setError(errorMessage(err, "Não foi possível concluir."));
    } finally {
      setBusy("");
    }
  }

  if (!form) return <ErrorMessage message={error} />;

  const status = check?.kind === "ok" ? check.status : null;
  const evolution = form.provider === "EVOLUTION";
  const missing = status
    ? ([
        !status.configured.url && "EVOLUTION_API_URL",
        !status.configured.key && "EVOLUTION_API_KEY",
        !status.configured.instance && "EVOLUTION_INSTANCE",
      ].filter(Boolean) as string[])
    : [];

  return (
    <section className="panel">
      <div className="panel-title">
        <div>
          <span className="eyebrow">WHATSAPP · EVOLUTION API</span>
          <h2>Bot de WhatsApp (da prospecção às respostas)</h2>
        </div>

        <button type="button" className="secondary" onClick={() => void verify()}>
          Verificar conexão
        </button>
      </div>

      <div className="outreach-actions" role="radiogroup" aria-label="Caminho de envio do WhatsApp">
        <label className="check">
          <input type="radio" name="provider" checked={!evolution} onChange={() => void save("provider", "META")} />
          <span>
            <strong>WhatsApp oficial (Meta)</strong>
            <small>API oficial. Respostas por rascunho aprovado, janela de 24 h.</small>
          </span>
        </label>

        <label className="check">
          <input type="radio" name="provider" checked={evolution} onChange={() => void save("provider", "EVOLUTION")} />
          <span>
            <strong>Evolution API</strong>
            <small>Conecta o seu número pelo QR Code. Habilita o envio direto da fila e o bot.</small>
          </span>
        </label>
      </div>

      <p className="warn-box">
        A Evolution API <strong>não é a API oficial</strong>: ela usa o protocolo do WhatsApp Web. Enviar
        mensagens para quem não pediu pode levar o WhatsApp a restringir ou banir o número. Por isso o
        app envia só em horário comercial, só para números com WhatsApp, respeita o limite do dia e
        nunca envia a quem pediu para parar. Prefira um número dedicado, não o principal da empresa.
      </p>

      {check === undefined ? (
        <p className="muted">Verificando…</p>
      ) : check.kind !== "ok" ? (
        check.kind === "not_installed" ? (
          <p className="muted">
            Ainda não instalado: as funções <code>evolution-send</code> e <code>evolution-webhook</code> não
            estão no seu Supabase. Siga o passo a passo abaixo.
          </p>
        ) : (
          <p className="error">{check.message}</p>
        )
      ) : (
        <>
          {missing.length > 0 ? (
            <p className="error">Faltam segredos na função: {missing.join(", ")}.</p>
          ) : (
            <p>
              <strong>{status!.state ? STATE_TEXT[status!.state] : "Sem resposta da Evolution"}</strong>
              {status!.error ? ` — ${status!.error}` : ""}
              {status!.state === "open" ? ": o número está ligado ao app." : status!.state ? ": gere o QR Code e leia pelo celular." : ""}
            </p>
          )}

          <p className={lastEvent ? undefined : "muted"}>
            {lastEvent
              ? `Recebimento funcionando: último aviso do WhatsApp em ${formatDateTime(lastEvent)}.`
              : "Recebimento ainda NÃO confirmado: nenhum aviso chegou. Mande uma mensagem de outro celular para o número e veja se aparece em Conversas."}
          </p>
        </>
      )}

      <div className="outreach-actions">
        <button
          type="button"
          disabled={busy !== ""}
          onClick={() => void act("create", async () => {
            await evolutionCreate();
            setNotice("Instância criada e webhook configurado. Agora gere o QR Code.");
            await verify();
          })}
        >
          {busy === "create" ? "Criando…" : "1. Criar instância e webhook"}
        </button>

        <button
          type="button"
          className="secondary"
          disabled={busy !== ""}
          onClick={() => void act("qr", async () => setQr(await evolutionConnect()))}
        >
          {busy === "qr" ? "Gerando…" : "2. Gerar QR Code"}
        </button>

        <button
          type="button"
          className="secondary"
          disabled={busy !== ""}
          onClick={() => void act("hook", async () => {
            await evolutionSetWebhook();
            setNotice("Webhook configurado na Evolution.");
          })}
        >
          Reconfigurar webhook
        </button>
      </div>

      {qr && (
        <div className="evolution-qr">
          {qr.qr ? (
            <img src={qr.qr} alt="QR Code para conectar o WhatsApp" width={260} height={260} />
          ) : (
            <p className="muted">A Evolution não devolveu um QR Code (o número pode já estar conectado).</p>
          )}
          <p className="muted small">
            No celular: WhatsApp → Configurações → <strong>Aparelhos conectados</strong> → Conectar um
            aparelho. O QR vale por poucos segundos: se expirar, gere de novo.
            {qr.pairingCode ? ` Código de pareamento: ${qr.pairingCode}.` : ""}
          </p>
        </div>
      )}

      {notice && <p className="muted">{notice}</p>}
      <ErrorMessage message={error} />

      <h3 className="group-title">Bot de respostas</h3>

      <label className="check">
        <input
          type="checkbox"
          checked={form.bot}
          disabled={!evolution}
          onChange={(e) => void save("bot", e.target.checked)}
        />
        <span>
          <strong>Responder automaticamente, 24 horas, pelo servidor</strong>
          <small>
            Só responde a quem JÁ escreveu e está em abordagem; nunca inicia conversa. Quem pede para parar
            é suprimido. Áudio, dúvida de preço, irritação, pedido de reunião ou limite atingido passam a
            conversa para você, e o bot silencia até você retomar. Se você responder pelo celular, o bot
            pausa sozinho. {evolution ? "" : "(Escolha a Evolution API acima.)"}
          </small>
        </span>
      </label>

      {form.bot && evolution && (
        <p className="warn-box">
          Bot LIGADO: as respostas saem sem a sua revisão. As mensagens passam pelas mesmas regras do
          rascunho do Claude (sem preço, sem link, sem inventar dado) e ficam no histórico como "Bot".
        </p>
      )}

      <div className="settings-grid">
        {([
          ["maxReplies", "Respostas seguidas por conversa", "antes de passar para você"],
          ["dailyLimit", "Respostas do bot por dia", "no total"],
          ["hoursStart", "Horário do bot: início (h)", "0 a 24, em Brasília"],
          ["hoursEnd", "Horário do bot: fim (h)", "0 a 24, em Brasília"],
          ["delay", "Intervalo no envio em lote (s)", "varia de 60% a 140%"],
        ] as [keyof Form, string, string][]).map(([key, label, hint]) => (
          <label key={key} className="field">
            <span>{label}</span>
            <input
              type="number"
              min={0}
              value={String(form[key])}
              onChange={(e) => setForm({ ...form, [key]: e.target.value })}
              onBlur={(e) => void save(key, e.target.value as never)}
            />
            <small className="muted">{hint}</small>
          </label>
        ))}
      </div>

      <label className="check">
        <input type="checkbox" checked={form.disclosure} onChange={(e) => void save("disclosure", e.target.checked)} />
        <span>
          <strong>Dizer que é assistente virtual</strong>
          <small>A primeira resposta do bot termina com “— Assistente virtual da {`{sua empresa}`}”.</small>
        </span>
      </label>

      <label className="check">
        <input type="checkbox" checked={form.optout} onChange={(e) => void save("optout", e.target.checked)} />
        <span>
          <strong>Confirmar o pedido de parar</strong>
          <small>Uma única mensagem curta confirmando que não vai mais contatar. A empresa é suprimida de qualquer forma.</small>
        </span>
      </label>

      <details open={check?.kind === "not_installed"}>
        <summary>Passo a passo (uma vez só)</summary>

        <ol className="steps-list">
          <li>
            <strong>Servidor da Evolution API (v2):</strong> instale no seu servidor (o guia oficial usa
            Docker) e anote o endereço e a chave global. Se ela responder “LICENSE_REQUIRED”, ative a
            licença no painel dela ou use uma versão 2.3.x.
          </li>
          <li>
            <strong>Supabase → Edge Functions → Deploy a new function:</strong> crie{" "}
            <code>evolution-send</code> (deixe “Verify JWT” ligado) e <code>evolution-webhook</code> (desligue
            “Verify JWT”). O código de cada uma está em <code>supabase/functions/&lt;nome&gt;/index.ts</code>:
            copie o arquivo inteiro e cole no editor.
          </li>
          <li>
            <strong>Supabase → Edge Functions → Secrets:</strong> cadastre:
            <ul>
              {SECRETS.map(([name, hint]) => (
                <li key={name}>
                  <code>{name}</code> — {hint}
                </li>
              ))}
            </ul>
          </li>
          <li>
            Volte aqui: <strong>Criar instância e webhook</strong>, depois <strong>Gerar QR Code</strong> e leia
            pelo celular. O webhook aponta para <code>{webhook}</code>.
          </li>
          <li>
            Escolha <strong>Evolution API</strong> acima e teste: mande uma mensagem de outro celular para o
            número. Ela deve aparecer em Conversas. Só então ligue o bot.
          </li>
        </ol>

        <p className="muted">
          A chave da Evolution e o segredo do webhook ficam só no servidor (Supabase). O app só sabe se
          estão configurados.
        </p>
      </details>
    </section>
  );
}
