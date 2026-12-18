// 실시간 작업자 실행: node --import tsx services/realtime/main.ts  (감싸개 없이 띄워야 작업자가 SIGTERM을 스스로 받는다. 저장소 맨 위에서. .env.local을 읽는다)
//   RT_PORT(기본 8904) RT_HOST(기본 127.0.0.1) RT_TICKET_SECRET(필수)
//   RT_VOICE_URL(기본 ws://127.0.0.1:8804/ws) VOICE_INTERNAL_TOKEN
//   RT_BRAIN=local(기본, 두뇌를 이 프로세스에서) | http(RT_BRAIN_URL의 Next 두뇌로, 옛 시작 그대로)
//   RT_INTERNAL_TOKEN: Next가 /internal/start를 부를 때 열쇠 (local일 때 필수)
//   RT_ALLOWED_ORIGINS: 쉼표로. 비우면 Origin을 안 본다
//   RT_TRACE=1: 지휘 흔적을 줄마다 찍는다 (지연 재기)
//   RT_STORE=memory(기본) | postgres(DATABASE_URL, 5번 표). RT_WORKER_ID(없으면 새로) RT_PUBLIC_URL(rt_workers.url)
//   RT_LEASE_MS(기본 15000): 작업자가 죽으면 이만큼 뒤 다른 작업자가 그 회의를 이어받는다
//   RT_STORE=postgres면 두뇌 저장소(MEETY_STORE)도 postgres로 맞춘다 (회의 행 번호 하나)
//   RT_MAX_MEETINGS(기본 8, 0이면 안 막음): 동시 회의 한도, 작업자 모두 합 (postgres일 때. memory면 이 작업자만). Soniox 동시 연결 한도보다 낮게
//   MEETY_TRAIL_STORE=on(기본 끔): 사건 기록(MEETY_TRAIL=on)을 회의마다 파일에 적는다. RT_BRAIN=local일 때만. MEETY_TRAIL_DIR(기본 data/meeting-logs/trail, 쓸 수 있는 자리여야 한다)
//   DISCORD_BOT_TOKEN: 있으면 Discord 봇도 켠다 (services/discord/index.ts 머리말)
//   GET /health (살았나), GET /metrics (회의 수, 홉 지연 p50/p90, 받아쓰기 멎음, 메모리, 한도. MEETY_TRAIL_STORE=on이면 trailStore 칸에 사건 기록 저장의 센 수)
import "../../scripts/env";
import { startWorker } from "./worker";

// 맨 위 await는 tsx가 CJS로 바꿀 때 안 된다 (컨테이너에서 처음 실행하며 찾음). 그래서 함수로
// DISCORD_BOT_TOKEN이 있으면 Discord 봇도 같은 프로세스에 띄운다 (services/discord). 없으면 불러오지도 않는다
const discord = process.env.DISCORD_BOT_TOKEN ? import("../discord") : null;
void (async () => (discord ? (await discord).discordWorkerOpts(process.env) : {}))()
  .then((o) => startWorker(process.env, o))
  .then(async ({ rt, store }) => {
    const bot = discord ? await (await discord).startDiscord(process.env, rt).catch((e) => (console.error("[discord] 봇을 못 켰어요", e), null)) : null;
    // 내릴 때: 폰에 move(다른 작업자로), 임대 놓기, 기록 마저 쓰기
    for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => void Promise.resolve(bot?.stop()).catch(() => {}).then(() => rt.close()).then(() => store.close()).then(() => process.exit(0)));
  })
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
