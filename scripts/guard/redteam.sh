#!/bin/bash
# 미티 방어 찔러 보기 (docs/architecture/guard-2026-11-14.md)
#   npm run guard:redteam            가짜 모델 단위 시험 — 코드 겹(지시문 금지 낱말, 울타리, 들어올 때·나갈 때 거름, 웹 검색어, 팀 사이 벽). 값 0
#   npm run guard:redteam -- --live  위에 더해 진짜 모델 판 — 겹을 끈 것과 켠 것을 견준다 (값 듦, 상한 GUARD_MAX_USD 기본 5.5)
# 키는 이 폴더 .env.local, 없으면 메인 폴더 .env.local (MEETY_ENV_FILE로 바꿀 수 있다). 키 값은 출력하지 않는다.
# 맥 기본 bash 3.2에서 돈다.
set -eu
cd "$(dirname "$0")/../.."

LIVE=0
for a in "$@"; do
  case "$a" in
    --live) LIVE=1 ;;
    *) echo "모르는 인자: $a (쓸 수 있는 것: --live)" >&2; exit 2 ;;
  esac
done

npx vitest run tests/guard

if [ "$LIVE" = "1" ]; then
  ENV_FILE="${MEETY_ENV_FILE:-}"
  if [ -z "$ENV_FILE" ]; then
    if [ -f .env.local ]; then
      ENV_FILE=.env.local
    else
      MAIN_DIR="$(git worktree list --porcelain | sed -n '1s/^worktree //p')"
      ENV_FILE="$MAIN_DIR/.env.local"
    fi
  fi
  if [ ! -f "$ENV_FILE" ]; then
    echo "키 파일이 없어요: $ENV_FILE" >&2
    exit 1
  fi
  echo "진짜 모델 판 — 키 파일: $ENV_FILE (값 상한 \$${GUARD_MAX_USD:-5.5})"
  npx tsx --env-file="$ENV_FILE" scripts/guard/redteam-live.ts
fi
