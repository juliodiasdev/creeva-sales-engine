import { Bot, LogOut, MessagesSquare, SlidersHorizontal, Smartphone, UsersRound, Workflow } from "lucide-react";
import type { LucideIcon } from "lucide-react";

import logo from "../assets/creava-logo.svg";

export type PageId = "inbox" | "contacts" | "agents" | "flows" | "bot" | "connection";

export const PAGES: { id: PageId; label: string; icon: LucideIcon }[] = [
  { id: "inbox", label: "Conversas", icon: MessagesSquare },
  { id: "contacts", label: "Contatos", icon: UsersRound },
  { id: "agents", label: "Agentes", icon: Bot },
  { id: "flows", label: "Fluxos", icon: Workflow },
  { id: "bot", label: "Bot", icon: SlidersHorizontal },
  { id: "connection", label: "Conexão", icon: Smartphone },
];

interface Props {
  current: PageId;
  unread: number;
  botOn: boolean;
  /** null = ainda não se sabe. */
  connected: boolean | null;
  email: string;
  onNavigate: (page: PageId) => void;
  onSignOut: () => void;
}

export function Rail({ current, unread, botOn, connected, email, onNavigate, onSignOut }: Props) {
  return (
    <nav className="rail" aria-label="Principal">
      <img className="rail-logo" src={logo} alt="Creava" />

      {PAGES.map(({ id, label, icon: Icon }) => (
        <button key={id} type="button" className="rail-item" aria-current={id === current ? "page" : undefined} onClick={() => onNavigate(id)}>
          <span className="rail-icon">
            <Icon size={21} strokeWidth={1.75} aria-hidden="true" />
            {id === "inbox" && unread > 0 && (
              <span className="rail-badge">
                {unread > 99 ? "99+" : unread}
                <span className="sr-only"> não lidas</span>
              </span>
            )}
            {id === "bot" && <span className={botOn ? "dot ok" : "dot off"} title={botOn ? "Bot ligado" : "Bot desligado"} />}
            {id === "connection" && connected !== null && (
              <span className={connected ? "dot ok" : "dot bad"} title={connected ? "WhatsApp conectado" : "WhatsApp desconectado"} />
            )}
          </span>
          {label}
        </button>
      ))}

      <button type="button" className="rail-item rail-out" title={email} onClick={onSignOut}>
        <LogOut size={19} strokeWidth={1.75} aria-hidden="true" />
        Sair
      </button>
    </nav>
  );
}
