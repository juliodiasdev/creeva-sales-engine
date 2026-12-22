#!/usr/bin/env bash
# Mostra se a Evolution API está saudável. Só leitura.
set -u

cd "$(dirname "${BASH_SOURCE[0]}")"
# shellcheck disable=SC1091
set -a; . ./.env; set +a

echo "== Containers"; docker compose ps
echo; echo "== API local (127.0.0.1:${EVOLUTION_PORT:-18080})"
curl -fsS -m 5 -o /dev/null -w "HTTP %{http_code}\n" "http://127.0.0.1:${EVOLUTION_PORT:-18080}/" || echo "sem resposta"
echo; echo "== Uso de disco e memória"
docker system df 2>/dev/null | head -5
docker stats --no-stream --format '{{.Name}}: memória {{.MemUsage}}, CPU {{.CPUPerc}}' evolution-api evolution-postgres evolution-redis 2>/dev/null
echo; echo "== Últimos avisos da API"
docker compose logs --tail 15 api 2>/dev/null
