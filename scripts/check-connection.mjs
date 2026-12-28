// Impede publicar um instalador sem conexão ou com chave errada/secreta.
import { connectionProblem } from "../src/lib/connection.ts";

const url = process.env.VITE_SUPABASE_URL ?? "";
const key = process.env.VITE_SUPABASE_ANON_KEY ?? "";

const problem =
  !url || !key
    ? "Crie VITE_SUPABASE_URL e VITE_SUPABASE_ANON_KEY em Settings > Secrets and variables > Actions > Variables."
    : connectionProblem(url, key);

if (problem) {
  console.error(`::error::${problem}`);
  process.exit(1);
}

const response = await fetch(`${url}/auth/v1/settings`, {
  headers: { apikey: key },
  signal: AbortSignal.timeout(20_000),
});

if (!response.ok) {
  console.error(`::error::O Supabase recusou a conexão (HTTP ${response.status}).`);
  process.exit(1);
}

console.log("Conexão conferida: o instalador vai abrir direto no login.");
