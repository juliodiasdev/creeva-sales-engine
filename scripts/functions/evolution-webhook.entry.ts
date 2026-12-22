// Entrada da função `evolution-webhook` (Deno). O código de verdade está em src/server e src/features.
import { defaultDeps } from "../../src/features/bot/bot.service";
import { sendText } from "../../src/features/evolution/evolution.api";
import { handleWebhookRequest } from "../../src/server/evolutionWebhook.handler";

declare const Deno: any;
declare const EdgeRuntime: any;

const config = () => ({
  baseUrl: Deno.env.get("EVOLUTION_API_URL") ?? "",
  apiKey: Deno.env.get("EVOLUTION_API_KEY") ?? "",
  instance: Deno.env.get("EVOLUTION_INSTANCE") ?? "",
});

Deno.serve((req: Request) =>
  handleWebhookRequest(
    req,
    { secret: Deno.env.get("EVOLUTION_WEBHOOK_SECRET") ?? "", instance: config().instance },
    {
      deps: defaultDeps((phone, text, delayMs) => sendText(config(), phone, text, { delayMs })),
      // O bot responde DEPOIS de a Evolution receber o "ok": a função continua viva até terminar.
      background: (work) => (typeof EdgeRuntime !== "undefined" ? EdgeRuntime.waitUntil(work) : void work),
    },
  ),
);
