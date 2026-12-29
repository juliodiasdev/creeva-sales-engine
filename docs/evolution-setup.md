# WhatsApp pela Evolution API

> A Evolution API não é a API oficial da Meta: ela usa a conexão do WhatsApp Web. Mandar mensagem em
> massa para quem não pediu pode levar o WhatsApp a bloquear o número. Use um número da empresa.

## 1. Servidor

Veja [`deploy/vps/README.md`](../deploy/vps/README.md). Ao final você tem o endereço do servidor e a
chave global (`AUTHENTICATION_API_KEY`). Versões 2.4 ou mais novas pedem licença; a 2.3.x não.

## 2. Funções no Supabase

| Função | Arquivo | Verify JWT |
|---|---|---|
| `evolution-send` | `supabase/functions/evolution-send/index.ts` | **Ligado** |
| `evolution-webhook` | `supabase/functions/evolution-webhook/index.ts` | **Desligado** (a proteção é o segredo) |

Segredos das funções: `EVOLUTION_API_URL`, `EVOLUTION_API_KEY`, `EVOLUTION_INSTANCE`. O
`EVOLUTION_WEBHOOK_SECRET` só vale até o app gerar um segredo próprio, o que acontece ao conectar ou
em **Conexão → Refazer ligação**. O segredo novo é aleatório, fica na tabela `app_secrets` e vai só no
cabeçalho `x-webhook-secret`.

## 3. No app

1. **Conexão → Conectar** e ler o QR Code no celular do número.
2. Mandar uma mensagem de outro celular: ela aparece em **Conversas**.
3. **Bot**: salvar a chave do Claude, escrever as instruções e testar ao lado.
4. Ligar o bot.

## 4. Quando o bot responde

Responde só quem escreveu, com o que está nas instruções. Junta mensagens seguidas numa resposta.

Passa a conversa para você e silencia nela quando: a resposta não está nas instruções; a pessoa pede
alguém da equipe; chega foto, vídeo ou documento (no primeiro áudio ele pede texto); um limite é
atingido; a mensagem chegou com mais de 6 horas de atraso; ou houve falha. Também silencia quando você
responde, pelo app ou pelo celular. **Passar para o bot** devolve a conversa.

"Pare", "sair" e pedidos parecidos bloqueiam qualquer envio para a pessoa.

## 5. Se algo não funciona

| Sintoma | O que fazer |
|---|---|
| Mensagem não aparece | **Conexão → Refazer ligação** e testar de novo |
| WhatsApp desconectado | **Conexão → Conectar** |
| "recusou a chave (apikey)" | conferir `EVOLUTION_API_KEY` nos segredos |
| Bot não responde | ver se está ligado, no horário, e se a conversa não está "Com você" |
