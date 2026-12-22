// Substitui src/lib/supabase.ts dentro das Edge Functions: cliente do Supabase com a chave de
// serviço (acesso total, só no servidor). O Supabase injeta SUPABASE_URL e a chave nas funções.
import { createClient } from "npm:@supabase/supabase-js@2";

declare const Deno: any;

let client: any = null;

export function getSupabase() {
  client ??= createClient(
    Deno.env.get("SUPABASE_URL") ?? "",
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
    { auth: { persistSession: false, autoRefreshToken: false } },
  );

  return client;
}

export const loadConfig = () => null;
export const saveConfig = () => undefined;
export const clearConfig = () => undefined;
