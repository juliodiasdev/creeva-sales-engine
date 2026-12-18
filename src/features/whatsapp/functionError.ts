/** Texto em português para qualquer erro ao chamar a função (nunca "non-2xx status code"). */
export async function functionError(
  error: unknown,
  fallback: string,
  fn = "whatsapp-send",
): Promise<string> {
  const context = (error as { context?: Response })?.context;

  if (context && typeof context.json === "function") {
    try {
      const body = (await context.json()) as { error?: string };

      if (body?.error) return body.error;
    } catch {
      // corpo não era JSON
    }
  }

  const status = (context as { status?: number } | undefined)?.status;

  if (status === 401 || status === 403) {
    return "Sessão expirada ou sem permissão. Saia e entre de novo no app.";
  }

  if (status === 404) {
    return `A função ${fn} não está instalada no Supabase. Siga o passo a passo em Configurações → Conectar o WhatsApp.`;
  }

  if (status && status >= 500) {
    return "O servidor do WhatsApp falhou. Confira os segredos da função no Supabase e tente de novo.";
  }

  const name = (error as { name?: string })?.name ?? "";

  if (/FetchError|Relay/i.test(name) || !context) {
    return "Não foi possível falar com o Supabase. Verifique a internet e tente de novo.";
  }

  return fallback;
}
