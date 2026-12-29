# Creava

Chatbot de WhatsApp com caixa de entrada: conversas e contatos em um aplicativo de computador (Mac e Windows) e um bot que responde sozinho com as instruções da empresa, usando o Claude.

- **App**: Tauri 2 + React. Só pede e-mail e senha.
- **Servidor**: Supabase (banco, login e duas Edge Functions). As chaves ficam nele, nunca no app.
- **WhatsApp**: Evolution API na VPS, instância `creava` ([docs/evolution-setup.md](docs/evolution-setup.md)).

## Instalar

Baixe a versão mais nova em **Releases**: `.dmg` no Mac, `.exe` no Windows. Os dois sistemas pedem uma liberação na primeira abertura, porque o app não tem assinatura paga.

## Desenvolver

```sh
npm install
npm run dev               # telas, no navegador
npm run tauri dev         # aplicativo
npm test
npm run build:functions   # depois de mexer em src/server, src/features/bot, chat, ai ou evolution
```

`supabase/functions/*/index.ts` é gerado: não edite. O caminho de uma mensagem é `src/server/evolutionWebhook.handler.ts`, depois `src/features/bot/bot.service.ts`.

## Publicar

1. Banco: rode `supabase/schema.sql` (e, vindo da 0.x, `supabase/importar-historico.sql` uma vez).
2. Publique `evolution-webhook` (JWT desligado) e `evolution-send` (JWT ligado).
3. Mude a versão em `package.json`, `src-tauri/tauri.conf.json` e `src-tauri/Cargo.toml` e dispare o workflow **Release** na `main`.
