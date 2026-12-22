const NUMBER_WORD =
  "um|dois|tr[êe]s|quatro|cinco|seis|sete|oito|nove|dez|vinte|trinta|quarenta|cinquenta|cem|cento|duzent\\w+|quinhent\\w+|mil";

const MONEY = new RegExp(
  [
    "r\\$",
    "us\\$",
    "\\bd[óo]lar(es)?\\b",
    `(\\d|\\b(${NUMBER_WORD})\\b)\\s*(mil\\s*)?(reais|real)\\b`,
    "\\d\\s*(mil|k)\\b",
    "\\d\\s*%",
    "\\bpor ?cento\\b",
    // 1.500,00 · 2000/mês · por mês · mensalidade
    "\\b\\d{1,3}(\\.\\d{3})+(,\\d{2})?\\b",
    "\\d\\s*(\\/|por )\\s*m[êe]s",
    "\\bmensalidade\\b|\\bvalor mensal\\b|\\binvestimento de\\b",
  ].join("|"),
  "i",
);

/** Prazo, tempo de mercado, "já atendemos" e garantia: a agência não pode prometer nem inventar. */
const PROMISE = new RegExp(
  [
    `\\b(\\d+|um|uma|dois|duas|tr[êe]s|quatro|cinco|seis|sete|oito|nove|dez|quinze|vinte|trinta)\\s*(dias?|semanas?|meses|m[êe]s|anos?)\\b`,
    "\\bj[áa] (atendemos|ajudamos|fizemos|entregamos|desenvolvemos|trabalhamos com)\\b",
    "\\b(garantimos|garantia de|garantido|sem risco|resultado certo)\\b",
  ].join("|"),
  "i",
);

/**
 * Frases em que o remetente diz que VIU, VISITOU ou CONHECE a empresa. O app só sabe o que
 * está nos sinais: sem evidência, essa frase é inventada.
 */
const PERSONAL_EXPERIENCE =
  /\b(conheci|conhecemos|acompanho|acompanhamos|visitei|visitamos|pesquisei|analisei|notei|reparei|olhei|dei uma olhada|vi (o|a|os|as|que|seu|sua|seus|suas|voc[êe]s)|vimos (o|a|os|as|que))\b/i;

export function claimsPersonalExperience(text: string): boolean {
  return PERSONAL_EXPERIENCE.test(text);
}

/** Versão estreita para respostas numa conversa ("vi sua mensagem" é normal): só pesquisa/visita/acompanhamento. */
export function claimsResearch(text: string): boolean {
  return /\b(conheci|conhecemos|acompanho|acompanhamos|visitei|visitamos|pesquisei|analisei|dei uma olhada)\b/i.test(text);
}

const LINK =
  /https?:\/\/|www\.|\b[\w-]+\.(com|net|org|io|app|me|ly|co|br|dev|site|store)\b/i;

const PHONE = /(\d[\s().-]?){8,}/;

/**
 * Regras de conteúdo para qualquer texto que a IA escreva para um lead:
 * nada de preço/porcentagem inventados, links ou telefones.
 * Devolve a mensagem de erro, ou null se o texto está limpo.
 */
export function forbiddenContent(text: string): string | null {
  if (MONEY.test(text)) {
    return "cita valores em dinheiro ou porcentagens: não informe preços nem números que não estejam nos dados; proponha uma conversa para entender o escopo.";
  }

  if (LINK.test(text)) {
    return "contém link ou endereço de site: não envie links.";
  }

  if (PHONE.test(text)) {
    return "contém um número de telefone: não informe contatos.";
  }

  if (PROMISE.test(text)) {
    return "cita prazo, tempo de mercado, trabalhos já feitos ou garantia: não prometa nem invente.";
  }

  return null;
}
