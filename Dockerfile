# 미티 웹 앱 (Next.js standalone): 화면, 로그인, 새 API(/api/v1), 회의 시작(/api/live/start), 회의 뒤 정리.
# 짓기: docker build -t meety-web .   돌리기: docker run -p 3000:3000 --env-file <운영 env> -v meety-data:/data meety-web
# Postgres(DATABASE_URL)는 밖에 둔다. 표 만들기(마이그레이션)는 실시간 작업자 이미지로 한 번 돌린다 (docs/plan/deploy-runbook.md).
# /data 볼륨: 올린 자료(MEETY_UPLOAD_DIR), 자료 사실 색인(GALPI_INGEST_DIR), MEETY_STORE=sqlite일 때 옛 SQLite.
FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/* \
  && npm ci --legacy-peer-deps

FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# CSP에 더할 주소 (로컬 리허설의 http 음성 서버 등). 운영은 비워 둔다
ARG MEETY_CSP_EXTRA=""
# 화면이 실제 /api/v1을 부르게 (없으면 목업 판으로 지어진다. src/lib/client-api/http.ts). 짓는 때 값이 들어간다
ARG NEXT_PUBLIC_API=real
ENV NEXT_TELEMETRY_DISABLED=1 MEETY_CSP_EXTRA=${MEETY_CSP_EXTRA} NEXT_PUBLIC_API=${NEXT_PUBLIC_API}
RUN npm run build

# 표 만들기만 하는 이미지 (compose의 migrate가 한 번 돌고 끝난다): docker build --target migrate -t meety-migrate .
FROM node:22-bookworm-slim AS migrate
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json tsconfig.json ./
COPY drizzle ./drizzle
COPY scripts/db-migrate.ts ./scripts/db-migrate.ts
COPY src/server/db ./src/server/db
USER node
CMD ["npx", "tsx", "scripts/db-migrate.ts"]

FROM node:22-bookworm-slim AS run
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0 \
    MEETY_STORE=postgres LIVE_AUTH=v1 \
    GALPI_DB_PATH=/data/ctxgit.db MEETY_UPLOAD_DIR=/data/uploads GALPI_INGEST_DIR=/data/ingest \
    MEETY_INTERNAL_URL=http://127.0.0.1:3000
# PDF 자료 읽기(src/lib/ingest/read.ts의 pdftotext). 없으면 PDF를 올려도 "파일을 읽지 못했어요"가 된다. poppler-data가 없으면 한글 PDF 글자가 안 뽑힌다
RUN apt-get update && apt-get install -y --no-install-recommends poppler-utils poppler-data && rm -rf /var/lib/apt/lists/* \
  && mkdir -p /data && chown node:node /data
COPY --from=build /app/.next/standalone ./
COPY --from=build /app/.next/static ./.next/static
COPY --from=build /app/public ./public
USER node
EXPOSE 3000
VOLUME ["/data"]
# DB가 안 되면 503 (음성 서버만 안 되면 200 degraded라 내리지 않는다)
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.status===503?1:0)).catch(()=>process.exit(1))"
CMD ["node", "server.js"]
