#!/usr/bin/env bash
# Backup da Evolution API: banco (pg_dump) + sessões do WhatsApp (volume de instâncias).
# Sem o volume de instâncias você teria de ler o QR Code de novo. Guarda os últimos 7 backups.
# Para agendar (cron do root):  0 3 * * *  /opt/stacks/evolution/backup.sh >> /opt/stacks/evolution/backups/backup.log 2>&1
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"
STAMP="$(date +%Y%m%d-%H%M%S)"
OUT="backups"
KEEP="${KEEP:-7}"

# As sessões do WhatsApp dão acesso ao número: só o dono lê esta pasta.
umask 077
mkdir -p "$OUT"
chmod 700 "$OUT"

# Escreve em .tmp e só renomeia no fim: um backup que falhou no meio nunca parece um backup bom.
trap 'rm -f "$OUT"/*-"$STAMP".*.tmp' EXIT

# shellcheck disable=SC1091
set -a; . ./.env; set +a

docker compose exec -T postgres pg_dump -U "$POSTGRES_USERNAME" -d "$POSTGRES_DATABASE" | gzip > "$OUT/db-$STAMP.sql.gz.tmp"
docker run --rm -v evolution_instances:/data:ro alpine:3.20 tar czf - -C /data . > "$OUT/instances-$STAMP.tar.gz.tmp"
mv "$OUT/db-$STAMP.sql.gz.tmp" "$OUT/db-$STAMP.sql.gz"
mv "$OUT/instances-$STAMP.tar.gz.tmp" "$OUT/instances-$STAMP.tar.gz"

ls -1t "$OUT"/db-*.sql.gz 2>/dev/null | tail -n +$((KEEP + 1)) | xargs -r rm -f
ls -1t "$OUT"/instances-*.tar.gz 2>/dev/null | tail -n +$((KEEP + 1)) | xargs -r rm -f

echo "Backup ok: $OUT/db-$STAMP.sql.gz e $OUT/instances-$STAMP.tar.gz (guardando os últimos $KEEP)"
echo "Copie a pasta backups/ também para FORA desta VPS."
