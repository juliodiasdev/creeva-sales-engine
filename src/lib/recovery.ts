import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";

import { signIn } from "./auth";
import { getSupabase, loadConfig } from "./supabase";

/** Mínimo padrão do Supabase Auth. */
export const MIN_PASSWORD = 6;

export type RecoveryProof =
  | { kind: "hash"; tokenHash: string }
  | { kind: "session"; accessToken: string; refreshToken: string }
  | { kind: "expired" };

/**
 * Entende o que a pessoa colou do e-mail de recuperação:
 * - o link do botão, copiado sem abrir (…/auth/v1/verify?token=…&type=recovery);
 * - o endereço da página que abriu depois do clique (…#access_token=…&refresh_token=…).
 * O app é de desktop: o link não volta para ele sozinho.
 */
export function parseRecoveryLink(text: string): RecoveryProof | null {
  let url: URL;

  try {
    url = new URL(text.trim());
  } catch {
    return null;
  }

  const hash = new URLSearchParams(url.hash.replace(/^#/, ""));

  if (hash.get("error") || url.searchParams.get("error")) {
    return { kind: "expired" };
  }

  const accessToken = hash.get("access_token");
  const refreshToken = hash.get("refresh_token");

  if (accessToken && refreshToken && hash.get("type") === "recovery") {
    return { kind: "session", accessToken, refreshToken };
  }

  const tokenHash =
    url.searchParams.get("token_hash") ?? url.searchParams.get("token");

  if (tokenHash && url.searchParams.get("type") === "recovery") {
    return { kind: "hash", tokenHash };
  }

  return null;
}

export async function sendRecoveryEmail(email: string): Promise<void> {
  const { error } = await getSupabase().auth.resetPasswordForEmail(email.trim());

  if (error) {
    throw new Error(
      error.status === 429
        ? "Muitos pedidos seguidos. Espere cerca de uma hora e tente de novo."
        : error.message,
    );
  }
}

const EXPIRED = "Este link venceu ou já foi usado. Peça um novo e-mail.";

/**
 * O link só vale uma vez. A sessão de recuperação fica aqui para que uma senha
 * recusada (fraca, igual à anterior) possa ser corrigida sem pedir outro e-mail.
 * É um cliente à parte: o app só entra depois que a senha nova estiver salva.
 */
let verified: { link: string; client: SupabaseClient } | null = null;

export async function resetPassword(
  link: string,
  password: string,
): Promise<void> {
  if (password.length < MIN_PASSWORD) {
    throw new Error(`A senha precisa ter pelo menos ${MIN_PASSWORD} caracteres.`);
  }

  const key = link.trim();

  if (verified?.link !== key) {
    const proof = parseRecoveryLink(key);

    if (!proof) {
      throw new Error("Cole o link completo do e-mail de recuperação.");
    }

    if (proof.kind === "expired") throw new Error(EXPIRED);

    const config = loadConfig();

    const client = createClient(config.url, config.anonKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
        storageKey: "creava-recovery",
      },
    });

    const { error } =
      proof.kind === "hash"
        ? await client.auth.verifyOtp({
            token_hash: proof.tokenHash,
            type: "recovery",
          })
        : await client.auth.setSession({
            access_token: proof.accessToken,
            refresh_token: proof.refreshToken,
          });

    if (error) {
      // Sem status = nem chegou ao servidor: o link continua valendo.
      throw new Error(error.status ? EXPIRED : "Sem conexão. Tente de novo.");
    }

    verified = { link: key, client };
  }

  const { data, error } = await verified.client.auth.updateUser({ password });

  if (error) {
    throw new Error(
      error.code === "same_password"
        ? "A senha nova precisa ser diferente da anterior."
        : error.code === "weak_password"
          ? "Senha fraca demais. Use uma mais longa, com letras e números."
          : error.message,
    );
  }

  verified = null;
  await signIn(data.user?.email ?? "", password);

  // Senha trocada: derruba as sessões abertas em outros computadores.
  await getSupabase().auth.signOut({ scope: "others" });
}
