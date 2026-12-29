# Supabase

1. Crie o projeto e rode `supabase/schema.sql` no SQL Editor. Pode repetir quando o arquivo mudar.
2. Em Authentication, crie o usuário e desligue "Allow new users to sign up".
3. Publique as funções de `supabase/functions` (veja [evolution-setup.md](evolution-setup.md)).
4. Para usar outro banco em desenvolvimento, defina `VITE_SUPABASE_URL` e `VITE_SUPABASE_ANON_KEY`.

A tabela `app_secrets` guarda a chave do Claude e o segredo do webhook. Ela não tem nenhuma política de acesso: só as funções do servidor conseguem ler.
