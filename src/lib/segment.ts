/**
 * Tipo de negócio a partir do segmento (termo da busca) e da categoria do Google.
 * Compara sem acento e só no INÍCIO das palavras ("spa" não casa em "espanhol").
 * É uma pista para perguntar, nunca um fato sobre a empresa.
 */
export type SegmentKind = "BOOKING" | "RETAIL" | "FOOD" | "RECURRING";

const PATTERNS: Record<SegmentKind, RegExp> = {
  BOOKING:
    /\b(odont|dentist|clinic|medic|psic|fisio|nutri|estetic|beleza|salao|barbear|spa\b|advog|veterin|academia|studio|estudio|consultorio|manicure|massagem|personal|pilates)/,
  RETAIL:
    /\b(loja|moda\b|roupa|calcad|joia|movel|moveis|eletro|cosmetic|perfum|livraria|papelaria|presente|brinquedo|pet ?shop|farmacia|suplemento|mercado|comercio|decorac|autopeca|otica)/,
  FOOD:
    /\b(restaurante|lanchonete|pizzaria|hamburguer|padaria|confeitaria|doceria|acougue|sorveteria|cafeteria|marmit|delivery|comida|acai|churrascaria)/,
  RECURRING:
    /\b(academia|escola|curso|idioma|colegio|condominio|assinatura|mensalidade|personal|pilates|crossfit|natacao|danca|creche|faculdade|escolinha)/,
};

const plain = (value: string | null | undefined) =>
  (value ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

export function segmentIs(
  kind: SegmentKind,
  company: { segment?: string | null; category?: string | null },
): boolean {
  return PATTERNS[kind].test(`${plain(company.segment)} ${plain(company.category)}`);
}
