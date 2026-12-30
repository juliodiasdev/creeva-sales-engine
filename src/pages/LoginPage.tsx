import { useState } from "react";
import type { FormEvent } from "react";

import logo from "../assets/creava-logo.svg";

import { signIn } from "../lib/auth";
import { MIN_PASSWORD, resetPassword, sendRecoveryEmail } from "../lib/recovery";
import { errorMessage } from "../lib/format";

export function LoginPage() {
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

  return (
    <main className="auth-screen">
      <form className="auth-card" onSubmit={handleSubmit}>
        <img className="auth-logo" src={logo} alt="" />
        <h1>{step === "login" ? "Entrar no Creava" : "Criar senha nova"}</h1>

        {step === "reset" ? (
          <>
            <p className="hint">
              Se {email.trim()} tiver acesso, o e-mail chega em alguns minutos (veja também o
              spam). Copie o link do botão e cole aqui. Se já clicou, cole o endereço da página
              que abriu, mesmo que ela mostre erro.
            </p>

            <label className="field">
              <span>Link do e-mail</span>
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
          <label className="field">
            <span>E-mail</span>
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
          <label className="field">
            <span>{step === "reset" ? "Senha nova" : "Senha"}</span>
            <input
              type="password"
              autoComplete={step === "reset" ? "new-password" : "current-password"}
              minLength={step === "reset" ? MIN_PASSWORD : undefined}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
        )}

        {error && <p className="error-text" role="alert">{error}</p>}

        <button type="submit" className="button primary" disabled={loading}>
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
          className="button"
          disabled={loading}
          onClick={() => goTo(step === "login" ? "ask" : "login")}
        >
          {step === "login" ? "Esqueci minha senha" : "Voltar"}
        </button>
      </form>
    </main>
  );
}
