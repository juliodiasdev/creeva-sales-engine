/**
 * Pedido inequívoco de parar de receber mensagens. Só frases que ninguém usa num atendimento
 * normal: na dúvida, a mensagem segue o caminho comum e o bot (ou você) responde.
 */
const PHRASES =
  /\b(descadastr\w*|me (tire|tira|retire|retira|remova|remove|exclua|exclui) (da|dessa|desta|de sua) (sua )?lista|sair (da|dessa|desta) (sua )?lista|(pare|parem|para) de (me |nos )?(mandar|enviar|chamar|escrever|incomodar) ?(mensage(m|ns))?|n[ãa]o me (chame|chamem|mande|mandem|envie|enviem|escreva|escrevam|incomode|incomodem) mais|chega de mensage(m|ns)|n[ãa]o (quero|desejo) (mais )?receber (mais )?(mensage(m|ns)|contato))/i;

/** Só a palavra, com cortesia em volta ("Sair, por favor"). */
const SHORT = /^\W*((por favor|favor)\W+)?(pare|parem|sair|stop|descadastrar)(\W+(por favor|pfv?r?|obrigad[oa]|obg))*\W*$/i;

export function isOptOut(text: string): boolean {
  const t = text.normalize("NFC");

  return PHRASES.test(t) || SHORT.test(t);
}
