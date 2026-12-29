import { useCallback, useEffect, useRef, useState } from "react";

import { listAgents } from "./features/bot/agents";
import type { Agent } from "./features/bot/agents";
import { loadBotSettings } from "./features/bot/bot.settings";
import type { BotSettings } from "./features/bot/bot.settings";
import { listContacts, onChatChange, unseenCounts } from "./features/chat/chat.queries";
import type { Contact } from "./features/chat/chat.types";
import { repairWebhook, serverStatus, syncContacts } from "./features/chat/server.client";
import type { ServerStatus } from "./features/chat/server.client";
import { errorMessage } from "./lib/format";

export interface ChatState {
  /** null enquanto carrega. */
  contacts: Contact[] | null;
  unseen: Map<number, number>;
  settings: BotSettings | null;
  agents: Agent[];
  /** Trazendo a agenda do WhatsApp. */
  syncing: boolean;
  sync: () => Promise<{ contacts: number; chats: number }>;
  /** undefined enquanto consulta. */
  server: ServerStatus | undefined;
  error: string;
  /** Muda a cada atualização do banco: quem mostra mensagens recarrega. */
  version: number;
  refresh: () => Promise<void>;
  refreshServer: () => Promise<void>;
}

/** Dados que todas as telas compartilham, sempre atualizados. */
export function useChat(): ChatState {
  const [contacts, setContacts] = useState<Contact[] | null>(null);
  const [unseen, setUnseen] = useState<Map<number, number>>(new Map());
  const [settings, setSettings] = useState<BotSettings | null>(null);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [server, setServer] = useState<ServerStatus | undefined>(undefined);
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  const latest = useRef(0);
  const repaired = useRef(false);
  const synced = useRef(false);

  const refresh = useCallback(async () => {
    const turn = ++latest.current;

    try {
      const [c, u, s, a] = await Promise.all([listContacts(), unseenCounts(), loadBotSettings(), listAgents()]);

      // Uma consulta mais nova já respondeu: esta ficou velha.
      if (turn !== latest.current) return;

      setContacts(c);
      // Só o que é de quem está na lista (conversas de um número anterior não contam).
      setUnseen(new Map([...u].filter(([id]) => c.some((x) => x.id === id))));
      setSettings(s);
      setAgents(a);
      setError("");
      setVersion((v) => v + 1);
    } catch (err) {
      if (turn === latest.current) setError(errorMessage(err, "Não foi possível atualizar as conversas."));
    }
  }, []);

  const sync = useCallback(async () => {
    setSyncing(true);

    try {
      const result = await syncContacts();

      await refresh();

      return result;
    } finally {
      setSyncing(false);
    }
  }, [refresh]);

  const refreshServer = useCallback(async () => {
    try {
      const status = await serverStatus();

      setServer(status);

      // Primeira abertura da versão nova: troca o segredo antigo do recebimento por um só do servidor.
      if (status.state === "open" && !status.secured && !repaired.current) {
        repaired.current = true;
        await repairWebhook();
        setServer({ ...status, secured: true });
      }

      // Primeira vez com este número: traz a agenda sozinho. Depois, só pelo botão em Contatos.
      if (status.state === "open" && !status.synced && !synced.current) {
        synced.current = true;
        await sync().catch(() => undefined);
        synced.current = false;
      }
    } catch (err) {
      setServer((s) => ({ state: null, secured: s?.secured ?? true, synced: s?.synced ?? true, error: errorMessage(err, "Sem resposta do servidor.") }));
    }
  }, [sync]);

  useEffect(() => {
    void refresh();
    void refreshServer();

    const stop = onChatChange(() => void refresh());
    const poll = setInterval(() => void refreshServer(), 60_000);

    return () => {
      stop();
      clearInterval(poll);
    };
  }, [refresh, refreshServer]);

  return { contacts, unseen, settings, agents, syncing, sync, server, error, version, refresh, refreshServer };
}
