#!/usr/bin/env bash
# Postgres 백업: DATABASE_URL의 DB를 날짜별 파일 하나로 (pg_dump 사용자 꼴, 압축). 오래된 것은 KEEP개만 남긴다.
#   npm run db:backup                       → data/backups/pg/meety-<DB>-YYYYMMDD-HHMMSS.dump
#   BACKUP_DIR=/mnt/backup KEEP=30 npm run db:backup
# 되살리기: npm run db:restore -- <파일> [대상 DATABASE_URL]   (scripts/db-restore.sh)
# 매일 돌리려면 운영 서버의 cron(예: 0 4 * * *)이나 호스팅 예약 작업에 이 명령을 건다. 관리형 Postgres면 그쪽 자동 백업도 같이 켠다.
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f .env.local ] && [ -z "${DATABASE_URL:-}" ] && DATABASE_URL=$(grep -E '^\s*DATABASE_URL\s*=' .env.local | tail -1 | cut -d= -f2- | tr -d '"' || true)
URL=${DATABASE_URL:-postgres://localhost:5432/meety_backend}
DIR=${BACKUP_DIR:-data/backups/pg}
KEEP=${KEEP:-14}
PG_BIN=${PG_BIN:-$( (brew --prefix postgresql@14 2>/dev/null || true) | sed 's#$#/bin#')}
DUMP=$([ -x "$PG_BIN/pg_dump" ] && echo "$PG_BIN/pg_dump" || command -v pg_dump || true)
[ -n "$DUMP" ] || { echo "pg_dump가 없어요 (Postgres 도구를 설치하거나 PG_BIN을 정하세요)" >&2; exit 1; }

DB=$(basename "${URL%%\?*}")
mkdir -p "$DIR"
chmod 700 "$DIR" 2>/dev/null || true
OUT="$DIR/meety-$DB-$(date +%Y%m%d-%H%M%S).dump"
umask 077
# 사용자 꼴(-Fc): 압축되고, 되살릴 때 표를 골라 넣을 수 있다. 소유자와 권한은 빼서 다른 서버에도 넣을 수 있게
"$DUMP" --format=custom --no-owner --no-privileges --dbname="$URL" --file="$OUT.part"
mv "$OUT.part" "$OUT"
echo "백업: $OUT ($(du -h "$OUT" | cut -f1))"

# 보관 개수: 같은 DB 백업 가운데 새것 KEEP개만
ls -1t "$DIR"/meety-"$DB"-*.dump 2>/dev/null | tail -n +$((KEEP + 1)) | while read -r old; do
  rm -f -- "$old"
  echo "오래된 백업 지움: $old"
done
