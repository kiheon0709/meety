#!/usr/bin/env bash
# 로컬 배포 리허설용 .env.rehearsal 만들기 (git 제외). 비밀값은 새로 무작위로, 모델 키는 .env.local에서 옮긴다.
# 값은 화면에 찍지 않는다. 이미 있으면 그대로 둔다 (지우고 다시 만들려면 파일을 옮긴 뒤 다시 실행).
set -euo pipefail
cd "$(dirname "$0")/.."
OUT=.env.rehearsal
if [ -f "$OUT" ]; then echo "$OUT 이미 있음 (그대로 씀)"; exit 0; fi
umask 077
rnd() { openssl rand -base64 32 | tr -d '\n'; }
{
  echo "# 로컬 리허설 전용. 커밋하지 말 것"
  echo "BETTER_AUTH_SECRET=$(rnd)"
  echo "MEETY_TOKEN_KEY=$(rnd)"
  echo "RT_TICKET_SECRET=$(rnd)"
  echo "RT_INTERNAL_TOKEN=$(rnd)"
  echo "VOICE_INTERNAL_TOKEN=$(rnd)"
  for k in ANTHROPIC_API_KEY OPENROUTER_API_KEY SONIOX_API_KEY; do
    if [ -f .env.local ] && grep -q "^$k=" .env.local; then grep "^$k=" .env.local | tail -1; fi
  done
} > "$OUT"
echo "$OUT 만듦 ($(grep -c '=' "$OUT")개 값, 권한 600)"
