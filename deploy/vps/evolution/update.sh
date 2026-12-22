#!/usr/bin/env bash
# Atualiza a versão da Evolution API: backup antes, troca a tag, sobe e mostra o resultado.
# Uso: bash update.sh --tag v2.3.8
# ATENÇÃO: a versão 2.4.0 ou mais nova exige ativação de licença (sem ela a API responde 503
# LICENSE_REQUIRED). Mantenha a 2.3.x a menos que você queira ativar a licença.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"
TAG=""

while [ $# -gt 0 ]; do
  case "$1" in
    --tag) TAG="${2:-}"; shift 2 ;;
    *) echo "uso: bash update.sh --tag <versão>" >&2; exit 1 ;;
  esac
done

[[ "$TAG" =~ ^[A-Za-z0-9._-]+$ ]] || { echo "informe uma tag válida: --tag v2.3.8" >&2; exit 1; }

case "$TAG" in
  v2.[0-3].*|2.[0-3].*) ;;
  *) echo "AVISO: '$TAG' pode exigir ativação de licença (HTTP 503 LICENSE_REQUIRED). Continue só se for isso que você quer." ; read -r -p "Continuar? (s/N) " ans; [ "${ans:-N}" = "s" ] || exit 1 ;;
esac

PREV="$(grep '^EVOLUTION_TAG=' .env | cut -d= -f2)"

bash ./backup.sh
sed -i "s|^EVOLUTION_TAG=.*|EVOLUTION_TAG=$TAG|" .env
docker compose pull api
docker compose up -d
sleep 10
docker compose ps
docker compose logs --tail 30 api

echo "Atualizado de $PREV para $TAG. Se algo falhou: volte a tag no .env (EVOLUTION_TAG=$PREV) e rode 'docker compose up -d'."
echo "Se o banco já tiver migrado, restaure o backup mais recente de backups/ antes de voltar a versão."
