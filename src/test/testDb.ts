import { DatabaseSync } from "node:sqlite";

import { createFakeSupabase } from "./fakeSupabase";
import { SCHEMA } from "./schema";

/** Cliente fake do Supabase da base de teste atual (usado nos vi.mock). */
let client: ReturnType<typeof createFakeSupabase> | null = null;

export function testClient() {
  if (!client) throw new Error("banco de teste não criado");

  return client;
}

/** Banco em memória, vazio, com as tabelas do app. */
export function createTestDb(): DatabaseSync {
  const db = new DatabaseSync(":memory:");

  db.exec("PRAGMA foreign_keys = ON");
  db.exec(SCHEMA);
  client = createFakeSupabase(db);

  return db;
}
