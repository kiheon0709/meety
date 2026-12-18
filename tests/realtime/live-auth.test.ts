// LIVE_AUTH=v1: 회의 시작이 5번 계정(Better Auth), 팀 멤버, 한도, 회의 비용 상한을 본다. 작업자 세션이 닫히면 사용량 고리를 부른다
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call, pgReady, resetDb, signUp } from "../backend/pg";
import { setLlm, type LlmFn } from "../../src/lib/live/llm";
import { getMeeting, shutdownMeetings } from "../../src/lib/live/meeting";
import { startRtServer } from "../../services/realtime/server";
import { MemoryStore } from "../../services/realtime/store";
import { signTicket } from "../../services/realtime/ticket";

const fake = (async (role: string) => ({ text: "", out: "", stat: { role, model: "fake", ms: 1, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 } })) as unknown as LlmFn;

describe.skipIf(!pgReady)("회의 시작 LIVE_AUTH=v1", () => {
  let owner = "";
  let other = "";
  let teamId = "";
  beforeAll(async () => {
    process.env.LIVE_AUTH = "v1";
    process.env.LIVE_AUTO_PROCESS = "0";
    setLlm(fake);
    await resetDb();
    owner = (await signUp("rt-owner@example.com")).cookie;
    other = (await signUp("rt-other@example.com")).cookie;
    const teams = await import("../../src/app/api/v1/teams/route");
    const t = await call(teams.POST, { cookie: owner, body: { name: "실시간 팀" } });
    expect(t.status).toBe(201);
    teamId = t.json.id;
  });
  afterAll(() => {
    delete process.env.LIVE_AUTH;
    setLlm(null);
    shutdownMeetings();
  });

  const start = async (cookie?: string) => {
    const r = await import("../../src/app/api/live/start/route");
    return call(r.POST, { cookie, body: { spaceId: teamId, title: "v1 회의", agenda: [], intensity: "mid" } });
  };

  it("로그인 없으면 401, 다른 팀 사람은 404", async () => {
    expect((await start()).status).toBe(401);
    expect((await start(other)).status).toBe(404);
  });

  it("팀 멤버면 열리고, 회의 비용 상한은 팀 한도(기본 $1)", async () => {
    const r = await start(owner);
    expect(r.status).toBe(200);
    expect(getMeeting(r.json.meetingId)?.budgetUsd).toBe(1);
  });
});

describe("세션이 닫히면 사용량 고리", () => {
  it("넘긴 소리 길이와 회의 끝 여부", async () => {
    const closed: { meetingId: string; teamId?: string; sttSeconds: number; ended: boolean }[] = [];
    const brain = { post: async () => ({ ok: true, status: 200, json: async () => ({}) }), open: () => ({ close() {} }) };
    const rt = await startRtServer({
      store: new MemoryStore(),
      ticketSecret: "s",
      voiceUrl: "ws://127.0.0.1:9/ws",
      brain: () => brain,
      onMeetingClosed: (c) => closed.push(c),
      session: { endGraceMs: 50, client: { openVoice: () => ({ readyState: 1, binaryType: "", send() {}, close() {}, onopen: null, onmessage: null, onerror: null, onclose: null }) } },
    });
    const ws = new WebSocket(rt.url);
    await new Promise((r) => (ws.onopen = r));
    const ready = new Promise((r) => (ws.onmessage = (m) => JSON.parse(String(m.data)).type === "ready" && r(null)));
    ws.send(JSON.stringify({ type: "hello", ticket: signTicket({ m: "u1", r: "host", t: "team-x" }, "s") }));
    await ready;
    ws.send(new Uint8Array(32000)); // 1초
    await new Promise((r) => setTimeout(r, 50));
    rt.sessions.get("u1")!.emit({ src: "ui", type: "ended" });
    await new Promise((r) => setTimeout(r, 200));
    expect(closed).toEqual([{ meetingId: "u1", teamId: "team-x", sttSeconds: 1, ended: true, hops: {}, sttDown: 0, sttLimit: 0 }]);
    ws.close();
    await rt.close();
  });
});
