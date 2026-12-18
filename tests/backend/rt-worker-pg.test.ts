// 새 화면에서 잡은 회의(/api/v1, planned)를 작업자 경로(RT_INTERNAL_URL)로 시작하고 끝내면,
// 회의 행 하나가 live → processing → done이 되고 결과가 /api/v1/.../result에 나온다.
// 작업자는 main.ts와 같은 startWorker(RT_STORE=postgres, 두뇌 같은 프로세스), 음성 서버와 모델만 가짜
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { z } from "zod";
import { RtPhone } from "@/components/live/rt-client";
import { initState, reduce, type LiveState } from "@/components/live/state";
import type { VoiceEvent } from "@/lib/live/contract";
import type { RtServer } from "../../services/realtime/server";
import type { RtStore } from "../../services/realtime/store";
import { fakePlayer, fakeVoice } from "../realtime/helpers";
import { call, pgReady, resetDb, signUp } from "./pg";

const ENV = ["MEETY_STORE", "LIVE_AUTO_PROCESS", "LIVE_AUTH", "RT_INTERNAL_URL", "RT_INTERNAL_TOKEN", "RT_TICKET_SECRET", "RT_PUBLIC_URL"] as const;
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));

// 정리 모델(choice 있음)은 live-pg 시험과 같은 답, 회의 중 두뇌 부름은 아무것도 못 찾음
async function fakeLlm(role: string, input: { system: string[]; user: string; schema?: z.ZodType; choice?: unknown }) {
  const id = (input.choice as { id?: string } | undefined)?.id ?? "";
  let out: unknown = "";
  if (id === "haiku-5.5" && role === "summarize") out = { topics: ["시연 일정"], participants: ["기헌", "준영"], one_line: "시연은 금요일로 정했다" };
  else if (id === "opus-5.5" && role === "extract")
    out = {
      commits: [
        {
          message: "시연 날짜를 금요일로 정함",
          needs_review: false,
          review_reason: null,
          confidence: 0.9,
          changes: [{ op: "add", node_id: null, node: { type: "decision", title: "시연은 금요일", body: "둘이 동의함", topic: "시연 일정", owner: null, status: "agreed", due: null }, patch: null, source_idxs: [1, 2], reason: "합의" }],
        },
      ],
    };
  else if ((id === "sonnet-5.5" || (!id && input.schema)) && role === "verify") out = { drops: [], review_overrides: [] }; // 회의 끝 검수: 11/10부터 기본은 라우팅 표 summarize 줄(choice 없음)
  else if (id === "opus-5.5" && role === "summarize") out = "- 시연은 금요일";
  else if (input.schema) {
    const { WATCH_SYSTEM } = await import("@/lib/live/prompts");
    if (input.system[0] !== WATCH_SYSTEM) throw new Error("가짜 모델: 이 부름은 답하지 않음");
    out = input.schema.parse({ conflict: { found: false, node_ids: [], fact_ids: [], said: "", against: "" }, agreement: { found: false, title: "", from: null, to: "", utt_ids: [] }, call: { addressed: false, want: "question", question: "" }, resolved: [] });
  }
  const text = typeof out === "string" ? out : JSON.stringify(out);
  return { text, out, stat: { role, model: id || "fake", ms: 1, input: 100, output: 10, cacheRead: 0, cacheWrite: 0, cost: id || (role === "verify" && input.schema) ? 0.01 : 0 } };
}

// 가짜 음성 서버가 흘릴 말 세 마디
const SAY: [string, string][] = [
  ["기헌", "시연은 금요일에 하죠."],
  ["준영", "좋아요, 금요일로 해요."],
  ["준영", "영상 편집은 제가 할게요."],
];
const SCRIPT = SAY.flatMap(([speaker, text], i) => [
  { type: "speech_start", id: i + 1, t: i * 3, recv: 0.1 + i * 0.4 },
  { type: "final", id: i + 1, t0: i * 3, t1: i * 3 + 2, text, speaker, turn: 0.9, recv: 0.3 + i * 0.4 },
  { type: "gap", after_id: i + 1, ms: 300, recv: 0.35 + i * 0.4 },
]) as (VoiceEvent & { recv: number })[];

// 임대가 모두 풀릴 때까지 진짜 상태(회의 행의 임대)를 물어 가며 기다린다. 앞 시험의 회의는 폰이 떠난 뒤 기록을 마저 쓰고 나서야
// 임대를 놓는다 (server.ts onClose: 기록 flush 뒤 release). 바쁜 기계에서는 이것이 다음 시험의 시작보다 늦었다.
// 상한 안에 안 풀리면 지금 수를 그대로 돌려주고, 부르는 쪽이 0인지 단언한다 (기다림이 단언을 대신하지 않는다)
async function leasesFreed(store: RtStore, ms = 15_000): Promise<number> {
  const t0 = Date.now();
  let n = await store.activeMeetings();
  while (n > 0 && Date.now() - t0 < ms) {
    await new Promise((r) => setTimeout(r, 50));
    n = await store.activeMeetings();
  }
  return n;
}

async function status(meetingId: string) {
  const { getDb, schema } = await import("@/server/db");
  const { eq } = await import("drizzle-orm");
  const [r] = await getDb().select({ status: schema.meetings.status, error: schema.meetings.error, workerId: schema.meetings.workerId }).from(schema.meetings).where(eq(schema.meetings.id, meetingId));
  return r;
}

describe.skipIf(!pgReady)("작업자 경로: 잡아 둔 회의 → 작업자 → 결과", () => {
  let owner: { cookie: string };
  let teamId: string;
  let rt: RtServer;
  let store: RtStore;
  let voice: Awaited<ReturnType<typeof fakeVoice>>;

  beforeAll(async () => {
    await resetDb();
    delete process.env.MEETY_STORE; // 작업자가 RT_STORE=postgres를 보고 맞추는지까지 본다
    delete process.env.LIVE_AUTO_PROCESS;
    delete process.env.LIVE_AUTH;
    (await import("@/lib/live/llm")).setLlm(fakeLlm as never);
    voice = await fakeVoice(SCRIPT, 1);
    const { startWorker } = await import("../../services/realtime/worker");
    ({ rt, store } = await startWorker(
      { RT_STORE: "postgres", RT_TICKET_SECRET: "s", RT_INTERNAL_TOKEN: "it", RT_PORT: "0", RT_VOICE_URL: voice.url, RT_WORKER_ID: "w-test", RT_SNAPSHOT_MS: "600000", RT_MAX_MEETINGS: "1" },
      { session: { client: { quietMs: 100 }, audio: { tailMs: 100 }, endGraceMs: 200 } },
    ));
    expect(process.env.MEETY_STORE).toBe("postgres");
    // Next 쪽: 시작은 작업자에, 입장권은 같은 비밀로
    Object.assign(process.env, { RT_INTERNAL_URL: `http://127.0.0.1:${rt.port}`, RT_INTERNAL_TOKEN: "it", RT_TICKET_SECRET: "s", RT_PUBLIC_URL: rt.url });
    owner = await signUp("rt-owner@example.com", "기헌");
    teamId = (await call((await import("@/app/api/v1/teams/route")).POST, { cookie: owner.cookie, body: { name: "작업자팀" } })).json.id;
  }, 20_000);

  afterAll(async () => {
    await rt?.close();
    await store?.close();
    await voice?.close();
    (await import("@/lib/live/llm")).setLlm(null);
    (await import("@/lib/live/meeting")).shutdownMeetings();
    for (const k of ENV) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    await (await import("@/server/db")).closeDb();
  });

  it("회의 행 하나가 live → processing → done, 결과가 새 API에 나온다", async () => {
    const planned = await call((await import("@/app/api/v1/teams/[teamId]/meetings/route")).POST, { cookie: owner.cookie, params: { teamId }, body: { title: "시연 회의" } });
    const meetingId: string = planned.json.id;
    expect(planned.json.status).toBe("planned");

    const r = await call((await import("@/app/api/live/start/route")).POST, {
      cookie: owner.cookie,
      path: "/api/live/start",
      body: { spaceId: teamId, title: "시연 회의", agenda: [], intensity: "mid", participants: ["기헌", "준영"], meetingId },
    });
    expect(r.status).toBe(200);
    expect(r.json.meetingId).toBe(meetingId); // 작업자 두뇌도 같은 번호
    expect(await status(meetingId)).toMatchObject({ status: "live", workerId: "w-test" }); // 작업자가 그 행의 주인

    // 폰: Next에서 입장권 → 작업자에 붙어 회의 시작, 가짜 음성 서버가 세 마디를 흘린 뒤 끝
    const ticket = await call((await import("@/app/api/live/[meetingId]/rt-ticket/route")).POST, { path: `/api/live/${meetingId}/rt-ticket`, params: { meetingId }, body: {} });
    // 회의 열쇠는 x-live-token으로 (call은 쿠키만 붙여서 직접)
    const { POST: ticketPost } = await import("@/app/api/live/[meetingId]/rt-ticket/route");
    const tr = await ticketPost(new Request(`http://localhost/api/live/${meetingId}/rt-ticket`, { method: "POST", headers: { "content-type": "application/json", "x-live-token": r.json.controlToken, cookie: owner.cookie }, body: "{}" }), { params: Promise.resolve({ meetingId }) }); // postgres면 로그인과 팀 멤버도 본다 (5번 보안 점검)
    expect(ticket.status).not.toBe(200); // 열쇠 없이는 입장권이 안 나온다
    expect(tr.status).toBe(200);
    const t = (await tr.json()) as { url: string; ticket: string };
    // 그 팀 지문 하나 (팀장 멤버): 작업자가 음성 서버 start에 지문과 팀을 싣는다 (팀에서 지우면 /internal/forget이 그 팀 연결만 찾게)
    const { getDb: db0, schema: s0 } = await import("@/server/db");
    const { eq: eq0 } = await import("drizzle-orm");
    const [me] = await db0().select({ id: s0.members.id }).from(s0.members).where(eq0(s0.members.teamId, teamId));
    await (await import("@/server/voices")).saveVoicePrint({ teamId, memberId: me.id, name: "기헌", model: "ecapa", embedding: Buffer.from(new Float32Array([0.5, 0.5]).buffer), consentAt: new Date() });
    let state: LiveState = initState("mid");
    const phone = new RtPhone({ url: t.url, ticket: t.ticket, audio: true, dispatch: (a) => (state = reduce(state, a)), player: fakePlayer([]) });
    await phone.connect();
    phone.cmd({ name: "begin", save: false });
    await voice.done;
    const startMsg = voice.got.ws.find((x) => (x as { type: string }).type === "start") as { team?: string; speakers?: Record<string, { model: string }> };
    expect(startMsg.team).toBe(teamId);
    expect(startMsg.speakers?.["기헌"]?.model).toBe("ecapa");
    const live = await import("@/lib/live/meeting");
    expect(live.getMeeting(meetingId)!.utts.map((u) => u.text)).toEqual(SAY.map((s) => s[1]));
    phone.cmd({ name: "end" });

    const t0 = Date.now();
    let row = await status(meetingId);
    const seen = new Set([row.status]);
    while (row.status !== "done" && row.status !== "error" && Date.now() - t0 < 15_000) {
      await new Promise((res) => setTimeout(res, 20));
      row = await status(meetingId);
      seen.add(row.status);
    }
    phone.close();
    expect(row).toMatchObject({ status: "done", error: null });
    expect(seen.has("processing") || seen.has("live")).toBe(true);

    const res = await call((await import("@/app/api/v1/teams/[teamId]/meetings/[meetingId]/result/route")).GET, { cookie: owner.cookie, params: { teamId, meetingId } });
    expect(res.status).toBe(200);
    expect(res.json.oneLine).toBe("시연은 금요일로 정했다");
    expect(res.json.topics).toEqual(["시연 일정"]);
    expect(res.json.decisions.map((d: { node: { title: string } }) => d.node.title)).toEqual(["시연은 금요일"]);

    // 회의 행은 하나뿐 (작업자가 따로 만든 live 행이 없다), 받아쓰기 사용량도 이 회의 번호로
    const { getDb, schema } = await import("@/server/db");
    const { eq } = await import("drizzle-orm");
    const rows = await getDb().select({ id: schema.meetings.id, status: schema.meetings.status }).from(schema.meetings).where(eq(schema.meetings.teamId, teamId));
    expect(rows).toEqual([{ id: meetingId, status: "done" }]);
    // 이벤트 기록은 200ms 묶음이라 조금 기다린다
    let ev: { type: string }[] = [];
    for (let i = 0; i < 40 && !ev.some((e) => e.type === "brain:end"); i++) {
      ev = await getDb().select({ type: schema.liveEvents.type }).from(schema.liveEvents).where(eq(schema.liveEvents.meetingId, meetingId));
      if (!ev.some((e) => e.type === "brain:end")) await new Promise((res) => setTimeout(res, 100));
    }
    expect(ev.some((e) => e.type === "voice:final")).toBe(true); // 작업자 이벤트 기록도 같은 행에
    expect(ev.some((e) => e.type === "brain:end")).toBe(true); // 몸통 없는 부름도 (null이면 묶음째 버려졌다)

    // 회의 지연 기록 (작업자마다 한 줄): 운영에서 느린 회의 찾기
    let stats: (typeof schema.realtimeMeetingStats.$inferSelect)[] = [];
    for (let i = 0; i < 40 && !stats.length; i++) {
      stats = await getDb().select().from(schema.realtimeMeetingStats).where(eq(schema.realtimeMeetingStats.meetingId, meetingId));
      if (!stats.length) await new Promise((res) => setTimeout(res, 100));
    }
    expect(stats).toHaveLength(1);
    expect(stats[0]).toMatchObject({ workerId: "w-test", teamId, ended: true, sttDown: 0 });
    expect(typeof stats[0].hops).toBe("object");
  }, 30_000);

  it("회의 수 한도(RT_MAX_MEETINGS=1)면 두 번째 회의는 시작 전에 503, 잡아 둔 회의는 planned 그대로", async () => {
    const plan = async (title: string) => (await call((await import("@/app/api/v1/teams/[teamId]/meetings/route")).POST, { cookie: owner.cookie, params: { teamId }, body: { title } })).json.id as string;
    const startReq = async (meetingId: string) =>
      call((await import("@/app/api/live/start/route")).POST, { cookie: owner.cookie, path: "/api/live/start", body: { spaceId: teamId, title: "한도", agenda: [], intensity: "mid", participants: ["기헌"], meetingId } });
    // 앞 시험의 회의가 임대를 놓은 뒤에 센다 (한도가 1이라 그 임대가 남아 있으면 첫 회의부터 503)
    expect(await leasesFreed(store)).toBe(0);
    const a = await plan("첫 회의");
    expect((await startReq(a)).status).toBe(200); // 작업자가 임대를 잡는다 (폰이 아직 안 붙어도 15초)
    const b = await plan("둘째 회의");
    const r = await startReq(b);
    expect(r.status).toBe(503);
    expect(r.json).toMatchObject({ code: "full" });
    expect(r.json.error).toContain("사람이 많아요");
    expect((await status(b)).status).toBe("planned");
    const m = (await (await fetch(`http://127.0.0.1:${rt.port}/metrics`)).json()) as { capacity: { active: number; max: number } };
    expect(m.capacity).toMatchObject({ active: 1, max: 1 });
    // 첫 회의를 놓으면 다시 된다
    await store.release(a, "w-test");
    expect((await startReq(b)).status).toBe(200);
    await store.release(b, "w-test");
  }, 30_000); // 임대 기다림(상한 15초)이 기본 시험 시간 5초보다 길어서

  it("작업자 여럿이 동시에 잡아도 한도를 넘지 않고(잠금), 입장권은 한 번만", async () => {
    const plan = async (title: string) => (await call((await import("@/app/api/v1/teams/[teamId]/meetings/route")).POST, { cookie: owner.cookie, params: { teamId }, body: { title } })).json.id as string;
    const ids = await Promise.all(["가", "나", "다", "라", "마"].map(plan));
    // 앞 시험들의 임대가 다 풀린 뒤에 센다 (남아 있으면 셋이 아니라 그보다 적게 잡힌다)
    expect(await leasesFreed(store)).toBe(0);
    const got = await Promise.all(ids.map((id, i) => store.admit(id, `w${i % 2}`, 5000, 3)));
    expect(got.filter((g) => g === true)).toHaveLength(3);
    expect(got.filter((g) => g === "full")).toHaveLength(2);
    expect(await store.activeMeetings()).toBe(3);
    for (const [i, id] of ids.entries()) await store.release(id, `w${i % 2}`);
    expect(await store.useTicket("n-1", ids[0], Date.now() + 60_000)).toBe(true);
    expect(await store.useTicket("n-1", ids[0], Date.now() + 60_000)).toBe(false);
  }, 30_000); // 임대 기다림(상한 15초)이 기본 시험 시간 5초보다 길어서
});
