import { getSupabase, unwrap } from "../../lib/store";
import type { Contact } from "../chat/chat.types";

import { MODELS } from "./bot.settings";
import type { BotSettings } from "./bot.settings";

export interface Agent {
  id: number;
  name: string;
  /** Jeito de falar. */
  tone: string;
  /** O que ele sabe, o que faz e quando passa para você. */
  instructions: string;
  model: string;
}

export type AgentDraft = Omit<Agent, "id">;

const COLUMNS = "id,name,tone,instructions,model";
const FALLBACK: Agent = { id: 0, name: "Assistente virtual", tone: "", instructions: "", model: MODELS[0].id };

export async function listAgents(): Promise<Agent[]> {
  return unwrap(await getSupabase().from("chat_agents").select(COLUMNS).order("id")) as Agent[];
}

export async function createAgent(draft: AgentDraft): Promise<Agent> {
  return unwrap(await getSupabase().from("chat_agents").insert(draft).select(COLUMNS).single()) as Agent;
}

export async function updateAgent(id: number, changes: Partial<AgentDraft>): Promise<void> {
  unwrap(await getSupabase().from("chat_agents").update(changes).eq("id", id));
}

export async function deleteAgent(id: number): Promise<void> {
  unwrap(await getSupabase().from("chat_agents").delete().eq("id", id));
}

/** "Lia, assistente virtual da Loja"; sem repetir quando o nome já é esse. */
export const signature = (name: string, company: string): string =>
  /^assistente virtual$/i.test(name.trim()) ? `Assistente virtual da ${company}` : `${name}, assistente virtual da ${company}`;

export const defaultAgent = (agents: Agent[], settings: Pick<BotSettings, "agentId">): Agent =>
  agents.find((a) => a.id === settings.agentId) ?? agents[0] ?? FALLBACK;

/** O agente desta pessoa: o escolhido para ela ou o padrão. */
export function agentFor(contact: Pick<Contact, "agent_id">, agents: Agent[], settings: Pick<BotSettings, "agentId">): Agent {
  const agent = agents.find((a) => a.id === contact.agent_id) ?? defaultAgent(agents, settings);

  return MODELS.some((m) => m.id === agent.model) ? agent : { ...agent, model: MODELS[0].id };
}
