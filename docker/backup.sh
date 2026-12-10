#!/bin/sh
# Runs pg_dump every night at BACKUP_AT (India time, default 02:00) and uploads it to
# s3://$S3_BUCKET/backups/wfk-<UTC timestamp>.dump. The bucket's lifecycle rule deletes backups/ after 30 days.
# After a successful upload it pings BACKUP_HEARTBEAT_URL, if set; a missed ping is the alert.
# Secrets come from *_FILE paths (Docker secrets). BACKUP_NOW=1 runs once and exits (for the restore drill).
set -eu

secret() { eval "v=\${$1:-}"; eval "f=\${$1_FILE:-}"; if [ -z "$v" ] && [ -n "$f" ]; then v=$(cat "$f"); fi; printf %s "$v"; }

run_backup() {
  stamp=$(date -u +%Y%m%dT%H%M%SZ)
  key="backups/wfk-$stamp.dump"
  AWS_ACCESS_KEY_ID=$(secret S3_ACCESS_KEY)
  AWS_SECRET_ACCESS_KEY=$(secret S3_SECRET_KEY)
  AWS_DEFAULT_REGION="${S3_REGION:-us-east-1}"
  export AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_DEFAULT_REGION
  sse=""
  if [ "${BACKUP_SSE:-AES256}" != "none" ]; then sse="--sse ${BACKUP_SSE:-AES256}"; fi
  # shellcheck disable=SC2086
  pg_dump -Fc --no-owner --dbname="$(secret DATABASE_URL)" \
    | aws s3 cp - "s3://$S3_BUCKET/$key" --endpoint-url "$S3_ENDPOINT" --only-show-errors $sse
  echo "[backup]: uploaded $key"
  if [ -n "${BACKUP_HEARTBEAT_URL:-}" ]; then curl -fsS -m 10 --retry 3 "$BACKUP_HEARTBEAT_URL" > /dev/null; fi
}

if [ "${BACKUP_NOW:-0}" = "1" ]; then run_backup; exit 0; fi

at="${BACKUP_AT:-02:00}"
while true; do
  now=$(TZ=Asia/Kolkata date +%s)
  today=$(TZ=Asia/Kolkata date +%Y-%m-%d)
  next=$(TZ=Asia/Kolkata date -d "$today $at" +%s)
  if [ "$next" -le "$now" ]; then next=$((next + 86400)); fi
  sleep $((next - now))
  run_backup || echo "[backup]: FAILED (no heartbeat sent)"
done
