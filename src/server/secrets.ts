import { getSupabase, unwrap } from "../lib/store";

/** Tabela `app_secrets`: só a chave de serviço (as funções do servidor) lê e grava. */
export type SecretKey = "anthropic_api_key" | "evolution_webhook_secret";

export async function readSecret(key: SecretKey): Promise<string | null> {
  const row = unwrap(
    await getSupabase().from("app_secrets").select("value").eq("key", key).maybeSingle(),
  ) as { value: string } | null;

  return row?.value || null;
}

export async function writeSecret(key: SecretKey, value: string): Promise<void> {
  unwrap(
    await getSupabase()
      .from("app_secrets")
      .upsert({ key, value, updated_at: new Date().toISOString() }, { onConflict: "key" }),
  );
}

/** Segredo longo e aleatório, criado no servidor: ninguém precisa ver nem digitar. */
export function randomSecret(): string {
  return [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("");
}
