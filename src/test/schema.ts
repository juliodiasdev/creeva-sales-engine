/** Espelho em SQLite de supabase/schema.sql (um teste confere que as colunas batem). */
const NOW = "(strftime('%Y-%m-%dT%H:%M:%fZ','now'))";

export const SCHEMA = `
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT ${NOW});
CREATE TABLE app_secrets (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT ${NOW});
CREATE TABLE chat_agents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  tone TEXT NOT NULL DEFAULT '',
  instructions TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT 'claude-sonnet-5-6',
  created_at TEXT NOT NULL DEFAULT ${NOW}
);
CREATE TABLE chat_flows (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 0,
  graph TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT ${NOW}
);
CREATE TABLE chat_contacts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  channel TEXT NOT NULL DEFAULT 'creava',
  phone TEXT NOT NULL,
  wa_number TEXT NOT NULL,
  name TEXT,
  custom_name TEXT,
  notes TEXT,
  tags TEXT NOT NULL DEFAULT '',
  bot_mode TEXT NOT NULL DEFAULT 'AUTO' CHECK (bot_mode IN ('AUTO','ON','OFF')),
  handoff_reason TEXT,
  bot_since TEXT,
  opted_out INTEGER NOT NULL DEFAULT 0,
  last_message TEXT,
  last_direction TEXT,
  last_message_at TEXT NOT NULL DEFAULT ${NOW},
  created_at TEXT NOT NULL DEFAULT ${NOW},
  photo_url TEXT,
  chat_jid TEXT,
  agent_id INTEGER REFERENCES chat_agents(id) ON DELETE SET NULL,
  flow_state TEXT,
  UNIQUE (channel, phone)
);
CREATE TABLE chat_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  contact_id INTEGER NOT NULL REFERENCES chat_contacts(id) ON DELETE CASCADE,
  wamid TEXT,
  direction TEXT NOT NULL CHECK (direction IN ('IN','OUT')),
  author TEXT NOT NULL,
  body TEXT NOT NULL,
  media TEXT,
  raw TEXT,
  status TEXT NOT NULL,
  seen INTEGER NOT NULL DEFAULT 0,
  sent_at TEXT NOT NULL DEFAULT ${NOW},
  created_at TEXT NOT NULL DEFAULT ${NOW},
  UNIQUE (contact_id, wamid)
);`;
