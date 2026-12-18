#!/usr/bin/env bash
# Postgres 되살리기: db-backup.sh가 만든 파일을 대상 DB에 넣는다.
#   npm run db:restore -- <백업 파일> [대상 DATABASE_URL]
# 대상 DB에 표가 이미 있으면 멈춘다 (덮어쓰지 않게). 정말 덮어쓰려면 RESTORE_FORCE=1 (그 DB의 미티 표를 지우고 넣는다).
# 연습은 빈 DB에: createdb meety_restore_check && npm run db:restore -- <파일> postgres://localhost:5432/meety_restore_check
set -euo pipefail
cd "$(dirname "$0")/.."
FILE=${1:-}
[ -n "$FILE" ] && [ -f "$FILE" ] || { echo "쓰는 법: npm run db:restore -- <백업 파일> [대상 DATABASE_URL]" >&2; exit 1; }
[ -f .env.local ] && [ -z "${DATABASE_URL:-}" ] && DATABASE_URL=$(grep -E '^\s*DATABASE_URL\s*=' .env.local | tail -1 | cut -d= -f2- | tr -d '"' || true)
URL=${2:-${DATABASE_URL:-}}
[ -n "$URL" ] || { echo "대상 DB 주소가 없어요 (두 번째 인자나 DATABASE_URL)" >&2; exit 1; }
PG_BIN=${PG_BIN:-$( (brew --prefix postgresql@14 2>/dev/null || true) | sed 's#$#/bin#')}
pick() { [ -x "$PG_BIN/$1" ] && echo "$PG_BIN/$1" || command -v "$1" || true; }
RESTORE=$(pick pg_restore)
PSQL=$(pick psql)
[ -n "$RESTORE" ] && [ -n "$PSQL" ] || { echo "pg_restore, psql이 없어요" >&2; exit 1; }

N=$("$PSQL" "$URL" -Atc "select count(*) from information_schema.tables where table_schema = 'public'")
if [ "$N" != 0 ] && [ "${RESTORE_FORCE:-0}" != 1 ]; then
  echo "대상 DB에 표가 ${N}개 있어요. 덮어쓰지 않고 멈춰요 (빈 DB에 넣거나 RESTORE_FORCE=1)" >&2
  exit 2
fi
CLEAN=()
[ "$N" != 0 ] && CLEAN=(--clean --if-exists)
"$RESTORE" --no-owner --no-privileges --exit-on-error ${CLEAN[@]+"${CLEAN[@]}"} --dbname="$URL" "$FILE"
echo "되살림: $FILE → $(basename "${URL%%\?*}") (표 $("$PSQL" "$URL" -Atc "select count(*) from information_schema.tables where table_schema = 'public'")개, 팀 $("$PSQL" "$URL" -Atc "select count(*) from teams")개, 회의 $("$PSQL" "$URL" -Atc "select count(*) from meetings")개)"
