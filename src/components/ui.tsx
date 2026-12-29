import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { initials } from "../features/chat/display";

export function Avatar({ name, large }: { name: string; large?: boolean }) {
  const letters = initials(name);

  return (
    <span className={large ? "avatar large" : "avatar"} aria-hidden="true">
      {letters || "#"}
    </span>
  );
}

export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      className="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span />
    </button>
  );
}

export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: { id: T; label: string }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.id} type="button" aria-pressed={o.id === value} onClick={() => onChange(o.id)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Ação que não dá para desfazer: o 1º clique pergunta, o 2º executa. */
export function ConfirmButton({ children, question, confirmLabel, disabled, onConfirm }: { children: ReactNode; question: string; confirmLabel: string; disabled?: boolean; onConfirm: () => void }) {
  const [asking, setAsking] = useState(false);

  if (!asking) {
    return (
      <button type="button" className="button danger" disabled={disabled} onClick={() => setAsking(true)}>
        {children}
      </button>
    );
  }

  return (
    <div className="confirm">
      <p>{question}</p>
      <div className="row">
        <button type="button" className="button danger solid" onClick={() => { setAsking(false); onConfirm(); }}>
          {confirmLabel}
        </button>
        <button type="button" className="button" autoFocus onClick={() => setAsking(false)}>
          Cancelar
        </button>
      </div>
    </div>
  );
}

export function ErrorText({ children }: { children: string }) {
  return children ? <p className="error-text" role="alert">{children}</p> : null;
}

/** Janela pequena para digitar o número de uma conversa nova. */
export function NewConversation({ onClose, onStart }: { onClose: () => void; onStart: (phone: string) => Promise<void> }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [phone, setPhone] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    ref.current?.showModal();
  }, []);

  return (
    <dialog ref={ref} className="dialog" onClose={onClose} aria-labelledby="nova-conversa">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setBusy(true);
          setError("");
          onStart(phone).then(onClose, (err: unknown) => {
            setError(err instanceof Error ? err.message : "Não foi possível abrir a conversa.");
            setBusy(false);
          });
        }}
      >
        <h2 id="nova-conversa">Nova conversa</h2>
        <label className="field">
          <span>Número de WhatsApp</span>
          <input
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="(65) 99999-1234"
            inputMode="tel"
            autoFocus
          />
          <small>Com DDD. Para outro país, comece com + e o código.</small>
        </label>
        <ErrorText>{error}</ErrorText>
        <div className="row end">
          <button type="button" className="button" onClick={() => ref.current?.close()}>
            Cancelar
          </button>
          <button type="submit" className="button primary" disabled={busy || !phone.trim()}>
            {busy ? "Conferindo…" : "Abrir conversa"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
