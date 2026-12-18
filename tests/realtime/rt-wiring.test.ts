// 새 경로 배선 시험 (모델·GPU 없음): 폰(RtPhone) ─WS 하나─ 실시간 작업자(지휘 LiveClient) ─HTTP─ 가짜 두뇌
//                                                              └─내부 WS + /tts/stream─ 가짜 음성 서버(녹화된 시나리오 A 이벤트)
// 옛 경로 wiring.test.ts와 같은 녹화로, 같은 일이 서버 안에서 일어나는지 본다.
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { VoiceEvent } from "../../src/lib/live/contract";
import { fetchStream, httpBrain } from "../../src/components/live/client";
import { RtPhone } from "../../src/components/live/rt-client";
import { initState, reduce, type LiveAction, type LiveState } from "../../src/components/live/state";
import { startRtServer, type RtServer } from "../../services/realtime/server";
import { signTicket } from "../../services/realtime/ticket";
import { startFakeBrain } from "../e2e/fake-brain";
import { fakePlayer, fakeVoice } from "./helpers";

const SCALE = 0.1;
const SECRET = "test-secret";
const VTOKEN = "voice-key";
const recorded = fs
  .readFileSync(path.join(__dirname, "..", "e2e", "fixtures", "A-voice-events.jsonl"), "utf8")
  .trim()
  .split("\n")
  .map((l) => JSON.parse(l) as VoiceEvent & { recv: number });
const OWN_ECHO = { type: "final", id: 90, t0: 22.0, t1: 22.4, text: "잠깐만요 10월 10일 회의에서 입구는 웹 중심으로", echo: true, recv: 22.45 } as const;

describe("새 경로 배선 (폰 ─ 작업자 ─ 가짜 두뇌, 가짜 음성 서버)", () => {
  let brain: Awaited<ReturnType<typeof startFakeBrain>>;
  let voice: Awaited<ReturnType<typeof fakeVoice>>;
  let rt: RtServer;
  let state: LiveState = initState("high");
  let viewerState: LiveState = initState("high");
  const clips: { rate: number; bytes: number; stopped: boolean }[] = [];
  const trace: { kind: string; data: unknown }[] = [];
  let host: RtPhone;
  let viewer: RtPhone;
  let meetingId = "";
  let controlToken = "";

  beforeAll(async () => {
    brain = await startFakeBrain();
    voice = await fakeVoice([...recorded, OWN_ECHO], SCALE);
    rt = await startRtServer({
      ticketSecret: SECRET,
      voiceUrl: voice.url,
      voiceToken: VTOKEN,
      brain: (t) => httpBrain({ brain: brain.url, meetingId: t.m, token: t.k, openStream: fetchStream(fetch) }),
      session: { client: { quietMs: 300 * SCALE, minLeadMs: 0 }, audio: { tailMs: 200 }, endGraceMs: 500 },
      trace: (kind, data) => trace.push({ kind, data }),
    });
    const r = await fetch(`${brain.url}/api/live/start`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ spaceId: "sp", title: "회의 4", agenda: [], intensity: "high", participants: ["기헌", "준영", "태은", "지호"] }),
    });
    ({ meetingId, controlToken } = await r.json());
    const ticket = signTicket({ m: meetingId, k: controlToken, r: "host", p: ["기헌", "준영", "태은", "지호"] }, SECRET);
    host = new RtPhone({ url: rt.url, ticket, audio: true, dispatch: (a: LiveAction) => (state = reduce(state, a)), player: fakePlayer(clips) });
    await host.connect();
    viewer = new RtPhone({ url: rt.url, ticket: signTicket({ m: meetingId, k: controlToken, r: "viewer", me: "지호" }, SECRET), audio: false, dispatch: (a) => (viewerState = reduce(viewerState, a)) });
    await viewer.connect();
    host.sendPcm(new Uint8Array(2048)); // 마이크 한 조각 (작업자가 음성 서버로 넘긴다)
    host.cmd({ name: "begin", save: false });
    viewer.sendPcm(new Uint8Array(2048)); // 보기 전용 폰 소리는 버린다
    await voice.done;
    const hand = state.hands.find((h) => h.status === "pending");
    if (hand) host.cmd({ name: "respond", actionId: hand.actionId, accept: true });
    await new Promise((r) => setTimeout(r, 800));
    host.cmd({ name: "end" });
    await new Promise((r) => setTimeout(r, 600));
  }, 30_000);

  afterAll(async () => {
    host?.close();
    viewer?.close();
    await rt?.close();
    await voice?.close();
    await brain?.close();
  });

  const posts = (p: string) => brain.calls.filter((c) => c.path.endsWith(`/${p}`));

  it("작업자가 음성 서버에 내부 열쇠와 회의 이름을 붙여 붙고, 호스트 폰 소리만 넘긴다", () => {
    expect(voice.got.wsToken).toBe(VTOKEN);
    expect(voice.got.ws[0]).toEqual({ type: "start", prompt: "기헌, 준영, 태은, 지호", save: false, meeting: meetingId });
    expect(voice.got.pcmBytes).toBe(2048);
  });

  it("final은 모두 utterance로, gap은 gap으로 두뇌에 (회의 열쇠 붙여서)", () => {
    const finals = recorded.filter((e) => e.type === "final");
    expect(posts("utterance").map((c) => (c.body as { id: number }).id)).toEqual(finals.map((f) => (f as { id: number }).id));
    expect(posts("gap").length).toBe(recorded.filter((e) => e.type === "gap").length);
    expect(brain.calls.filter((c) => c.path.startsWith(`/api/live/${meetingId}/`)).every((c) => c.token === controlToken)).toBe(true);
    // 미티 자기 목소리 에코(90)는 안 넘김
    expect(posts("utterance").some((c) => (c.body as { id: number }).id === 90)).toBe(false);
  });

  it("prepare면 서버가 미리 굽고, speak면 /tts/stream으로 받아 폰에 흘린다 (열쇠, 회의 이름)", () => {
    const pre = voice.got.http.find((h) => h.path === "/tts/prefetch");
    expect(pre?.token).toBe(VTOKEN);
    const tts = voice.got.http.filter((h) => h.path === "/tts/stream");
    expect(tts.length).toBeGreaterThanOrEqual(2);
    expect(tts[0]).toMatchObject({ token: VTOKEN, body: { text: expect.stringContaining("10월 10일"), session: meetingId } });
    expect(voice.got.http.findIndex((h) => h.path === "/tts/prefetch")).toBeLessThan(voice.got.http.findIndex((h) => h.path === "/tts/stream"));
    // 소리는 호스트 폰으로 (24kHz, 받은 만큼)
    expect(clips.length).toBeGreaterThanOrEqual(2);
    expect(clips.every((c) => c.rate === 24000)).toBe(true);
    expect(clips.some((c) => c.bytes === 12000)).toBe(true);
  });

  it("폰이 틀기 시작하면 tts on(읽는 문장), 끝나거나 끊기면 off", () => {
    const tts = voice.got.ws.filter((m) => (m as { type: string }).type === "tts") as { on: boolean; text?: string }[];
    expect(tts[0]).toMatchObject({ on: true, text: expect.stringContaining("10월 10일") });
    expect(tts.at(-1)).toEqual({ type: "tts", on: false });
    // 폰의 play 알림(start, end)으로 풀렸다: 길이로 대신 푼 적 없음
    expect(trace.filter((t) => t.kind === "play_ack_timeout" || t.kind === "play_end_timeout")).toEqual([]);
    expect(trace.filter((t) => t.kind === "clip_first_sent").length).toBe(clips.length);
  });

  it("barge_in이 오면 폰 소리를 끊고(flush) 두뇌에 /barge", () => {
    expect(clips.some((c) => c.stopped)).toBe(true);
    const barge = posts("barge").find((c) => (c.body as { id: number }).id === 4)?.body as { playedMs?: number };
    expect(barge).toMatchObject({ id: 4, playedMs: expect.any(Number) });
    expect(state.said.some((s) => s.status === "cut")).toBe(true);
  });

  it("화면 상태: 강도 하, 바뀐 것 카드, 손든 것 수락, 회의 끝 sessionId", () => {
    expect(state.intensity).toBe("low");
    expect(state.cards.map((c) => c.title)).toEqual(["시연 영상 구성", "디스코드 연동 범위"]);
    expect(posts("respond")[0]?.body).toMatchObject({ accept: true });
    expect(state.phase).toBe("ended");
    expect(state.sessionId).toBe("se_fake");
  });

  it("보기 전용 폰도 같은 화면 이벤트를 받지만 소리는 안 받고 명령은 못 한다", () => {
    expect(viewerState.cards.map((c) => c.title)).toEqual(["시연 영상 구성", "디스코드 연동 범위"]);
    expect(viewerState.phase).toBe("ended");
  });
});

describe("입장권과 다시 붙기", () => {
  let rt: RtServer;
  beforeAll(async () => {
    const brain = { post: async () => ({ ok: true, status: 200, json: async () => ({}) }), open: () => ({ close() {} }) };
    rt = await startRtServer({
      ticketSecret: SECRET,
      voiceUrl: "ws://127.0.0.1:9/ws", // 음성 서버 없음 (다시 붙으려 할 뿐)
      brain: () => brain,
      session: { client: { openVoice: () => ({ readyState: 0, binaryType: "", send() {}, close() {}, onopen: null, onmessage: null, onerror: null, onclose: null }) } },
    });
  });
  afterAll(() => rt.close());

  it("서명이 틀리거나 지난 입장권, 두 번 쓴 입장권은 거절", async () => {
    const bad = new RtPhone({ url: rt.url, ticket: signTicket({ m: "x", r: "host" }, "other"), audio: false, dispatch() {} });
    await expect(bad.connect()).rejects.toThrow(/입장권/);
    const old = new RtPhone({ url: rt.url, ticket: signTicket({ m: "x", r: "host", exp: Date.now() - 1 }, SECRET), audio: false, dispatch() {} });
    await expect(old.connect()).rejects.toThrow(/입장권/);
    const t = signTicket({ m: "x", r: "host" }, SECRET);
    const a = new RtPhone({ url: rt.url, ticket: t, audio: false, dispatch() {} });
    await a.connect();
    const b = new RtPhone({ url: rt.url, ticket: t, audio: false, dispatch() {} });
    await expect(b.connect()).rejects.toThrow(/입장권/);
    a.close();
    bad.close();
    old.close();
    b.close();
  });

  it("끊겼다 다시 붙으면 놓친 이벤트만 다시 받고, 사설은 받는 사람에게만", async () => {
    const got: LiveAction[] = [];
    let sock: { close(): void } | null = null;
    const p = new RtPhone({
      url: rt.url,
      ticket: signTicket({ m: "y", r: "member", me: "지호" }, SECRET),
      audio: false,
      dispatch: (a) => got.push(a),
      retryMaxMs: 50,
      openSocket: (u) => {
        const w = new WebSocket(u) as unknown as { close(): void };
        sock = w;
        return w as never;
      },
    });
    await p.connect();
    const s = rt.sessions.get("y")!;
    s.emit({ src: "agent", ev: { type: "status", state: "ok", message: "1" } });
    await new Promise((r) => setTimeout(r, 50));
    sock!.close(); // 망이 끊김
    await new Promise((r) => setTimeout(r, 20));
    s.emit({ src: "agent", ev: { type: "status", state: "ok", message: "2" } });
    s.emit({ src: "agent", ev: { type: "private", actionId: "p1", to: "지호", kind: "quiet_member", text: "지호 몫", evidence: [] } });
    s.emit({ src: "agent", ev: { type: "private", actionId: "p2", to: "태은", kind: "quiet_member", text: "태은 몫", evidence: [] } });
    await new Promise((r) => setTimeout(r, 300));
    const msgs = got.filter((a) => a.src === "agent").map((a) => (a.src === "agent" && "message" in a.ev ? a.ev.message : a.src === "agent" && a.ev.type === "private" ? a.ev.actionId : ""));
    expect(msgs).toEqual(["1", "2", "p1"]);
    p.close();
  });

  it("끝난 회의에 새 입장권으로 붙으면 거절 (닫히기 전 몇 초)", async () => {
    const a = new RtPhone({ url: rt.url, ticket: signTicket({ m: "done-1", r: "host" }, SECRET), audio: false, dispatch() {} });
    await a.connect();
    rt.sessions.get("done-1")!.emit({ src: "ui", type: "ended" });
    const b = new RtPhone({ url: rt.url, ticket: signTicket({ m: "done-1", r: "host" }, SECRET), audio: false, dispatch() {} });
    await expect(b.connect()).rejects.toThrow(/끝났어요/);
    a.close();
    b.close();
  });

  it("보기 전용 폰은 명령을 못 하고 소리를 못 올린다", async () => {
    const p = new RtPhone({ url: rt.url, ticket: signTicket({ m: "z", r: "viewer" }, SECRET), audio: false, dispatch() {} });
    await p.connect();
    const s = rt.sessions.get("z")!;
    let pcm = 0;
    const orig = s.client.sendPcm.bind(s.client);
    s.client.sendPcm = (b) => ((pcm += b.byteLength), orig(b));
    let ended = false;
    s.client.end = async () => ((ended = true), {});
    p.sendPcm(new Uint8Array(100));
    p.cmd({ name: "end" });
    await new Promise((r) => setTimeout(r, 100));
    expect(pcm).toBe(0);
    expect(ended).toBe(false);
    p.close();
  });
});
