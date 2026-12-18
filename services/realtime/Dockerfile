# 미티 실시간 작업자 (4번 세션 11/10). 짓기(저장소 맨 위에서): docker build -f services/realtime/Dockerfile -t meety-rt:dev .
# 폰 WebSocket(/rt)을 받고, 음성 서버(내부 WS)와 두뇌(같은 프로세스 또는 HTTP)를 잇는다. 설정은 services/realtime/main.ts 머리말
FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/* \
  && npm ci --no-audit --no-fund

FROM node:22-bookworm-slim
WORKDIR /app
# RT_STORE·MEETY_STORE=postgres, GALPI_INGEST_DIR는 5번 백엔드 판에서 (11/10 합칠 때 3번 세션이 둘을 합침)
ENV NODE_ENV=production RT_HOST=0.0.0.0 RT_PORT=8904 RT_STORE=postgres MEETY_STORE=postgres GALPI_DB_PATH=/data/ctxgit.db GALPI_INGEST_DIR=/data/ingest
RUN mkdir -p /data && chown node:node /data
COPY --from=deps /app/node_modules ./node_modules
COPY package.json tsconfig.json ./
COPY src ./src
COPY services ./services
# 같은 이미지로 표 만들기(5번 판): docker run --rm --env-file <운영 env> meety-rt npx tsx scripts/db-migrate.ts
COPY scripts ./scripts
COPY drizzle ./drizzle
COPY drizzle.config.ts ./
USER node
EXPOSE 8904
HEALTHCHECK --interval=10s --timeout=3s CMD node -e "fetch('http://127.0.0.1:8904/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
# 작업자 프로세스가 SIGTERM을 스스로 받게 node가 main.ts를 바로 돌린다 (tsx는 불러오기 고리로만). 옛 tsx cli 감싸개는
# 작업자가 60ms 안에 신호를 못 받아 들이면 SIGKILL하고 143으로 끝나 내리기(폰 옮기기, 임대 놓기, 기록 마저 쓰기)를 못 했다 (H13).
# node가 PID 1이 된다. 좀비 거두기가 필요하면 compose의 init: true나 docker run --init을 쓴다. tests/realtime/rt-main.test.ts가 이 줄을 읽어 띄운다
CMD ["node", "--import", "tsx", "services/realtime/main.ts"]
