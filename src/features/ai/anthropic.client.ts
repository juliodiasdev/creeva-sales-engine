import { parseJsonText } from "../../lib/jsonText";
import { getSupabase, unwrap } from "../../lib/store";

/** Cliente do Claude. Roda só no servidor (Edge Function): a chave nunca passa pelo app. */

export interface ClaudeTurn {
  role: "user" | "assistant";
  content: string;
}

export interface ClaudeRequest {
  model: string;
  system: string;
  turns: ClaudeTurn[];
  schema: object;
}

export type ClaudeJson = (request: ClaudeRequest) => Promise<unknown>;

/** Chave salva pela tela Bot (ou, em falta dela, a das versões 0.x). */
export async function loadClaudeKey(): Promise<string | null> {
  for (const table of ["app_secrets", "settings"]) {
    const row = unwrap(
      await getSupabase().from(table).select("value").eq("key", "anthropic_api_key").maybeSingle(),
    ) as { value: string } | null;

    if (row?.value) return row.value;
  }

  return null;
}

export async function describeAnthropicError(response: Response): Promise<string> {
  let detail = "";

  try {
    detail = ((await response.json()) as { error?: { message?: string } }).error?.message ?? "";
  } catch {
    // corpo não-JSON
  }

  if (response.status === 401) return "A chave do Claude foi recusada. Crie outra em platform.claude.com.";
  if (response.status === 402 || /credit|billing/i.test(detail)) return "A conta do Claude está sem crédito. Adicione saldo em platform.claude.com.";
  if (response.status === 403) return "A chave do Claude não tem acesso a este modelo.";
  if (response.status === 404) return "Modelo do Claude indisponível para esta conta. Escolha outro na tela Bot.";
  if (response.status === 429) return "Limite de uso do Claude atingido. Tente de novo em instantes.";
  if (response.status === 529) return "O Claude está sobrecarregado. Tente de novo em instantes.";

  return `O Claude respondeu com erro ${response.status}${detail ? `: ${detail.slice(0, 200)}` : ""}.`;
}

const RETRY = [429, 500, 502, 503, 529];
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function claudeClient(options: { apiKey?: string; fetchImpl?: typeof fetch; sleep?: (ms: number) => Promise<unknown> } = {}): ClaudeJson {
  const fetchImpl = options.fetchImpl ?? fetch;
  const sleep = options.sleep ?? pause;

  return async ({ model, system, turns, schema }) => {
    const apiKey = options.apiKey ?? (await loadClaudeKey());

    if (!apiKey) throw new Error("Falta a chave do Claude. Coloque na tela Bot.");

    const call = () =>
      fetchImpl("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
        body: JSON.stringify({
          model,
          // O raciocínio do modelo também consome max_tokens: a folga evita resposta cortada.
          max_tokens: 4096,
          system,
          messages: turns,
          // Conversa curta de WhatsApp: esforço baixo responde mais rápido e gasta menos.
          output_config: { effort: "low", format: { type: "json_schema", schema } },
        }),
        signal: AbortSignal.timeout(60_000),
      });

    let response = await call();

    for (let attempt = 1; attempt < 3 && RETRY.includes(response.status); attempt++) {
      await sleep(attempt * 1500);
      response = await call();
    }

    if (!response.ok) throw new Error(await describeAnthropicError(response));

    const data = (await response.json()) as { content?: { type: string; text?: string }[]; stop_reason?: string };

    if (data.stop_reason !== "end_turn") {
      throw new Error(data.stop_reason === "refusal" ? "o Claude recusou responder a esta mensagem" : "a resposta do Claude veio incompleta");
    }

    return parseJsonText((data.content ?? []).filter((p) => p.type === "text").map((p) => p.text ?? "").join(""));
  };
}
