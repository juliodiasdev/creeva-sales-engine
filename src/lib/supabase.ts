import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";

export interface SupabaseConfig {
  url: string;
  anonKey: string;
}

/**
 * Banco da Creava. O endereço e a chave "publishable" são públicos por design
 * (quem protege os dados é o login + RLS), por isso já vêm no app: em qualquer
 * computador basta entrar com e-mail e senha.
 * NUNCA coloque aqui a chave secret/service_role: ela ignora o RLS.
 */
const CREAVA: SupabaseConfig = {
  url: "https://ldmtuniwjoueaacrqvya.supabase.co",
  anonKey: "sb_publishable_TBX3Jxsq5hExTe9XS81sHA_CG1PLaq0",
};

/** As variáveis VITE_* trocam o banco em desenvolvimento. */
export function loadConfig(): SupabaseConfig {
  const url = import.meta.env?.VITE_SUPABASE_URL as string | undefined;
  const anonKey = import.meta.env?.VITE_SUPABASE_ANON_KEY as
    | string
    | undefined;

  return url && anonKey ? { url, anonKey } : CREAVA;
}

let client: SupabaseClient | null = null;

export function getSupabase(): SupabaseClient {
  if (!client) {
    const config = loadConfig();

    client = createClient(config.url, config.anonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
      },
    });
  }

  return client;
}
