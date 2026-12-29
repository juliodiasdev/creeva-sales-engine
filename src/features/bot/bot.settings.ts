import { getSupabase, unwrap } from "../../lib/store";
import type { Contact } from "../chat/chat.types";

export interface BotSettings {
  enabled: boolean;
  /** ALL = qualquer pessoa que escrever; SELECTED = só os contatos em que você ligou o bot. */
  audience: "ALL" | "SELECTED";
  company: string;
  /** Agente que atende quem não tem um agente escolhido (null = o primeiro). */
  agentId: number | null;
  maxReplies: number;
  dailyLimit: number;
  hoursStart: number;
  hoursEnd: number;
  /** Dizer, na primeira resposta, que é um assistente virtual. */
  disclosure: boolean;
}

const KEYS: Record<keyof BotSettings, string> = {
  enabled: "bot_auto_reply",
  audience: "bot_audience",
  company: "company_name",
  agentId: "bot_agent_id",
  maxReplies: "bot_max_replies",
  dailyLimit: "bot_daily_limit",
  hoursStart: "bot_hours_start",
  hoursEnd: "bot_hours_end",
  disclosure: "bot_disclosure",
};

export const MODELS = [
  { id: "claude-sonnet-5-6", label: "Claude Sonnet 5.6", hint: "melhor qualidade de resposta" },
  { id: "claude-haiku-5-5", label: "Claude Haiku 5.5", hint: "mais rápido e bem mais barato" },
] as const;

export const MAX_INSTRUCTIONS = 12_000;

const int = (value: string | undefined, fallback: number, min: number, max: number) => {
  const n = Number(value);

  return value !== undefined && value !== "" && Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
};

export async function loadBotSettings(): Promise<BotSettings> {
  const rows = unwrap(
    await getSupabase().from("settings").select("key,value").in("key", Object.values(KEYS)),
  ) as { key: string; value: string }[];
  const get = (k: keyof BotSettings) => rows.find((r) => r.key === KEYS[k])?.value;

  return {
    enabled: get("enabled") === "1",
    // Começa pelo lado seguro: só quem você liberar.
    audience: get("audience") === "ALL" ? "ALL" : "SELECTED",
    company: get("company") ?? "Creava Digital",
    agentId: Number(get("agentId")) || null,
    maxReplies: int(get("maxReplies"), 15, 1, 30),
    dailyLimit: int(get("dailyLimit"), 200, 1, 5000),
    hoursStart: int(get("hoursStart"), 0, 0, 23),
    hoursEnd: int(get("hoursEnd"), 24, 1, 24),
    disclosure: get("disclosure") !== "0",
  };
}

export async function saveBotSettings(changes: Partial<BotSettings>): Promise<void> {
  const now = new Date().toISOString();
  const rows = (Object.entries(changes) as [keyof BotSettings, unknown][]).map(([k, v]) => ({
    key: KEYS[k],
    value: typeof v === "boolean" ? (v ? "1" : "0") : String(v),
    updated_at: now,
  }));

  if (rows.length > 0) {
    unwrap(await getSupabase().from("settings").upsert(rows, { onConflict: "key" }));
  }
}

/** Por que o bot responde, ou não, a este contato (não considera horário nem limites). */
export type BotState = "ACTIVE" | "HUMAN" | "OFF" | "NOT_SELECTED" | "OPTED_OUT" | "DISABLED";

export function botStateFor(
  contact: Pick<Contact, "bot_mode" | "handoff_reason" | "opted_out">,
  settings: Pick<BotSettings, "enabled" | "audience">,
): BotState {
  if (contact.opted_out === 1) return "OPTED_OUT";
  if (contact.bot_mode === "OFF") return "OFF";
  if (contact.bot_mode === "AUTO" && settings.audience === "SELECTED") return "NOT_SELECTED";
  if (contact.handoff_reason) return "HUMAN";

  return settings.enabled ? "ACTIVE" : "DISABLED";
}
