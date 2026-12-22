// Entrada da função `evolution-send` (Deno). O código de verdade está em src/server.
import { handleSendRequest } from "../../src/server/evolutionSend.handler";

declare const Deno: any;

Deno.serve((req: Request) =>
  handleSendRequest(req, {
    apiUrl: Deno.env.get("EVOLUTION_API_URL") ?? "",
    apiKey: Deno.env.get("EVOLUTION_API_KEY") ?? "",
    instance: Deno.env.get("EVOLUTION_INSTANCE") ?? "",
    webhookSecret: Deno.env.get("EVOLUTION_WEBHOOK_SECRET") ?? "",
    supabaseUrl: Deno.env.get("SUPABASE_URL") ?? "",
    anonKey: Deno.env.get("SUPABASE_ANON_KEY") ?? "",
    serviceKey: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
  }),
);
