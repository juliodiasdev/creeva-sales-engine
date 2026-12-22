#!/usr/bin/env bash
# Instala a Evolution API em uma VPS COMPARTILHADA, de forma isolada e reversível.
# Não mexe em nenhum outro container, projeto, firewall ou proxy: só cria /opt/stacks/evolution
# (e registra uma linha em /opt/stacks/STACKS.md).
#
# Uso:
#   bash install.sh --domain evolution.seudominio.com.br [--port 18080] [--tag v2.3.8] [--dry-run] [--no-start] [--second]
#   --dry-run   só mostra o que faria (não cria nada)
#   --second    instala mesmo que já exista outra Evolution rodando nesta VPS
#   --no-start  cria os arquivos (.env com senhas) mas NÃO inicia: revise e depois rode  docker compose up -d
#
# Depois de instalar, o script imprime o que falta (proxy/HTTPS) e os 4 valores para o Supabase.
set -euo pipefail

STACKS_DIR="${STACKS_DIR:-/opt/stacks}"
STACK="evolution"
DOMAIN=""
PORT="18080"
TAG="v2.3.8"
DRY=0
START=1
SECOND=0

die() { echo "ERRO: $*" >&2; exit 1; }
say() { printf '%s\n' "$*"; }
run() { if [ "$DRY" -eq 1 ]; then say "[simulação] $*"; else "$@"; fi; }

while [ $# -gt 0 ]; do
  case "$1" in
    --domain) DOMAIN="${2:-}"; shift 2 ;;
    --port) PORT="${2:-}"; shift 2 ;;
    --tag) TAG="${2:-}"; shift 2 ;;
    --dry-run) DRY=1; shift ;;
    --no-start) START=0; shift ;;
    --second) SECOND=1; shift ;;
    -h|--help) sed -n '2,15p' "$0"; exit 0 ;;
    *) die "opção desconhecida: $1 (use --help)" ;;
  esac
done

[ -n "$DOMAIN" ] || die "informe o domínio: --domain evolution.seudominio.com.br"
[[ "$DOMAIN" =~ ^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$ ]] || die "domínio inválido: $DOMAIN"
[[ "$PORT" =~ ^[0-9]{4,5}$ ]] || die "porta inválida: $PORT"
[[ "$TAG" =~ ^[A-Za-z0-9._-]+$ ]] || die "tag inválida: $TAG"

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEST="$STACKS_DIR/$STACK"

# ---------- verificações (nada é alterado até aqui) ----------
if [ -e "$DEST/.env" ]; then
  die "$DEST/.env já existe: a Evolution já foi instalada aqui. Para atualizar use update.sh (não sobrescrevo senhas). Se a instalação parou no meio:  cd $DEST && docker compose up -d"
fi

command -v docker >/dev/null 2>&1 || die "Docker não está instalado."
docker compose version >/dev/null 2>&1 || die "o plugin 'docker compose' não foi encontrado."
if [ "$DRY" -eq 0 ] && [ "$START" -eq 1 ]; then docker info >/dev/null 2>&1 || die "sem acesso ao Docker (rode como root, com sudo, ou entre no grupo docker)."; fi
command -v openssl >/dev/null 2>&1 || die "openssl não encontrado (usado para gerar as senhas)."

case "$TAG" in
  v2.[0-3].*|2.[0-3].*) ;;
  *) say "AVISO: '$TAG' pode exigir ativação de licença (HTTP 503 LICENSE_REQUIRED). O padrão deste pacote é v2.3.8." ;;
esac

# Outra Evolution (ou outro projeto) com os mesmos nomes seria recriada ou teria o banco reaproveitado: para antes.
if docker info >/dev/null 2>&1; then
  taken="$( { docker ps -a --format 'container {{.Names}}' | grep -xE 'container evolution-(api|postgres|redis)'
    docker ps -a --filter "label=com.docker.compose.project=$STACK" --format 'projeto compose evolution: {{.Names}}'
    docker volume ls --format 'volume {{.Name}}' | grep -xE 'volume evolution_(instances|postgres_data|redis_data)'
    docker network ls --format 'rede {{.Name}}' | grep -xE 'rede evolution_internal'; } 2>/dev/null || true)"
  [ -z "$taken" ] || die "já existem nesta VPS recursos com os nomes que este pacote usa; não vou tocar neles:
$taken"

  # Uma Evolution atende várias instâncias (números): normalmente basta criar outra na que já existe.
  other="$(docker ps -a --format '{{.Names}} ({{.Image}})' 2>/dev/null | grep -iE '\(.*evolution-api(:|@|\))' || true)"
  [ -z "$other" ] || [ "$SECOND" -eq 1 ] || die "já existe uma Evolution API nesta VPS: $other
Crie uma nova instância nela em vez de instalar outra. Se quer mesmo uma segunda, use --second."
fi

port_in_use() {
  # 1) ss, quando existe; 2) tentativa de conexão local (funciona sem ss).
  if command -v ss >/dev/null 2>&1 && ss -ltnH "sport = :$1" 2>/dev/null | grep -q .; then return 0; fi

  (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null
}
port_in_use "$PORT" && die "a porta $PORT já está em uso nesta VPS. Escolha outra com --port (veja $STACKS_DIR/STACKS.md)."

say "Instalando '$STACK' em $DEST  (domínio: $DOMAIN, porta local: 127.0.0.1:$PORT, imagem: evoapicloud/evolution-api:$TAG)"

# ---------- pasta do projeto ----------
run mkdir -p "$DEST/backups" "$DEST/proxy"
run chmod 700 "$DEST/backups"
run cp "$SRC/docker-compose.yml" "$DEST/docker-compose.yml"
run cp "$SRC/.env.example" "$DEST/.env.example"
for f in backup.sh update.sh status.sh; do run cp "$SRC/$f" "$DEST/$f"; run chmod 750 "$DEST/$f"; done
for f in "$SRC"/proxy/*; do run cp "$f" "$DEST/proxy/$(basename "$f")"; done

# ---------- .env com senhas geradas (permissão 600, nunca no Git) ----------
API_KEY="$(openssl rand -hex 32)"
PG_PASS="$(openssl rand -hex 24)"

if [ "$DRY" -eq 0 ]; then
  ( umask 077
  sed \
    -e "s|^EVOLUTION_TAG=.*|EVOLUTION_TAG=$TAG|" \
    -e "s|^EVOLUTION_PORT=.*|EVOLUTION_PORT=$PORT|" \
    -e "s|^SERVER_URL=.*|SERVER_URL=https://$DOMAIN|" \
    -e "s|^AUTHENTICATION_API_KEY=.*|AUTHENTICATION_API_KEY=$API_KEY|" \
    -e "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=$PG_PASS|" \
    -e "s|^DATABASE_CONNECTION_URI=.*|DATABASE_CONNECTION_URI=postgresql://evolution:$PG_PASS@postgres:5432/evolution_db?schema=evolution_api|" \
    "$SRC/.env.example" > "$DEST/.env" )
  chmod 600 "$DEST/.env"
else
  say "[simulação] criaria $DEST/.env (600) com senhas novas"
fi

# ---------- modelos de proxy já com o domínio e a porta ----------
for f in nginx.conf.tpl Caddyfile.tpl; do
  if [ "$DRY" -eq 0 ]; then
    sed -e "s|__DOMINIO__|$DOMAIN|g" -e "s|__PORTA__|$PORT|g" "$SRC/proxy/$f" > "$DEST/proxy/${f%.tpl}"
  fi
done

# ---------- registro das portas e domínios da VPS ----------
REGISTRY="$STACKS_DIR/STACKS.md"
if [ "$DRY" -eq 0 ]; then
  if [ ! -f "$REGISTRY" ]; then
    printf '%s\n' "# Projetos desta VPS" "" "Uma linha por projeto. Pasta = $STACKS_DIR/<projeto>. Portas locais (127.0.0.1) nunca se repetem." "" "| Projeto | Pasta | Porta local | Domínio | Instalado em |" "|---|---|---|---|---|" > "$REGISTRY"
  fi
  grep -q "^| $STACK |" "$REGISTRY" || printf '| %s | %s | %s | %s | %s |\n' "$STACK" "$DEST" "$PORT" "$DOMAIN" "$(date +%F)" >> "$REGISTRY"
fi

# ---------- sobe ----------
if [ "$DRY" -eq 1 ]; then
  say "[simulação] cd $DEST && docker compose up -d"
  say "Simulação concluída: nada foi criado nem iniciado."
  exit 0
fi

cd "$DEST"
docker compose config >/dev/null || die "o docker-compose.yml/.env não passou na validação."

if [ "$START" -eq 0 ]; then
  say "Arquivos criados em $DEST (nada foi iniciado). Revise o .env e rode:  cd $DEST && docker compose up -d"
  exit 0
fi

docker compose pull
docker compose up -d

say "Aguardando a API responder em http://127.0.0.1:$PORT ..."
ok=0
for _ in $(seq 1 60); do
  if curl -fsS -o /dev/null "http://127.0.0.1:$PORT/" 2>/dev/null; then ok=1; break; fi
  sleep 3
done

if [ "$ok" -eq 1 ]; then say "API no ar."; else say "A API ainda não respondeu: veja  docker compose -f $DEST/docker-compose.yml logs --tail 80 api"; fi

cat <<FIM

================ PRÓXIMOS PASSOS ================
1) HTTPS no domínio $DOMAIN (aponte o DNS para esta VPS e use o seu proxy atual):
   - Nginx:  $DEST/proxy/nginx.conf   (instruções no próprio arquivo)
   - Caddy:  $DEST/proxy/Caddyfile
   - Traefik: veja $DEST/proxy/docker-compose.traefik.yml
   Nada disso foi aplicado: eu não altero o proxy dos seus outros projetos.

2) No Supabase (Edge Functions → Secrets) cadastre:
   EVOLUTION_API_URL      = https://$DOMAIN
   EVOLUTION_API_KEY      = (a chave está em $DEST/.env, linha AUTHENTICATION_API_KEY; guarde só lá e no Supabase)
   EVOLUTION_INSTANCE     = creava
   EVOLUTION_WEBHOOK_SECRET = uma senha longa que você inventa

3) Firewall: deixe aberto só 22, 80 e 443. A porta $PORT escuta apenas em 127.0.0.1.

4) Conferir quando quiser:  bash $DEST/status.sh
   Backup:                  bash $DEST/backup.sh      Atualizar: bash $DEST/update.sh --tag <versão>
=================================================
FIM
