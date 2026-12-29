import { useEffect, useState } from "react";

import "./App.css";

import { PAGES, Rail } from "./components/Rail";
import type { PageId } from "./components/Rail";
import { getSession, onAuthChange, signOut } from "./lib/auth";
import { AgentsPage } from "./pages/AgentsPage";
import { BotPage } from "./pages/BotPage";
import { ConnectionPage } from "./pages/ConnectionPage";
import { ContactsPage } from "./pages/ContactsPage";
import { FlowsPage } from "./pages/FlowsPage";
import { InboxPage } from "./pages/InboxPage";
import { LoginPage } from "./pages/LoginPage";
import { useChat } from "./useChat";

function Workspace({ email }: { email: string }) {
  const chat = useChat();
  const [page, setPage] = useState<PageId>("inbox");
  const [selected, setSelected] = useState<number | null>(null);

  // Cmd/Ctrl + 1…6 troca de tela.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const target = (e.metaKey || e.ctrlKey) && !e.altKey ? PAGES[Number(e.key) - 1] : undefined;

      if (target) {
        e.preventDefault();
        setPage(target.id);
      }
    }

    window.addEventListener("keydown", onKey);

    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const connected = chat.server === undefined || chat.server.state === null ? null : chat.server.state === "open";

  function open(contactId: number) {
    setSelected(contactId);
    setPage("inbox");
  }

  return (
    <div className="app">
      <Rail
        current={page}
        unread={chat.unseen.size}
        botOn={chat.settings?.enabled ?? false}
        connected={connected}
        email={email}
        onNavigate={setPage}
        onSignOut={() => void signOut()}
      />

      <main className="stage">
        {connected === false && page !== "connection" && (
          <div className="notice bad">
            <span>O WhatsApp está desconectado: nenhuma mensagem entra ou sai.</span>
            <button type="button" className="button small" onClick={() => setPage("connection")}>
              Conectar
            </button>
          </div>
        )}
        {chat.error && (
          <div className="notice bad" role="alert">
            <span>{chat.error}</span>
            <button type="button" className="button small" onClick={() => void chat.refresh()}>
              Tentar de novo
            </button>
          </div>
        )}

        {page === "inbox" && <InboxPage chat={chat} selected={selected} onSelect={setSelected} />}
        {page === "contacts" && <ContactsPage chat={chat} onOpen={open} />}
        {page === "agents" && <AgentsPage chat={chat} onNavigate={setPage} />}
        {page === "flows" && <FlowsPage chat={chat} />}
        {page === "bot" && <BotPage chat={chat} onNavigate={setPage} />}
        {page === "connection" && <ConnectionPage chat={chat} />}
      </main>
    </div>
  );
}

export default function App() {
  // undefined = conferindo a sessão; null = sem login.
  const [email, setEmail] = useState<string | null | undefined>(undefined);

  useEffect(() => {
    getSession().then(
      (s) => setEmail(s ? (s.user.email ?? "") : null),
      () => setEmail(null),
    );

    return onAuthChange((s) => setEmail(s ? (s.user.email ?? "") : null));
  }, []);

  if (email === undefined) return <div className="boot" aria-label="Abrindo o Creava" />;

  return email === null ? <LoginPage /> : <Workspace email={email} />;
}
