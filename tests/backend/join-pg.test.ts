// 멤버가 자기 폰으로 진행 중인 회의에 들어오기 (Postgres 판, 실제 작업자, 가짜 음성 서버와 모델):
//   진행 중일 때만, 팀 멤버만, 회의 열쇠 없이 멤버 역할로, 마이크와 소리는 호스트 폰만, 사설은 "나"(로그인한 멤버 이름) 몫만,
//   한 사람이 기기 둘이면 둘 다 받음, 멤버 폰은 회의를 끝내지 못함, u 없는 멤버 입장권은 열쇠 없이 못 들어옴
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { z } from "zod";
import { RtPhone } from "@/components/live/rt-client";
import type { LiveAction } from "@/components/live/state";
import type { RtServer } from "../../services/realtime/server";
import type { RtStore } from "../../services/realtime/store";
import { fakePlayer, fakeVoice } from "../realtime/helpers";
import { call, pgReady, resetDb, signUp } from "./pg";

const ENV = ["MEETY_STORE", "LIVE_AUTO_PROCESS", "LIVE_AUTH", "RT_INTERNAL_URL", "RT_INTERNAL_TOKEN", "RT_TICKET_SECRET", "RT_PUBLIC_URL"] as const;
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// 회의 중 판단은 아무것도 못 찾는다. 다른 부름은 답하지 않음
async function fakeLlm(role: string, input: { system: string[]; schema?: z.ZodType }) {
  const { WATCH_SYSTEM } = await import("@/lib/live/prompts");
  if (!input.schema || input.system[0] !== WATCH_SYSTEM) throw new Error("가짜 모델: 답하지 않음");
  const out = input.schema.parse({ conflict: { found: false, node_ids: [], fact_ids: [], said: "", against: "" }, agreement: { found: false, title: "", from: null, to: "", utt_ids: [] }, call: { addressed: false, want: "question", question: "" }, resolved: [] });
  return { text: JSON.stringify(out), out, stat: { role, model: "fake", ms: 1, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 } };
}

type PhoneInfo = { role: string; me?: string; audio: boolean };

describe.skipIf(!pgReady)("멤버 폰으로 회의에 들어오기", () => {
  let rt: RtServer;
  let store: RtStore;
  let voice: Awaited<ReturnType<typeof fakeVoice>>;
  let owner = "";
  let jy = "";
  let outsider = "";
  let teamId = "";
  let meetingId = "";
  const phones: RtPhone[] = [];
  const join = async (cookie: string, tid = teamId, mid = meetingId) => call((await import("@/app/api/v1/teams/[teamId]/meetings/[meetingId]/join/route")).POST, { cookie, params: { teamId: tid, meetingId: mid }, body: {} });
  const attach = async (t: { url: string; ticket: string }, audio: boolean) => {
    const got: LiveAction[] = [];
    const errors: string[] = [];
    const p = new RtPhone({ url: t.url, ticket: t.ticket, audio, dispatch: (a) => got.push(a), player: fakePlayer([]), retryMaxMs: 60_000, trace: (k, d) => k === "rt_error" && errors.push((d as { message: string }).message) });
    phones.push(p);
    await p.connect();
    return { p, got, errors };
  };
  const privates = (got: LiveAction[]) => got.flatMap((a) => (a.src === "agent" && a.ev.type === "private" ? [a.ev.text] : []));

  beforeAll(async () => {
    await resetDb();
    delete process.env.MEETY_STORE;
    delete process.env.LIVE_AUTO_PROCESS;
    delete process.env.LIVE_AUTH;
    (await import("@/lib/live/llm")).setLlm(fakeLlm as never);
    voice = await fakeVoice([{ type: "speech_start", id: 1, t: 0, recv: 0.1 }] as never, 1);
    const { startWorker } = await import("../../services/realtime/worker");
    ({ rt, store } = await startWorker(
      { RT_STORE: "postgres", RT_TICKET_SECRET: "s", RT_INTERNAL_TOKEN: "it", RT_PORT: "0", RT_VOICE_URL: voice.url, RT_WORKER_ID: "w-join", RT_SNAPSHOT_MS: "600000" },
      { session: { client: { quietMs: 100 }, audio: { tailMs: 100 }, endGraceMs: 200 } },
    ));
    Object.assign(process.env, { RT_INTERNAL_URL: `http://127.0.0.1:${rt.port}`, RT_INTERNAL_TOKEN: "it", RT_TICKET_SECRET: "s", RT_PUBLIC_URL: rt.url });

    owner = (await signUp("join-owner@example.com", "기헌")).cookie;
    teamId = (await call((await import("@/app/api/v1/teams/route")).POST, { cookie: owner, body: { name: "들어오기팀" } })).json.id;
    const inv = await call((await import("@/app/api/v1/teams/[teamId]/invites/route")).POST, { cookie: owner, params: { teamId }, body: {} });
    jy = (await signUp("join-jy@example.com", "준영")).cookie;
    await call((await import("@/app/api/v1/invites/[token]/accept/route")).POST, { cookie: jy, params: { token: inv.json.token }, body: { name: "준영" } });
    outsider = (await signUp("join-out@example.com", "남")).cookie;
    await call((await import("@/app/api/v1/teams/route")).POST, { cookie: outsider, body: { name: "남의팀" } });
    meetingId = (await call((await import("@/app/api/v1/teams/[teamId]/meetings/route")).POST, { cookie: owner, params: { teamId }, body: { title: "들어오기 회의", prep: { participants: ["기헌", "준영"], host: "기헌" } } })).json.id;
  }, 20_000);

  afterAll(async () => {
    for (const p of phones) p.close();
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

  // 화면이 실제로 보내는 꼴: POST /api/live/{id}/rt-ticket 몸통 { me }, 회의 열쇠 머리 없이
  const rtTicket = async (cookie: string, body: unknown = { me: "아무 이름" }) =>
    call((await import("@/app/api/live/[meetingId]/rt-ticket/route")).POST, { cookie, params: { meetingId }, body, path: `/api/live/${meetingId}/rt-ticket` });

  it("시작 전에는 409, 남은 404 (join, rt-ticket 둘 다)", async () => {
    expect((await join(jy)).status).toBe(409);
    expect((await join(outsider)).status).toBe(404);
    expect((await rtTicket(jy)).status).toBe(409);
    expect((await rtTicket(outsider)).status).toBe(404);
  });

  it("진행 중이면 멤버 입장권: 열쇠 없이 멤버로 붙고, 마이크와 소리는 호스트 폰만, 사설은 '나' 몫만, 기기 둘이면 둘 다", async () => {
    const r = await call((await import("@/app/api/live/start/route")).POST, {
      cookie: owner,
      path: "/api/live/start",
      body: { spaceId: teamId, title: "들어오기 회의", agenda: [], intensity: "mid", participants: ["기헌", "준영"], meetingId },
    });
    expect(r.status).toBe(200);
    // 호스트 폰 (회의 열쇠)
    const { POST: ticketPost } = await import("@/app/api/live/[meetingId]/rt-ticket/route");
    const tr = await ticketPost(new Request(`http://localhost/api/live/${meetingId}/rt-ticket`, { method: "POST", headers: { "content-type": "application/json", "x-live-token": r.json.controlToken, cookie: owner }, body: "{}" }), { params: Promise.resolve({ meetingId }) });
    const host = await attach((await tr.json()) as { url: string; ticket: string }, true);

    const j1 = await join(jy);
    expect(j1.status).toBe(200);
    expect(j1.json).toMatchObject({ role: "member", me: "준영", isParticipant: true, isHost: false, title: "들어오기 회의", url: rt.url });
    expect((await join(outsider)).status).toBe(404);
    const a = await attach(j1.json, true); // 소리를 달라고 해도 멤버 폰은 안 된다
    // 같은 사람 두 번째 기기: rt-ticket 길 ({ me }, 열쇠 없이). 몸통 이름과 상관없이 로그인한 사람 이름으로
    const viaTicket = await rtTicket(jy, { me: "기헌" });
    expect(viaTicket.status).toBe(200);
    expect(viaTicket.json.role).toBe("member");
    const b = await attach(viaTicket.json, false);
    expect([host.p.role, a.p.role, b.p.role]).toEqual(["host", "member", "member"]);

    const s = rt.sessions.get(meetingId)!;
    const infos = [...(s as unknown as { phones: Set<PhoneInfo> }).phones].map((p) => ({ role: p.role, me: p.me, audio: p.audio }));
    expect(infos).toEqual([
      { role: "host", me: "기헌", audio: true },
      { role: "member", me: "준영", audio: false },
      { role: "member", me: "준영", audio: false },
    ]);

    s.emit({ src: "agent", ev: { type: "private", actionId: "q1", to: "준영", kind: "quiet_member", text: "준영님 생각도 듣고 싶어요", evidence: [] } });
    s.emit({ src: "agent", ev: { type: "private", actionId: "s1", to: "host", kind: "structure", text: "소수 의견이 있었어요", evidence: [] } });
    s.emit({ src: "agent", ev: { type: "private", actionId: "x1", to: "민지", kind: "quiet_member", text: "민지님 몫", evidence: [] } });
    await sleep(200);
    expect(privates(a.got)).toEqual(["준영님 생각도 듣고 싶어요"]);
    expect(privates(b.got)).toEqual(["준영님 생각도 듣고 싶어요"]);
    expect(privates(host.got)).toEqual(["소수 의견이 있었어요"]);

    // 멤버 폰은 회의를 끝내지 못한다
    a.p.cmd({ name: "end" });
    await sleep(200);
    expect(a.errors).toEqual(["이 기기에서는 할 수 없어요"]);
    const { getDb, schema } = await import("@/server/db");
    const { eq } = await import("drizzle-orm");
    const [row] = await getDb().select({ status: schema.meetings.status }).from(schema.meetings).where(eq(schema.meetings.id, meetingId));
    expect(row.status).toBe("live");
  }, 20_000);

  it("Next가 멤버를 확인하지 않은 입장권(u 없음)은 열쇠 없이 못 들어온다", async () => {
    const { signTicket } = await import("../../services/realtime/ticket");
    const forged = signTicket({ m: meetingId, r: "member", me: "준영" }, "s");
    await expect(attach({ url: rt.url, ticket: forged }, false)).rejects.toThrow(/입장권/);
  });
});
