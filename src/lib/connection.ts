/**
 * Confere a URL e a chave pública do Supabase. Usado na tela de conexão
 * e na geração do instalador (scripts/check-connection.mjs).
 * Devolve a mensagem de erro, ou null quando está tudo certo.
 */
export function connectionProblem(url: string, key: string): string | null {
  const ref = /^https:\/\/([a-z0-9-]+)\.supabase\.co$/i.exec(url)?.[1];

  if (!ref) return "A URL deve ser parecida com https://xxxx.supabase.co";

  const secret =
    "Essa chave é secreta e não pode ser usada no app. Use a chave anon/public.";

  if (key.startsWith("sb_secret_")) return secret;
  if (key.startsWith("sb_publishable_")) return null;

  const claims = decodeClaims(key);

  if (claims?.role === "service_role") return secret;
  if (claims?.role !== "anon") return "Cole a chave anon/public do projeto.";

  if (claims.ref && claims.ref !== ref.toLowerCase()) {
    return "A chave é de outro projeto Supabase, diferente da URL.";
  }

  return null;
}

function decodeClaims(key: string): { role?: string; ref?: string } | null {
  try {
    const payload = key.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");

    return JSON.parse(atob(payload));
  } catch {
    return null;
  }
}
