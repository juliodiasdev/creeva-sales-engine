/**
 * Classificação dos sinais de código antigo. Fica separada de website.facts (que depende do
 * cheerio) para a avaliação de presença rodar também no servidor sem trazer o leitor de HTML.
 */
export const CUE_NO_DOCTYPE = "sem declaração de documento moderna (doctype)";
export const CUE_OLD_DOCTYPE = "doctype antigo (HTML 4/XHTML)";
export const CUE_FLASH = "usa Flash";
export const CUE_JQUERY = "jQuery antigo (versão 1.x/2.x)";
export const CUE_MOTION_TAGS = "tags obsoletas de movimento ou quadros (marquee, blink, frameset)";

/** Sinais FORTES de código antigo; os demais são fracos e sozinhos não bastam. */
const STRONG_CUES = new Set([CUE_NO_DOCTYPE, CUE_OLD_DOCTYPE, CUE_FLASH, CUE_JQUERY, CUE_MOTION_TAGS]);

/**
 * NONE = nenhum sinal · MINOR = um sinal ou só sinais fracos · STRONG = um sinal forte
 * junto de outro, ou dois fortes. Só STRONG vira problema; MINOR é atenção.
 */
export function legacyLevel(cues: string[]): "NONE" | "MINOR" | "STRONG" {
  if (cues.length === 0) return "NONE";

  const strong = cues.filter((c) => STRONG_CUES.has(c)).length;

  return strong >= 2 || (strong >= 1 && cues.length >= 2) ? "STRONG" : "MINOR";
}
