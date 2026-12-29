import type { Contact } from "./chat.types";
import { formatPhone } from "./phone";

export const contactName = (c: Pick<Contact, "custom_name" | "name" | "phone">): string =>
  c.custom_name || c.name || formatPhone(c.phone);

export function initials(name: string): string {
  const words = name.replace(/[^\p{L}\s]/gu, "").trim().split(/\s+/).filter(Boolean);

  return ((words[0]?.[0] ?? "") + (words.length > 1 ? words[words.length - 1][0] : "")).toUpperCase();
}

export const tagList = (tags: string): string[] => [...new Set(tags.split(",").map((t) => t.trim()).filter(Boolean))];

const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();

export const clock = (iso: string): string =>
  new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });

/** Hoje, Ontem, terça-feira ou a data. */
export function dayLabel(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);

  if (sameDay(d, now)) return "Hoje";
  if (sameDay(d, yesterday)) return "Ontem";
  if (now.getTime() - d.getTime() < 6 * 86_400_000) return d.toLocaleDateString("pt-BR", { weekday: "long" });

  return d.toLocaleDateString("pt-BR");
}

/** Na lista: a hora se for hoje; senão o dia. */
export const listTime = (iso: string, now = new Date()): string => {
  const label = dayLabel(iso, now);

  return label === "Hoje" ? clock(iso) : label.replace("-feira", "");
};

/** Sem acento e sem caixa, para a busca. */
export const fold = (text: string): string => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
