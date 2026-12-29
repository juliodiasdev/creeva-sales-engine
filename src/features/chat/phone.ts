/** Contato cujo número o WhatsApp esconde: guardamos o identificador "…@lid". */
export const isHiddenNumber = (phone: string): boolean => phone.endsWith("@lid");

/**
 * Chave única do contato a partir do número do WhatsApp (sempre com DDI). O WhatsApp às vezes
 * entrega o celular brasileiro sem o 9º dígito: aqui ele sempre volta, para a mesma pessoa
 * nunca virar dois contatos.
 */
export function contactKey(waNumber: string): string {
  if (isHiddenNumber(waNumber)) return waNumber;

  const d = waNumber.replace(/\D/g, "");

  return /^55[1-9]\d[6-9]\d{7}$/.test(d) ? `${d.slice(0, 4)}9${d.slice(4)}` : d;
}

/** Número digitado por você: sem DDI vale como brasileiro. Null se não parece um telefone. */
export function parseTypedPhone(text: string): string | null {
  const international = text.trim().startsWith("+");
  const d = text.replace(/\D/g, "").replace(/^0+/, "");
  const full = !international && (d.length === 10 || d.length === 11) ? `55${d}` : d;

  if (full.startsWith("55") && !/^55[1-9]\d\d{8,9}$/.test(full)) return null;

  return full.length >= 10 && full.length <= 15 ? contactKey(full) : null;
}

/** +55 (65) 99999-1234 */
export function formatPhone(phone: string): string {
  if (isHiddenNumber(phone)) return "Número oculto pelo WhatsApp";

  const br = phone.match(/^55(\d{2})(\d{4,5})(\d{4})$/);

  return br ? `+55 (${br[1]}) ${br[2]}-${br[3]}` : `+${phone}`;
}
