# VPS compartilhada: Evolution API e a organização para os próximos projetos

Pacote para colocar a Evolution API na sua VPS **sem bagunçar o que já roda lá** e deixar um padrão
para os próximos projetos. Nada aqui altera outro container, o firewall ou o seu proxy.

## Em 4 passos

1. **Veja o que já existe** (só leitura; não altera nada e não mostra senhas):
   ```bash
   bash inspect.sh > vps-inspecao.txt
   ```
   Cole o conteúdo para o Claude: ele confere porta livre, proxy em uso (Nginx/Caddy/Traefik/painel) e espaço.
2. **Instale a Evolution** (isolada em `/opt/stacks/evolution`):
   ```bash
   bash evolution/install.sh --domain evolution.seudominio.com.br
   # antes de subir, para revisar:  --no-start     para simular: --dry-run
   ```
3. **HTTPS no domínio**: aponte o DNS para a VPS e use o modelo da pasta `proxy/` que combina com o seu
   proxy (Nginx, Caddy ou Traefik). O script gera o arquivo já com o seu domínio e a porta, mas **não o
   aplica**: você decide.
4. **Supabase**: cadastre os 4 segredos que o script imprime (veja
   [`docs/evolution-setup.md`](../../docs/evolution-setup.md)).

## O que o pacote faz (e não faz)

| Faz | Não faz |
|---|---|
| Cria só `/opt/stacks/evolution` e uma linha em `/opt/stacks/STACKS.md` | Mexer em outros containers, redes, volumes, firewall ou proxy |
| Gera as senhas (`.env` com permissão 600) | Colocar senha no Git ou em log |
| Publica a API **só em `127.0.0.1:<porta>`** | Abrir porta para a internet (o acesso externo passa pelo seu proxy) |
| Postgres e Redis só na rede interna, sem porta no host | Usar `:latest` (a versão fica fixa; padrão v2.3.8) |
| Limita logs (10 MB × 3) e memória por container | Subir o painel `frontend` do compose oficial (ele abria a porta 3000 em todas as interfaces) |

## As regras de convivência (use nos próximos projetos também)

1. **Uma pasta por projeto**: `/opt/stacks/<projeto>/` com `docker-compose.yml`, `.env` (600), `backups/`.
2. **Nome do projeto compose único** (`name:` no topo) e nomes de container/rede/volume com o prefixo do
   projeto. Assim nada colide.
3. **Portas só em `127.0.0.1`** e **uma única porta de entrada pública** (o proxy reverso, 80/443). O
   firewall abre só 22, 80 e 443.
4. **Registre a porta local e o domínio em `/opt/stacks/STACKS.md`**: antes de usar uma porta nova, confira
   essa tabela (o `install.sh` já preenche a linha da Evolution).
5. **Versão fixa de imagem** e atualização **sempre com backup antes**.
6. **Limites** (`mem_limit`) e **logs com tamanho máximo**, para um projeto não derrubar os outros.
7. **Banco e Redis por projeto**, nunca compartilhados entre projetos.
8. **Segredos** só no `.env` do projeto (600) e nos segredos do Supabase; nunca no Git.

Exemplo do mapa (`/opt/stacks/STACKS.md`):

| Projeto | Pasta | Porta local | Domínio | Instalado em |
|---|---|---|---|---|
| evolution | /opt/stacks/evolution | 18080 | evolution.seudominio.com.br | 2026-12-18 |

## Dia a dia

```bash
cd /opt/stacks/evolution
bash status.sh                      # saúde, memória, últimos avisos
bash backup.sh                      # banco + sessões do WhatsApp (guarda 7)
bash update.sh --tag v2.3.8         # faz backup, troca a versão e sobe
docker compose logs -f api          # acompanhar
docker compose down                 # para (mantém os dados); NUNCA use "down -v" sem backup
```
Agende o backup no cron do root: `0 3 * * *  /opt/stacks/evolution/backup.sh >> /opt/stacks/evolution/backups/backup.log 2>&1`
e copie a pasta `backups/` para fora da VPS de vez em quando.

## Observações importantes

- **Licença**: a Evolution API **2.4 ou mais nova** exige ativação (sem ela, HTTP 503 `LICENSE_REQUIRED`).
  O padrão aqui é a **v2.3.8** (existe no Docker Hub, sem essa exigência). O `update.sh` avisa antes de
  aceitar uma 2.4+.
- **Se você usa Coolify, Easypanel, Dokploy ou Portainer**, instale pela interface deles usando o
  `docker-compose.yml` desta pasta e o `.env.example`; eles já cuidam do proxy e do HTTPS (nesse caso ignore
  `proxy/` e o `install.sh`).
- **Não testado em uma VPS real**: os scripts foram validados (sintaxe, simulação, geração do `.env`,
  `docker compose config`), mas ainda não rodaram contra um Docker de verdade. Rode primeiro com
  `--dry-run`. O healthcheck da própria API não foi incluído porque a documentação não confirma um
  endpoint de saúde nem o que existe dentro da imagem; use `status.sh`.
- Backup oficial da Evolution: a documentação não traz um guia. O `backup.sh` copia o que o compose
  oficial persiste (banco, sessões e Redis opcional).
