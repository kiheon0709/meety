#!/usr/bin/env bash
# 새 미티 전체를 이 맥에서 한 번에 켜기: npm run demo   (기헌 아침 체험용. docs/plan/morning-quickstart.md)
#   ① 확인: 모델 키, 포트, Postgres
#   ② DB(meety_demo) 만들기와 표 만들기
#   ③ 비밀값(data/.secrets/demo.env)과 https 인증서(data/demo-tls, 자체 서명, 이 맥 IP)
#   ④ 데모 팀(원본 SQLite에서 옮김, 원본은 읽기만)과 기헌 계정. 비밀번호는 처음 한 번 화면에만
#   ⑤ 화면 짓기(Next 운영 모드, 실제 API)
#   ⑥ 음성 서버(venv가 있으면 맥에서, 없으면 컨테이너) → 실시간 작업자 → Next → https 앞단
#   ⑦ 폰과 노트북 주소 출력.  Ctrl+C 하면 다 끈다
# 깃발: MEETY_STORE=postgres, LIVE_AUTH=v1, 새 연결 경로(작업자 하나)
# 환경변수: DEMO_PORT(https, 기본 3443) DEMO_DB(기본 meety_demo) DEMO_EMAIL DEMO_RESET_PASSWORD=1 DEMO_SKIP_BUILD=1
#           DEMO_SOURCE_DB(옮길 원본) VOICE_PYTHON(음성 서버 파이썬) DEMO_VOICE=venv|docker
#           DEMO_PLAIN=1(노트북만, http://localhost, https 앞단 없이) DEMO_HOST(폰이 들어올 맥 주소)
#           DEMO_BETA=1(베타: npm run beta. 끝나면 지우기, Soniox 목소리 Jiwoo, 새 팀 브레인스토밍, 데모 팀 없이, DB meety_beta)
#           DEMO_PUBLIC_URL(터널 https 주소. 화면과 폰이 이 주소로 들어온다. 터널은 https://localhost:<DEMO_PORT>로 잇는다)
#           DEMO_FAKE_MODELS=1(모델 대신 가짜 모델 서버 scripts/fake-llm.ts. 모델 돈 안 씀. 미티는 거의 말이 없고 정리는 결정 0개. 흐름 확인용.
#             사용량 화면의 모델 값은 가짜 토큰 수로 센 숫자다)
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT=$(pwd)
BETA=${DEMO_BETA:-0}
HTTPS_PORT=${DEMO_PORT:-3443}
WEB_PORT=${DEMO_WEB_PORT:-3207}
RT_PORT=${DEMO_RT_PORT:-8904}
VOICE_PORT=${DEMO_VOICE_PORT:-8804}
DB_NAME=${DEMO_DB:-$([ "$BETA" = 1 ] && echo meety_beta || echo meety_demo)}
DAY=$(date +%Y%m%d)
LOG_DIR="$ROOT/data/demo-logs"
mkdir -p "$LOG_DIR" "$ROOT/data/.secrets"
chmod 700 "$ROOT/data/.secrets"

say() { printf '\033[1m%s\033[0m\n' "$*"; }
die() { printf '\033[31m%s\033[0m\n' "$*" >&2; exit 1; }
# Next 16은 AI 에이전트가 켠 것으로 보이면 판 올리기 안내를 띄우고 멈춘다 (사람이 켜면 안 생김). 그 표시 변수를 넘기지 않는다
NOAGENT=(env -u AI_AGENT -u CLAUDECODE -u CLAUDE_CODE -u CLAUDE_CODE_ENTRYPOINT -u CLAUDE_CODE_IS_COWORK -u CODEX_CI -u CODEX_SANDBOX -u CODEX_THREAD_ID -u CURSOR_AGENT -u CURSOR_TRACE_ID -u GEMINI_CLI -u OPENCODE_CLIENT)

# ── ① 확인 ─────────────────────────────────────────────
[ -f .env.local ] || die ".env.local이 없어요 (모델 키 ANTHROPIC_API_KEY, SONIOX_API_KEY). 원래 쓰던 곳에서 복사하세요"
grep -qE '^\s*ANTHROPIC_API_KEY\s*=\s*\S' .env.local || die ".env.local에 ANTHROPIC_API_KEY가 없어요"
grep -qE '^\s*SONIOX_API_KEY\s*=\s*\S' .env.local || echo "   ⚠️ SONIOX_API_KEY가 없어요. 받아쓰기가 맥 whisper로 돌아요 (컨테이너 음성 서버는 못 씀)"
set -a
# shellcheck disable=SC1091
. ./.env.local
set +a
FAKE_LLM_PORT=${FAKE_LLM_PORT:-8791}
if [ "${DEMO_FAKE_MODELS:-}" = 1 ]; then
  # 모든 회사의 키를 가짜 값으로, 주소를 가짜 서버로 (라우팅 표는 그대로). 키를 비우면 작업자가 .env.local에서 다시 읽으므로 비우지 않고 덮는다.
  # 받아쓰기와 목소리(Soniox, 음성 서버)는 그대로라 소리를 흘리면 그 값만 든다
  FAKE="http://127.0.0.1:$FAKE_LLM_PORT"
  export ANTHROPIC_API_KEY=fake-demo ANTHROPIC_BASE_URL="$FAKE"
  export OPENROUTER_API_KEY=fake-demo GROQ_API_KEY=fake-demo CEREBRAS_API_KEY=fake-demo GEMINI_API_KEY=fake-demo OPENAI_API_KEY=fake-demo OPENAI_BASE_URL="$FAKE/v1"
  for p in OPENROUTER GROQ CEREBRAS GEMINI OPENAI LOCAL; do export "MEETY_BASE_URL_$p=$FAKE/v1"; done
  say "   가짜 모델로 켜요 (DEMO_FAKE_MODELS=1, 포트 $FAKE_LLM_PORT). 모델 값은 들지 않아요"
fi
# 패키지: 잠금 파일이 node_modules보다 새로우면 설치 (다른 세션이 더한 패키지)
if [ ! -d node_modules ] || [ package-lock.json -nt node_modules/.package-lock.json ]; then
  say "   패키지 설치 중 (잠금 파일이 바뀜)…"
  npm ci --legacy-peer-deps --no-audit --no-fund >"$LOG_DIR/npm-$DAY.log" 2>&1 || die "패키지 설치 실패. 로그: $LOG_DIR/npm-$DAY.log"
fi

port_busy() { # 포트, 이름, 바꿀 변수
  local pid what
  pid=$(lsof -t -iTCP:"$1" -sTCP:LISTEN 2>/dev/null | head -1 || true)
  [ -z "$pid" ] && return 0
  what=$(ps -o command= -p "$pid" 2>/dev/null | cut -c1-80 || true)
  die "$2 포트 ${1}를 다른 프로그램이 쓰고 있어요 (pid $pid: $what)
   전에 켠 npm run demo가 남아 있으면 그 터미널에서 Ctrl+C, 아니면 ${3}=다른번호 npm run demo"
}
port_busy "$HTTPS_PORT" "https" DEMO_PORT
port_busy "$WEB_PORT" "화면(Next)" DEMO_WEB_PORT
port_busy "$RT_PORT" "실시간 작업자" DEMO_RT_PORT
port_busy "$VOICE_PORT" "음성 서버" DEMO_VOICE_PORT

PG_BIN=$(brew --prefix postgresql@14 2>/dev/null || brew --prefix postgresql 2>/dev/null || true)/bin
[ -x "$PG_BIN/pg_isready" ] || PG_BIN=$(dirname "$(command -v pg_isready || echo /usr/bin/pg_isready)")
"$PG_BIN/pg_isready" -q -h localhost || die "Postgres가 안 떠 있어요. 켜기: brew services start postgresql@14"
export DATABASE_URL="postgres://localhost:5432/$DB_NAME"

# ── ② DB와 표 ───────────────────────────────────────────
say "② DB $DB_NAME"
if ! "$PG_BIN/psql" -h localhost -d postgres -Atc "select 1 from pg_database where datname = '$DB_NAME'" | grep -q 1; then
  "$PG_BIN/createdb" -h localhost "$DB_NAME"
  echo "   새로 만들었어요"
fi
npx tsx scripts/db-migrate.ts 2>&1 | sed 's/^/   /' | grep -v "^   $" || die "표 만들기 실패"

# ── ③ 비밀값과 인증서 (시드가 BETTER_AUTH_SECRET을 써서 먼저) ──────────────
SECRETS="$ROOT/data/.secrets/demo.env"
if [ ! -f "$SECRETS" ]; then
  (umask 077; {
    echo "# npm run demo 전용 비밀값 (이 맥에만). 지우면 로그인이 풀리고 저장한 연동 토큰을 못 푼다"
    for k in BETTER_AUTH_SECRET MEETY_TOKEN_KEY RT_TICKET_SECRET RT_INTERNAL_TOKEN VOICE_INTERNAL_TOKEN; do echo "$k=$(openssl rand -base64 32 | tr -d '\n')"; done
  } > "$SECRETS")
fi
set -a
# shellcheck disable=SC1090
. "$SECRETS"
set +a

# 폰이 들어올 이 맥의 주소: 기본 경로가 나가는 인터페이스의 IP (와이파이면 보통 en0). DEMO_HOST로 정할 수 있다
DEF_IF=$(route -n get default 2>/dev/null | awk '/interface:/{print $2}' || true)
first_inet() { ifconfig "$1" 2>/dev/null | awk '/inet /{print $2}' | grep -vE '^(127\.|169\.254\.)' | head -1; }
# 맥 기본 bash(3.2)는 ${…:-$(… { …; } …)} 꼴을 못 읽는다. 풀어서 쓴다
LAN=${DEMO_HOST:-}
[ -n "$LAN" ] || LAN=$(ipconfig getifaddr en0 2>/dev/null || true)
[ -n "$LAN" ] || LAN=$(ipconfig getifaddr en1 2>/dev/null || true)
if [ -z "$LAN" ] && [ -n "$DEF_IF" ]; then LAN=$(first_inet "$DEF_IF" || true); fi
LAN=${LAN:-127.0.0.1}
# 192.0.0.x(IPv6 망의 변환 주소), 100.64~127.x(통신사, VPN)는 같은 와이파이의 폰이 못 들어오는 경우가 많다
case "$LAN" in 127.*|192.0.0.*|100.6[4-9].*|100.[7-9]?.*|100.1[01]?.*|100.12[0-7].*) LAN_WARN=1 ;; *) LAN_WARN=0 ;; esac
TLS="$ROOT/data/demo-tls"
mkdir -p "$TLS"
if [ ! -f "$TLS/cert.pem" ] || ! openssl x509 -in "$TLS/cert.pem" -noout -ext subjectAltName 2>/dev/null | grep -q "IP Address:$LAN\b" || ! openssl x509 -in "$TLS/cert.pem" -noout -checkend 86400 >/dev/null 2>&1; then
  (umask 077; openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj "/CN=meety-demo" \
    -addext "subjectAltName=IP:$LAN,IP:127.0.0.1,DNS:localhost" -keyout "$TLS/key.pem" -out "$TLS/cert.pem" >/dev/null 2>&1) || die "인증서를 못 만들었어요 (openssl)"
  echo "   https 인증서를 새로 만들었어요 ($LAN, 30일, 자체 서명)"
fi

PLAIN=${DEMO_PLAIN:-0}
if [ -n "${DEMO_PUBLIC_URL:-}" ]; then
  # 터널(Cloudflare, Tailscale Funnel)로 밖에서 들어온다. 터널은 이 맥의 https 앞단 하나(https://localhost:$HTTPS_PORT)만 잇는다
  ORIGIN="${DEMO_PUBLIC_URL%/}"
  case "$ORIGIN" in https://*) ;; *) die "DEMO_PUBLIC_URL은 https:// 주소여야 해요 (마이크가 https에서만 열려요)";; esac
  export BETTER_AUTH_URL="$ORIGIN" APP_URL="$ORIGIN" BETTER_AUTH_TRUSTED_ORIGINS="https://localhost:$HTTPS_PORT,https://127.0.0.1:$HTTPS_PORT"
  export RT_PUBLIC_URL="wss://${ORIGIN#https://}/rt" RT_ALLOWED_ORIGINS="$ORIGIN,$BETTER_AUTH_TRUSTED_ORIGINS"
elif [ "$PLAIN" = 1 ]; then
  # 노트북만 (http://localhost). localhost는 https 없이도 마이크가 열린다. 폰은 못 들어온다
  ORIGIN="http://localhost:$WEB_PORT"
  export BETTER_AUTH_URL="$ORIGIN" APP_URL="$ORIGIN" BETTER_AUTH_TRUSTED_ORIGINS="http://127.0.0.1:$WEB_PORT"
  export RT_PUBLIC_URL="ws://localhost:$RT_PORT/rt" RT_ALLOWED_ORIGINS="$ORIGIN,$BETTER_AUTH_TRUSTED_ORIGINS"
else
  ORIGIN="https://$LAN:$HTTPS_PORT"
  export BETTER_AUTH_URL="$ORIGIN" APP_URL="$ORIGIN" BETTER_AUTH_TRUSTED_ORIGINS="https://localhost:$HTTPS_PORT,https://127.0.0.1:$HTTPS_PORT"
  export RT_PUBLIC_URL="wss://$LAN:$HTTPS_PORT/rt" RT_ALLOWED_ORIGINS="$ORIGIN,$BETTER_AUTH_TRUSTED_ORIGINS"
fi
export NODE_ENV=production MEETY_STORE=postgres LIVE_AUTH=v1 RT_STORE=postgres RT_BRAIN=local RT_INTERNAL_URL="http://127.0.0.1:$RT_PORT"
export RT_PORT RT_HOST=127.0.0.1 RT_VOICE_URL="ws://127.0.0.1:$VOICE_PORT/ws" MEETY_VOICE_HTTP_URL="http://127.0.0.1:$VOICE_PORT"
# 서버 화면이 자기 API를 부를 때 맥 안 주소로 (안 주면 들어온 주소로 가서, 자체 서명 https는 인증서에서 막히고 터널이면 밖으로 돌아 나간다)
export MEETY_INTERNAL_URL="http://127.0.0.1:$WEB_PORT"
export MEETY_IP_HEADERS=${MEETY_IP_HEADERS:-$([ -n "${DEMO_PUBLIC_URL:-}" ] && echo cf-connecting-ip,x-forwarded-for || echo x-forwarded-for)} MEETY_VERSION="demo-$(git rev-parse --short HEAD 2>/dev/null || echo local)"

# 베타 판 스위치 (docs/plan/beta-ready-2026-11-13.md 5장). 값은 환경변수로 바꿀 수 있다
if [ "$BETA" = 1 ]; then
  export MEETY_EPHEMERAL=1 MEETY_DEFAULT_MODE=${MEETY_DEFAULT_MODE:-brainstorm} MEETY_IP_LIMIT_SCALE=${MEETY_IP_LIMIT_SCALE:-5}
  export MEETY_MAX_MONTHLY_COST_USD=${MEETY_MAX_MONTHLY_COST_USD:-10} MEETY_MAX_MEETING_COST_USD=${MEETY_MAX_MEETING_COST_USD:-2}
  export MEETY_TTS=soniox SONIOX_TTS_VOICE=${SONIOX_TTS_VOICE:-Jiwoo}
  # 팀마다 회의를 모두 합쳐 10분까지. 팀당 회의 수(MEETY_MAX_MEETINGS_PER_TEAM)는 따로 주지 않으면 제한 없음
  export MEETY_TEAM_MAX_MINUTES=${MEETY_TEAM_MAX_MINUTES:-10}
  # 지연 스위치 (docs/plan/latency-500-2026-11-13.md 9장): 받침말 미리, 부름 대답 앞 조용함 기다림 0 (작업자. 두뇌도 작업자 안 RT_BRAIN=local),
  # 긴 말 확정 앞당김 (음성 서버). 받침말 첫 소리 639 → 330ms, 긴 말 확정 −106~−132ms
  export MEETY_EARLY_ACK=${MEETY_EARLY_ACK:-1} RT_REPLY_QUIET_MS=${RT_REPLY_QUIET_MS:-0} VOICE_EARLY_IDENT_S=${VOICE_EARLY_IDENT_S:-0.05}
  say "   베타 판: 끝나면 지우기, 팀마다 회의 ${MEETY_TEAM_MAX_MINUTES}분까지, 목소리 Soniox $SONIOX_TTS_VOICE, 새 팀 $MEETY_DEFAULT_MODE, DB $DB_NAME"
  say "   지연 스위치: MEETY_EARLY_ACK=$MEETY_EARLY_ACK RT_REPLY_QUIET_MS=$RT_REPLY_QUIET_MS VOICE_EARLY_IDENT_S=$VOICE_EARLY_IDENT_S"
fi

# ── ④ 데모 팀과 기헌 계정 ─────────────────────────────────
say "④ 데모 팀과 계정"
MAIN_ROOT=$(cd "$(git rev-parse --git-common-dir)/.." && pwd)
export DEMO_SOURCE_DB=${DEMO_SOURCE_DB:-$MAIN_ROOT/data/ctxgit.db}
# 옛 화면 코드가 SQLite를 열 수 있어 복사본을 준다 (원본은 파일 복사만)
LEGACY_DB="$ROOT/data/demo-legacy.db"
[ -f "$LEGACY_DB" ] || { [ -f "$DEMO_SOURCE_DB" ] && cp "$DEMO_SOURCE_DB" "$LEGACY_DB" && { [ -f "$DEMO_SOURCE_DB-wal" ] && cp "$DEMO_SOURCE_DB-wal" "$LEGACY_DB-wal" || true; }; } || true
export GALPI_DB_PATH="$LEGACY_DB"
if [ "$BETA" = 1 ]; then echo "   베타 판은 데모 팀과 계정을 안 만들어요 (각 팀이 가입)"; else npx tsx scripts/demo-seed.ts || die "시드 실패"; fi

# ── ⑤ 화면 짓기 ──────────────────────────────────────────
STANDALONE="$ROOT/.next/standalone"
if [ "${DEMO_SKIP_BUILD:-0}" = 1 ] && [ -f "$STANDALONE/server.js" ]; then
  say "⑤ 화면 짓기는 건너뜀 (DEMO_SKIP_BUILD=1)"
else
  say "⑤ 화면 짓는 중 (Next 운영 모드, 실제 API, 1분 안쪽)…"
  # CSP는 짓는 때 들어간다: 노트북만(DEMO_PLAIN=1)일 때 화면이 작업자에 ws://localhost:<포트>로 붙어서 그 주소를 더한다 (https 판은 같은 출처 wss라 필요 없음)
  "${NOAGENT[@]}" NEXT_PUBLIC_API=real NEXT_TELEMETRY_DISABLED=1 MEETY_CSP_EXTRA="${MEETY_CSP_EXTRA:-ws://localhost:$RT_PORT ws://127.0.0.1:$RT_PORT}" npx next build >"$LOG_DIR/build-$DAY.log" 2>&1 || die "화면 짓기 실패. 로그: $LOG_DIR/build-$DAY.log"
  rm -rf "$STANDALONE/.next/static" "$STANDALONE/public"
  cp -R "$ROOT/.next/static" "$STANDALONE/.next/static"
  cp -R "$ROOT/public" "$STANDALONE/public"
fi

PIDS=()
VOICE_CONTAINER=""
cleanup() {
  trap - INT TERM EXIT
  echo
  say "끄는 중…"
  for p in "${PIDS[@]:-}"; do [ -n "$p" ] && kill "$p" 2>/dev/null || true; done
  [ -n "$VOICE_CONTAINER" ] && docker stop "$VOICE_CONTAINER" >/dev/null 2>&1 || true
  # 작업자가 스스로 끝낼 틈 (Discord 회의를 끝내고 채널을 나간다, 최대 10초). 다 꺼지면 바로
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    alive=0
    for p in "${PIDS[@]:-}"; do [ -n "$p" ] && kill -0 "$p" 2>/dev/null && alive=1; done
    [ "$alive" = 0 ] && break
    sleep 1
  done
  for p in "${PIDS[@]:-}"; do [ -n "$p" ] && kill -9 "$p" 2>/dev/null || true; done
  echo "   다 껐어요. 기록은 Postgres $DB_NAME 에 남아요. 로그: $LOG_DIR/"
}
trap cleanup INT TERM EXIT

wait_for() { # url, 초, [지켜볼 pid]
  for _ in $(seq 1 "$2"); do
    curl -s --cacert "$TLS/cert.pem" -o /dev/null --max-time 2 "$1" && return 0
    [ -n "${3:-}" ] && ! kill -0 "$3" 2>/dev/null && return 2
    sleep 1
  done
  return 1
}

# ── ⑥ 음성 서버 ──────────────────────────────────────────
PY=${VOICE_PYTHON:-}
for c in "$ROOT/voice/.venv/bin/python" "$MAIN_ROOT/voice/.venv/bin/python"; do [ -z "$PY" ] && [ -x "$c" ] && PY="$c"; done
MODE=${DEMO_VOICE:-$([ -n "$PY" ] && echo venv || echo docker)}
if [ "$MODE" = venv ]; then
  [ -x "$PY" ] || die "음성 서버 파이썬이 없어요 (VOICE_PYTHON). 컨테이너로 하려면 DEMO_VOICE=docker"
  say "⑥ 음성 서버 (맥, $PY, 포트 $VOICE_PORT)…"
  "$PY" -m uvicorn server:app --app-dir voice --host 127.0.0.1 --port "$VOICE_PORT" >>"$LOG_DIR/voice-$DAY.log" 2>&1 &
  PIDS+=($!)
else
  command -v docker >/dev/null && docker info >/dev/null 2>&1 || die "음성 서버 venv도 Docker도 없어요. Docker Desktop을 켜거나 voice/.venv를 만드세요 (README 실행)"
  IMG=${DEMO_VOICE_IMAGE:-meety-voice:dev}
  docker image inspect "$IMG" >/dev/null 2>&1 || { say "   음성 서버 이미지 짓는 중 (처음 한 번, 몇 분)…"; docker build -t "$IMG" voice >>"$LOG_DIR/voice-build-$DAY.log" 2>&1 || die "음성 서버 이미지 짓기 실패"; }
  say "⑥ 음성 서버 (컨테이너 $IMG, 포트 $VOICE_PORT)…"
  VOICE_CONTAINER=$(docker run -d --rm --name "meety-demo-voice-$$" -p "127.0.0.1:$VOICE_PORT:8804" -e SONIOX_API_KEY -e VOICE_INTERNAL_TOKEN ${MEETY_EPHEMERAL:+-e MEETY_EPHEMERAL} ${SONIOX_TTS_VOICE:+-e SONIOX_TTS_VOICE} ${VOICE_EARLY_IDENT_S:+-e VOICE_EARLY_IDENT_S} "$IMG")
fi
wait_for "http://127.0.0.1:$VOICE_PORT/status" 300 || die "음성 서버가 안 떠요. 로그: $LOG_DIR/voice-$DAY.log (컨테이너면 docker logs)"
echo "   준비됨: $(curl -s "http://127.0.0.1:$VOICE_PORT/status" | head -c 160)"

# ── 가짜 모델 서버 (DEMO_FAKE_MODELS=1일 때만) ─────────────────
if [ "${DEMO_FAKE_MODELS:-}" = 1 ]; then
  port_busy "$FAKE_LLM_PORT" "가짜 모델" FAKE_LLM_PORT
  FAKE_LLM_PORT="$FAKE_LLM_PORT" npx tsx scripts/fake-llm.ts >>"$LOG_DIR/fake-llm-$DAY.log" 2>&1 &
  PIDS+=($!)
  wait_for "http://127.0.0.1:$FAKE_LLM_PORT/health" 30 || die "가짜 모델 서버가 안 떠요. 로그: $LOG_DIR/fake-llm-$DAY.log"
fi

# ── 실시간 작업자 ─────────────────────────────────────────
say "   실시간 작업자 (포트 $RT_PORT, 두뇌 같은 프로세스)…"
"${NOAGENT[@]}" node --import tsx services/realtime/main.ts >>"$LOG_DIR/rt-$DAY.log" 2>&1 &
RT_PID=$!
PIDS+=("$RT_PID")
wait_for "http://127.0.0.1:$RT_PORT/health" 60 "$RT_PID" || die "실시간 작업자가 안 떠요. 로그: $LOG_DIR/rt-$DAY.log"
# Discord 봇: .env.local에 DISCORD_BOT_TOKEN이 있으면 작업자가 같이 켠다 (services/discord). 로그에 [discord] ready가 뜨면 된 것
[ -n "${DISCORD_BOT_TOKEN:-}" ] && say "   Discord 봇도 작업자와 같이 켜요 (로그: $LOG_DIR/rt-$DAY.log 의 [discord] 줄)"

# ── Next ────────────────────────────────────────────────
say "   화면 (Next 운영 모드, 포트 $WEB_PORT)…"
# exec: 끌 때 잡은 pid가 node 자체가 되게
(cd "$STANDALONE" && exec "${NOAGENT[@]}" PORT="$WEB_PORT" HOSTNAME=127.0.0.1 node server.js >>"$LOG_DIR/web-$DAY.log" 2>&1) &
WEB_PID=$!
PIDS+=("$WEB_PID")
wait_for "http://127.0.0.1:$WEB_PORT/api/health" 60 "$WEB_PID" || die "화면이 안 떠요. 로그: $LOG_DIR/web-$DAY.log"

# ── https 앞단 ───────────────────────────────────────────
if [ "$PLAIN" = 1 ]; then
  HEALTH=$(curl -s "http://127.0.0.1:$WEB_PORT/api/health")
else
  npx tsx scripts/demo-proxy.ts --port "$HTTPS_PORT" --web "$WEB_PORT" --rt "$RT_PORT" --cert "$TLS/cert.pem" --key "$TLS/key.pem" >>"$LOG_DIR/proxy-$DAY.log" 2>&1 &
  PIDS+=($!)
  wait_for "https://127.0.0.1:$HTTPS_PORT/api/health" 30 || die "https 앞단이 안 떠요. 로그: $LOG_DIR/proxy-$DAY.log"
  HEALTH=$(curl -s --cacert "$TLS/cert.pem" "https://127.0.0.1:$HTTPS_PORT/api/health")
fi
echo
say "준비됐어요 ✨  $HEALTH"
if [ -n "${DEMO_PUBLIC_URL:-}" ]; then
  echo "   밖에서:       $ORIGIN   (터널 → https://localhost:$HTTPS_PORT)"
elif [ "$PLAIN" = 1 ]; then
  echo "   노트북:       $ORIGIN   (이 맥에서만. 폰까지 쓰려면 DEMO_PLAIN 없이)"
else
  echo "   폰과 노트북:  $ORIGIN   (같은 와이파이. 처음에 '안전하지 않음' 경고가 뜨면 '고급 → 계속'. 자체 서명 인증서라서예요)"
  [ "$LAN_WARN" = 1 ] && echo "   ⚠️ 이 맥 주소($LAN)로는 폰이 못 들어올 수 있어요. 집이나 학교 와이파이에 붙인 뒤 다시 켜거나, DEMO_HOST=<맥 IP> npm run demo"
fi
if [ "$BETA" != 1 ]; then
  echo "   로그인:       ${DEMO_EMAIL:-kiheon@meety.demo}  (비밀번호는 위 ④에 처음 한 번만 보였어요)"
  echo "   데모 팀:      $ORIGIN/t/sp_jlinufaz"
fi
echo "   로그:         $LOG_DIR/"
echo "   끄기:         Ctrl+C"
wait
