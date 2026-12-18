// 실시간 작업자 배선 (환경변수 → startRtServer). 실행은 main.ts, 시험은 startWorker를 바로 부른다.
//   설정 목록은 main.ts 머리말
import { fetchStream, httpBrain } from "../../src/components/live/client";
import { getMeeting } from "../../src/lib/live/meeting";
import { startTrailStore } from "../../src/lib/live/trail-store";
import { localBrain, localKeyOk } from "./brain-local";
import { internalHandler } from "./internal";
import { startRtServer, type RtServer, type RtServerOpts } from "./server";
import { openStore, type RtStore } from "./store";
import { restoreFromStore, snapshotOf, type MeetingSnapshot } from "./takeover";

const STT_USD_PER_HOUR = 0.12; // Soniox 실시간 (stt_soniox.PRICE_PER_HOUR와 같게)

// 환경변수로 작업자를 띄운다 (main.ts와 시험이 같은 배선을 쓴다). overrides: 시험용 (포트 0, 조용함 기다림 줄이기 등)
export async function startWorker(env: Record<string, string | undefined> = process.env, overrides: Partial<RtServerOpts> = {}): Promise<{ rt: RtServer; store: RtStore }> {
  const mode = env.RT_BRAIN === "http" ? "http" : "local";
  if (!env.RT_TICKET_SECRET) throw new Error("RT_TICKET_SECRET이 필요해요");
  if (mode === "local" && !env.RT_INTERNAL_TOKEN) throw new Error("RT_BRAIN=local이면 RT_INTERNAL_TOKEN이 필요해요");
  // 작업자 저장소가 Postgres면 두뇌 저장소(MEETY_STORE, 5번 live-store)도 Postgres여야 회의 행 번호가 하나로 이어진다.
  // 안 맞으면 prepareLiveStart가 잡아 둔 회의 번호를 버리고 두뇌가 새 번호를 만든다 (11/10 6번 프론트가 찾음)
  if (env.RT_STORE === "postgres") {
    if (!process.env.MEETY_STORE) process.env.MEETY_STORE = "postgres";
    else if (process.env.MEETY_STORE !== "postgres") console.warn("[rt] RT_STORE=postgres인데 MEETY_STORE가 postgres가 아니에요. 회의 번호가 갈려요");
  }
  const t0 = Date.now();
  const store = await openStore(env.RT_STORE);
  // 사건 기록 저장 (MEETY_TRAIL_STORE=on, 기본 끔). 두뇌가 이 프로세스에 있을 때만. 회의마다 파일에 쓰고 두뇌는 기다리지 않는다 (src/lib/live/trail-store.ts)
  // 손잡이를 쥐고 있다가 센 수를 /metrics의 trailStore 칸으로 꺼내고, 내릴 때 남은 줄을 마저 쓴다. 쓰기 실패는 수와 오류 코드만 한 줄로 알린다
  const trail = mode === "local" && env.MEETY_TRAIL_STORE === "on" ? startTrailStore(env, { log: (line) => console.warn(line) }) : undefined;
  const workerId = env.RT_WORKER_ID || `rt-${process.pid}-${Date.now().toString(36)}`;
  const leaseMs = Number(env.RT_LEASE_MS || 15_000);
  // 동시 회의 한도 (모든 작업자 합). Soniox 계정 동시 연결 한도보다 조금 낮게 (11/10 부하: 10은 됐고 20은 넘침). 0이면 안 막음
  const maxMeetings = Number(env.RT_MAX_MEETINGS ?? 8) || undefined;
  // 이 작업자가 맡은 회의의 시작 설정 (스냅샷에 같이 둔다. 이어받으면 스냅샷에서 다시 채운다)
  const setups = new Map<string, MeetingSnapshot["setup"]>();
  const rt = await startRtServer({
    port: Number(env.RT_PORT || 8904),
    host: env.RT_HOST || "127.0.0.1",
    ticketSecret: env.RT_TICKET_SECRET!, // 위에서 없으면 멈춘다
    voiceUrl: env.RT_VOICE_URL || "ws://127.0.0.1:8804/ws",
    voiceToken: env.VOICE_INTERNAL_TOKEN || undefined,
    allowedOrigins: (env.RT_ALLOWED_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
    // 멤버 폰(입장권에 u, Next가 로그인과 팀 멤버를 본 뒤 서명)은 회의 열쇠가 없다. 같은 프로세스 두뇌라 열쇠를 여기서 채운다 (먼저 붙어도 두뇌 명령이 막히지 않게)
    brain: (t) => (mode === "local" ? localBrain(t.m, t.k ?? (t.u ? getMeeting(t.m)?.controlToken : undefined)) : httpBrain({ brain: env.RT_BRAIN_URL ?? "http://127.0.0.1:3204", meetingId: t.m, token: t.k, openStream: fetchStream(fetch) })),
    // 호스트는 회의 열쇠로. 멤버, 보기 폰은 Next가 팀 멤버를 확인한 입장권(u)이면 열쇠 없이 (5번, 멤버 폰으로 들어오기)
    authorize: mode === "local" ? (t) => (t.r !== "host" && !!t.u) || localKeyOk(t.m, t.k) : undefined,
    internal:
      mode === "local"
        ? internalHandler(env.RT_INTERNAL_TOKEN!, async (m) => {
            setups.set(m.id, m.setup);
            await store.acquire(m.id, workerId, leaseMs, { teamId: m.spaceId, title: m.title, participants: m.participants });
            const snap = snapshotOf(m.id, m.setup);
            if (snap) await store.saveSnapshot(m.id, snap, 0); // 첫 스냅샷: 바로 죽어도 이어받게
          }, maxMeetings ? async () => ({ active: await store.activeMeetings(), max: maxMeetings }) : undefined)
        : undefined,
    maxMeetings,
    // 이어받기 (두뇌가 이 프로세스에 있을 때만): 30초마다 스냅샷, 이 작업자에 없는 회의는 저장소에서 되살린다
    snapshot: mode === "local" ? (id) => snapshotOf(id, setups.get(id)) : undefined,
    snapshotMs: Number(env.RT_SNAPSHOT_MS || 30_000),
    beforeOpen:
      mode === "local"
        ? async (t) => {
            const setup = await restoreFromStore(store, t.m);
            if (setup) {
              setups.set(t.m, setup);
              console.log(`[rt] 회의 ${t.m}를 저장소에서 이어받음`);
            }
          }
        : undefined,
    store,
    workerId,
    leaseMs,
    publicUrl: env.RT_PUBLIC_URL,
    // Postgres면 그 팀 목소리 지문을 음성 서버에 넘긴다 (model 칸 그대로. 음성 서버가 다른 모델 지문은 다시 등록하라고 알린다)
    speakersFor:
      store.kind === "postgres"
        ? async (t) => {
            const teamId = t.t ?? getMeeting(t.m)?.spaceId;
            if (!teamId) return undefined;
            const { loadVoicePrints } = await import("../../src/server/voices");
            const rows = await loadVoicePrints(teamId);
            const f32 = (b: Buffer) => Array.from(new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)));
            return Object.fromEntries(rows.map((r) => [r.name, { model: r.model, embedding: f32(r.embedding) }]));
          }
        : undefined,
    teamOf: (t) => getMeeting(t.m)?.spaceId,
    // 팀이 고른 미티 목소리 (teams.tts_voice). 없으면 음성 서버 기본 (SONIOX_TTS_VOICE)
    voiceFor:
      store.kind === "postgres"
        ? async (t) => {
            const teamId = t.t ?? getMeeting(t.m)?.spaceId;
            return teamId ? (await import("../../src/server/voices")).teamTtsVoice(teamId) : undefined;
          }
        : undefined,
    // Postgres면 5번 사용량 표에 남긴다: 받아쓰기 초(한 달 회의 시간), 회의가 끝났으면 회의 중 모델 비용 (두뇌가 이 프로세스에 있을 때)
    onMeetingClosed:
      store.kind === "postgres"
        ? (c) =>
            void (async () => {
              const teamId = c.teamId ?? getMeeting(c.meetingId)?.spaceId;
              if (!teamId) return;
              const { recordUsage } = await import("../../src/server/usage");
              if (c.sttSeconds > 0) await recordUsage({ teamId, meetingId: c.meetingId, kind: "stt", seconds: c.sttSeconds, costUsd: (c.sttSeconds / 3600) * STT_USD_PER_HOUR });
              // 회의가 끝났으면 회의 중 모델 비용. 작업자가 ended를 못 봤어도(말로 끝내고 폰이 먼저 떠나 쉬다가 닫힘) 두뇌가 끝났으면 센다
              const { liveStatsToRecord, recordLiveUsage } = await import("../../src/server/usage");
              const stats = liveStatsToRecord(c.ended, mode === "local" ? getMeeting(c.meetingId) : undefined);
              if (stats) await recordLiveUsage(teamId, c.meetingId, stats); // 쓰임(role)과 모델마다 한 줄
            })().catch((e) => console.warn("[rt] 사용량 기록 실패", e))
        : undefined,
    trace: env.RT_TRACE === "1" ? (kind, data) => console.log(JSON.stringify({ ms: Date.now() - t0, kind, data })) : undefined,
    // 사건 기록 저장의 센 수 (켰을 때만 칸이 생긴다. 경로와 사건 글은 안 담는다)
    ...(trail ? { metrics: () => ({ trailStore: trail.stats() }) } : {}),
    ...overrides,
  });
  // 내릴 때: 폰 옮기기와 기록 마저 쓰기가 끝난 뒤 사건 기록의 남은 줄을 마저 쓴다 (디스크가 멈춰도 closeMs 넘게 기다리지 않는다)
  if (trail) {
    const close = rt.close;
    rt.close = async () => {
      try {
        await close();
      } finally {
        await trail.close();
      }
    };
  }
  console.log(`실시간 작업자 ${workerId}: ${rt.url} (두뇌 ${mode}, 저장 ${store.kind}, 두뇌 저장 ${process.env.MEETY_STORE ?? "sqlite"})`);
  return { rt, store };
}

