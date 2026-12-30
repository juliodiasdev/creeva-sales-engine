// Entrada da função `evolution-webhook` (Deno). O código de verdade está em src/server e src/features.
import { claudeClient } from "../../src/features/ai/anthropic.client";
import { getOwnerNumber, sendText } from "../../src/features/evolution/evolution.api";
import { handleWebhookRequest } from "../../src/server/evolutionWebhook.handler";

declare const Deno: any;
declare const EdgeRuntime: any;

const config = (instance: string) => ({
  baseUrl: Deno.env.get("EVOLUTION_API_URL") ?? "",
  apiKey: Deno.env.get("EVOLUTION_API_KEY") ?? "",
  instance,
});

Deno.serve((req: Request) =>
  handleWebhookRequest(
    req,
    { secret: Deno.env.get("EVOLUTION_WEBHOOK_SECRET") ?? "", instance: Deno.env.get("EVOLUTION_INSTANCE") ?? "" },
    {
      deps: {
        claude: claudeClient(),
        send: (to, text, delayMs, instance) => sendText(config(instance), to, text, { delayMs }),
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
        now: () => new Date(),
        debounceMs: 6_000,
      },
      owner: (instance) => getOwnerNumber(config(instance), fetch),
      // O bot responde DEPOIS de a Evolution receber o "ok": a função continua viva até terminar.
      background: (work) => (typeof EdgeRuntime !== "undefined" ? EdgeRuntime.waitUntil(work) : void work),
    },
  ),
);
