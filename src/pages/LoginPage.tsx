import { useState } from "react";
import type { FormEvent } from "react";

import logo from "../assets/creava-logo.png";

import { signIn } from "../lib/auth";
import { MIN_PASSWORD, resetPassword, sendRecoveryEmail } from "../lib/recovery";
import { clearConfig, loadConfig } from "../lib/supabase";
import { errorMessage } from "../lib/format";

export function LoginPage({
  onReconfigure,
}: {
  onReconfigure: () => void;
}) {
  // login → pedir o e-mail → colar o link recebido e escolher a senha nova
  const [step, setStep] = useState<"login" | "ask" | "reset">("login");
  const [email, setEmail] = useState("");
  const [link, setLink] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();

    if (step !== "reset" && !email.trim()) {
      setError("Informe o e-mail.");
      return;
    }

    if (step !== "ask" && !password) {
      setError("Informe a senha.");
      return;
    }

    try {
      setLoading(true);
      setError("");

      if (step === "ask") {
        await sendRecoveryEmail(email);
        setPassword("");
        setStep("reset");
      } else if (step === "reset") {
        await resetPassword(link, password);
      } else {
        await signIn(email, password);
      }
      // Ao entrar, o App reage ao evento de autenticação.
    } catch (err) {
      setError(errorMessage(err, "Não foi possível continuar."));
    } finally {
      setLoading(false);
    }
  }

  function goTo(next: "login" | "ask") {
    setStep(next);
    setError("");
    setPassword("");
    setLink("");
  }

  // Configuração embutida no build não pode ser trocada pela tela.
  const canReconfigure = !import.meta.env?.VITE_SUPABASE_URL;

  return (
    <main className="auth-screen">
      <form className="auth-card" onSubmit={handleSubmit}>
        <img className="auth-logo" src={logo} alt="Creava" />

        <div className="auth-brand">
          <strong>CREAVA</strong>
          <span className="eyebrow">DIGITAL · AGÊNCIA</span>
        </div>

        {step === "reset" ? (
          <>
            <p className="muted">
              Se {email.trim()} tiver acesso, o e-mail chega em alguns minutos (veja também o
              spam). Copie o link do botão e cole aqui. Se já clicou, cole o endereço da página
              que abriu, mesmo que ela mostre erro.
            </p>

            <label>
              Link do e-mail
              <input
                value={link}
                onChange={(e) => setLink(e.target.value)}
                placeholder="https://…"
                autoComplete="off"
                autoFocus
              />
            </label>
          </>
        ) : (
          <label>
            E-mail
            <input
              type="email"
              autoComplete="username"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoFocus
            />
          </label>
        )}

        {step !== "ask" && (
          <label>
            {step === "reset" ? "Senha nova" : "Senha"}
            <input
              type="password"
              autoComplete={step === "reset" ? "new-password" : "current-password"}
              minLength={step === "reset" ? MIN_PASSWORD : undefined}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
        )}

        {error && <p className="error">{error}</p>}

        <button type="submit" disabled={loading}>
          {loading
            ? "Aguarde…"
            : step === "ask"
              ? "Enviar e-mail"
              : step === "reset"
                ? "Salvar senha e entrar"
                : "Entrar"}
        </button>

        <button
          type="button"
          className="secondary"
          disabled={loading}
          onClick={() => goTo(step === "login" ? "ask" : "login")}
        >
          {step === "login" ? "Esqueci minha senha" : "Voltar"}
        </button>

        {step === "login" && canReconfigure && loadConfig() && (
          <button
            type="button"
            className="secondary"
            onClick={() => {
              clearConfig();
              onReconfigure();
            }}
          >
            Trocar banco de dados
          </button>
        )}
      </form>
    </main>
  );
}
