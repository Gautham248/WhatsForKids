#!/bin/sh
# Restore drill (plan 10.5; docs/runbooks/restore-drill.md). Restores the newest nightly dump into a throwaway Postgres
# container and checks it, without touching the live database. Needs only Docker on the server.
#
#   scripts/restore-drill.sh                 newest dump from s3://$S3_BUCKET/backups/ (uses the backup image)
#   scripts/restore-drill.sh --dump FILE     a dump file already on disk (pg_dump -Fc), e.g. for a test
#
# Settings (from the environment, or the same env file Compose uses):
#   IMAGE_REGISTRY, IMAGE_TAG   which wfk-backup and wfk-worker images to use (as in docker/compose.yml)
#   S3_ENDPOINT, S3_BUCKET, S3_REGION, WFK_SECRETS_DIR (default /etc/wfk/secrets)   for the download
#   DRILL_PG_IMAGE              scratch Postgres image (default postgres:16-alpine)
#   MIGRATIONS_DIR              where to list the expected migrations; default: the repo's migrations/ if present,
#                               otherwise read from the worker image
#
# Prints one Markdown row for docs/runbooks/restore-log.md and exits non-zero if any check fails. Removes its
# container, network and downloaded file on exit, whatever happens.
set -eu

DUMP=""
if [ "${1:-}" = "--dump" ]; then DUMP="${2:?--dump needs a file}"; fi

REGISTRY="${IMAGE_REGISTRY:-local}"
PG_IMAGE="${DRILL_PG_IMAGE:-postgres:16-alpine}"
SECRETS="${WFK_SECRETS_DIR:-/etc/wfk/secrets}"
RUN_ID="wfk-drill-$(date -u +%Y%m%d%H%M%S)-$$"
WORK="$(mktemp -d)"
FAILED=""

cleanup() {
  docker rm -f "$RUN_ID-db" > /dev/null 2>&1 || true
  docker network rm "$RUN_ID" > /dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT INT TERM

fail() { echo "[restore-drill]: FAIL $1"; FAILED="$FAILED $1"; }
sql() { docker exec "$RUN_ID-db" psql -U postgres -d drill -tAc "$1"; }

started=$(date +%s)

# 1. The dump: given, or the newest object under backups/.
if [ -z "$DUMP" ]; then
  : "${S3_BUCKET:?set S3_BUCKET}" "${S3_ENDPOINT:?set S3_ENDPOINT}" "${IMAGE_TAG:?set IMAGE_TAG}"
  aws_in_backup_image() {
    docker run --rm --entrypoint sh \
      -v "$SECRETS/s3_access_key:/run/secrets/s3_access_key:ro" -v "$SECRETS/s3_secret_key:/run/secrets/s3_secret_key:ro" \
      -v "$WORK:/work" -e S3_ENDPOINT -e S3_BUCKET -e AWS_DEFAULT_REGION="${S3_REGION:-us-east-1}" \
      "$REGISTRY/wfk-backup:$IMAGE_TAG" -c \
      'export AWS_ACCESS_KEY_ID="$(cat /run/secrets/s3_access_key)" AWS_SECRET_ACCESS_KEY="$(cat /run/secrets/s3_secret_key)"; '"$1"
  }
  # Keys are wfk-<UTC timestamp>.dump, so the last one in name order is the newest.
  # shellcheck disable=SC2016 # expanded inside the container, where the bucket settings are
  KEY=$(aws_in_backup_image 'aws s3 ls "s3://$S3_BUCKET/backups/" --endpoint-url "$S3_ENDPOINT" | awk "{print \$4}" | grep "^wfk-.*\.dump$" | sort | tail -1')
  [ -n "$KEY" ] || { echo "[restore-drill]: FAIL no dump found under backups/"; exit 1; }
  aws_in_backup_image "aws s3 cp \"s3://\$S3_BUCKET/backups/$KEY\" /work/latest.dump --endpoint-url \"\$S3_ENDPOINT\" --only-show-errors"
  DUMP="$WORK/latest.dump"
  # The dump's age, from its UTC timestamp name.
  stamp=$(echo "$KEY" | sed -E 's/^wfk-([0-9]{8})T([0-9]{2})([0-9]{2})([0-9]{2})Z\.dump$/\1 \2:\3:\4/')
  dumped=$(date -u -d "$stamp" +%s 2>/dev/null || date -u -j -f "%Y%m%d %H:%M:%S" "$stamp" +%s)
  AGE_H=$(( ($(date +%s) - dumped) / 3600 ))
  SOURCE="$KEY"
else
  [ -f "$DUMP" ] || { echo "[restore-drill]: FAIL no such file $DUMP"; exit 1; }
  AGE_H=$(( ($(date +%s) - $(date -r "$DUMP" +%s)) / 3600 ))
  SOURCE="$(basename "$DUMP") (local file)"
fi

# 2. A scratch Postgres on its own network, no published port.
docker network create "$RUN_ID" > /dev/null
docker run -d --name "$RUN_ID-db" --network "$RUN_ID" -e POSTGRES_PASSWORD=drill-only -e POSTGRES_DB=drill "$PG_IMAGE" > /dev/null
i=0
until docker exec "$RUN_ID-db" pg_isready -U postgres -d drill -q 2> /dev/null; do
  i=$((i + 1)); [ "$i" -lt 60 ] || { echo "[restore-drill]: FAIL scratch Postgres did not start"; exit 1; }; sleep 1
done
sleep 2

# 3. Restore. The dump is made with --no-owner, so everything lands owned by the scratch superuser.
restore_started=$(date +%s)
docker cp "$DUMP" "$RUN_ID-db:/tmp/drill.dump"
if ! docker exec "$RUN_ID-db" pg_restore -U postgres -d drill --no-owner --exit-on-error /tmp/drill.dump; then
  fail "pg_restore"
fi
RESTORE_S=$(( $(date +%s) - restore_started ))

# 4. Checks (read-only).
if [ -z "$FAILED" ]; then
  sql_names() { find "$1" -maxdepth 1 -name '*.sql' -exec basename {} .sql \; | sort; }
  if [ -n "${MIGRATIONS_DIR:-}" ]; then expected=$(sql_names "$MIGRATIONS_DIR")
  elif [ -d "$(dirname "$0")/../migrations" ]; then expected=$(sql_names "$(dirname "$0")/../migrations")
  else expected=$(docker run --rm --entrypoint sh "$REGISTRY/wfk-worker:${IMAGE_TAG:?set IMAGE_TAG}" -c 'ls /repo/migrations' | sed -n 's/\.sql$//p' | sort)
  fi
  applied=$(sql "SELECT name FROM pgmigrations ORDER BY name")
  [ "$applied" = "$expected" ] || fail "migrations (restored: $(echo "$applied" | wc -l | tr -d ' '), expected: $(echo "$expected" | wc -l | tr -d ' '))"

  for table in product brand evidence purchase_route reason_line ops_setting catalogue_state deployment_env; do
    n=$(sql "SELECT count(*) FROM $table" 2> /dev/null || echo error)
    [ "$n" != "error" ] && [ "$n" -gt 0 ] || fail "rows in $table ($n)"
  done
  VERSION=$(sql "SELECT version FROM catalogue_state" 2> /dev/null || echo "?")
  [ "$VERSION" != "?" ] || fail "catalogue_state version"
  ENV=$(sql "SELECT env FROM deployment_env" 2> /dev/null || echo "?")
  PRODUCTS=$(sql "SELECT count(*) FROM product" 2> /dev/null || echo "?")
fi

TOTAL_S=$(( $(date +%s) - started ))
RESULT=$([ -z "$FAILED" ] && echo pass || echo "FAIL:$FAILED")
echo "[restore-drill]: $RESULT"
echo ""
echo "Row for docs/runbooks/restore-log.md (fill in your name):"
echo "| $(date -u +%Y-%m-%d) | <name> | $SOURCE | ${AGE_H} h | ${RESTORE_S} s (total ${TOTAL_S} s) | env ${ENV:-?}, ${PRODUCTS:-?} products, version ${VERSION:-?} | $RESULT |"
[ -z "$FAILED" ]
