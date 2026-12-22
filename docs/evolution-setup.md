# WhatsApp pela Evolution API: da prospecção ao bot

O caminho completo, com o que o app faz sozinho e o que continua sendo decisão sua:

1. **Prospectar** (Google Maps) → cada busca vira uma lista com nome e data.
2. **Enriquecer e avaliar** (site, redes, presença digital, potencial de automação) → você qualifica.
3. **Fila de envio**: a mensagem de cada empresa vem pronta. Você revisa e aprova.
4. **Envio pela Evolution API**: uma a uma ou em lote, com intervalo, só em horário comercial, só para número com WhatsApp, respeitando o limite do dia e a lista de "não contatar".
5. **Bot de respostas (servidor, 24 h)**: só responde a quem já escreveu. O resto passa para você.

> **Atenção, o risco é real.** A Evolution API não é a API oficial da Meta: ela usa o protocolo do
> WhatsApp Web. Mandar mensagem para quem não pediu pode levar o WhatsApp a restringir ou banir o
> número. Use um **número dedicado** (não o principal da empresa), mantenha o limite diário baixo no
> começo e deixe a opção de sair em toda primeira mensagem (o app já acrescenta).

## 1. Servidor da Evolution API (na sua VPS)

Veja [`deploy/vps/README.md`](../deploy/vps/README.md): o pacote de instalação organizado para
conviver com outros projetos da mesma VPS (pasta própria, rede própria, porta só local, backup).

Ao final você terá: o **endereço** do servidor (ex.: `https://evolution.suaempresa.com.br`) e a
**chave global** (`AUTHENTICATION_API_KEY`).

> As versões 2.4 ou mais novas da Evolution API pedem ativação de licença; sem ela as chamadas
> respondem erro 503 `LICENSE_REQUIRED` (o app mostra uma mensagem clara). Ative a licença ou fixe uma
> versão 2.3.x.

## 2. Funções no Supabase

Nenhuma tabela nova: o bot usa as mesmas de antes (`whatsapp_events`, `conversations`,
`conversation_messages`). Se ainda não rodou o `supabase/schema.sql` da versão atual, rode.

Em **Edge Functions → Deploy a new function** (editor do painel):

| Função | Arquivo para colar | Verify JWT |
|---|---|---|
| `evolution-send` | `supabase/functions/evolution-send/index.ts` | **Ligado** |
| `evolution-webhook` | `supabase/functions/evolution-webhook/index.ts` | **Desligado** (a Evolution não faz login; a proteção é o segredo) |

Em **Edge Functions → Secrets**:

| Segredo | Valor |
|---|---|
| `EVOLUTION_API_URL` | endereço do servidor da Evolution |
| `EVOLUTION_API_KEY` | chave global do servidor |
| `EVOLUTION_INSTANCE` | nome da instância, ex.: `creava` |
| `EVOLUTION_WEBHOOK_SECRET` | uma senha longa que você inventa |

As duas funções são **geradas** a partir do código do app (uma única fonte de verdade). Depois de
mudar o código, rode `npm run build:functions` e cole de novo. Um teste avisa se os arquivos estiverem
desatualizados.

## 3. No app (Configurações → Evolution API)

1. **Criar instância e webhook** (cria a instância na Evolution já apontando para `evolution-webhook`).
2. **Gerar QR Code** e ler no celular: WhatsApp → Configurações → Aparelhos conectados.
3. Escolha **Evolution API** como caminho de envio.
4. **Teste o recebimento**: mande uma mensagem de outro celular para o número. Ela deve aparecer em
   Conversas (e o painel passa a mostrar "Recebimento funcionando").

## 4. Primeiro contato pela fila

Em **Fila de envio** aparecem os botões **Enviar pela Evolution** (uma) e **Enviar todas** (lote).
O lote exige confirmação, espera entre as mensagens (padrão ~60 s, varia de 60% a 140%), mostra o
andamento, tem botão **Parar** e para sozinho: 3 falhas seguidas, limite do dia, fim do horário
comercial. A tela da fila precisa ficar aberta: sair dela para o lote.

Antes de cada envio o app confere: lista de "não contatar" (no app **e** na função), horário
(segunda a sábado, 8 h às 19 h, Brasília), limite diário (padrão 20, sem contar as respostas do bot), se
já saiu mensagem para o mesmo número nas últimas 24 horas e se o número tem WhatsApp. Número sem WhatsApp
é pulado e fica na fila.

Se a Evolution demorar demais para responder, o app avisa que a mensagem **pode** ter saído e o lote
para: confira no WhatsApp antes de repetir.

## 5. O bot de respostas

Desligado por padrão. Em Configurações, marque **Responder automaticamente**.

O que ele faz:
- Responde **só a quem já escreveu** e está em abordagem (nunca inicia conversa).
- Escreve com o Claude, com as mesmas regras do rascunho: sem preço, sem link, sem inventar dado,
  sem dizer que "viu" algo que o app não verificou.
- Primeira resposta termina com "— Assistente virtual da {empresa}" (pode desligar).
- Junta mensagens seguidas numa resposta só (espera alguns segundos).

O que ele **não** faz (passa a conversa para você e silencia até você clicar em **Devolver ao bot**):
- Pedido formal de parar ("pare", "sair", "quero sair", "descadastrar"): suprime a empresa e confirma **uma vez**.
- Algo que parece "não quero" sem as palavras formais.
- Áudio (pede texto uma vez; no segundo, passa para você), imagem, vídeo, documento.
- Dúvida de preço, jurídica, irritação, pedido de falar com humano, **aceitar conversar/pedir reunião**.
- Limite de respostas seguidas (padrão 6), limite diário (padrão 100) ou fora do horário configurado.
- Mensagem entregue com mais de 6 horas de atraso (o número ficou desconectado e voltou).
- Empresa em proposta, reunião, cliente ou perdida.
- Se **você responder pelo celular**, o bot pausa sozinho naquela conversa.

Antes de enviar, o bot confere de novo se você não marcou "não contatar", assumiu a conversa ou o
desligou enquanto ele escrevia. Voltar o caminho de envio para o WhatsApp oficial também desliga o bot.

Cada mensagem do bot aparece no histórico como **"Bot (respondeu sozinho)"**.

## 6. Se algo não funciona

| Sintoma | Causa provável |
|---|---|
| "Ainda não instalado" | as funções ainda não foram coladas no Supabase |
| "Faltam segredos" | falta um dos quatro segredos acima |
| "recusou a chave" | `EVOLUTION_API_KEY` errada |
| "LICENSE_REQUIRED" / "ativação de licença" | versão 2.4+ da Evolution sem licença |
| "Desconectado" | o QR expirou ou o celular saiu: gere de novo |
| Mensagem recebida não aparece | webhook não configurado (clique **Reconfigurar webhook**) ou segredo diferente nos dois lados |
| Bot não responde | está desligado, a conversa está "com você", fora do horário, ou o contato não está em abordagem |

## Pontos que a documentação da Evolution não confirma (por isso o app é defensivo)

- **Formato do evento de mensagem recebida**: a documentação não traz exemplo. O leitor aceita as
  variações conhecidas e **ignora o que não reconhece**. O conteúdo bruto fica em
  `whatsapp_events.raw`. No primeiro teste, confira se a mensagem apareceu; se não, o `raw` mostra o que
  chegou.
- **Formato do envio de texto**: a documentação mostra `textMessage.text`; versões 2.x usam `text`. O app
  manda os dois e, se a API recusar, tenta cada um sozinho.
- **Número escondido (`@lid`)**: sem o número real o app **não inventa** e a mensagem
  fica para você em Conversas. Se for um pedido de parar, veja quem é no celular e marque a empresa.
- **Cabeçalhos do webhook**: não está claro se a Evolution repassa cabeçalhos próprios; por isso o
  segredo vai também na URL (`?secret=`).
