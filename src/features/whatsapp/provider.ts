import { getSetting } from "../settings/settings.service";

export type WhatsAppProvider = "META" | "EVOLUTION";

/** Por onde o app envia e recebe: WhatsApp oficial (Meta) ou Evolution API. */
export async function getWhatsAppProvider(): Promise<WhatsAppProvider> {
  return (await getSetting("whatsapp_provider")) === "EVOLUTION" ? "EVOLUTION" : "META";
}
