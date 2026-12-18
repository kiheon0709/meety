// 운영에서 버티기 (4차): 회의 수 한도, 입장권 한 번만(작업자 여럿), 홉 지연 세기, /metrics, 한도 알림
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocket as WsClient } from "ws";
import type { BrainPort, StreamHandlers, VoiceSocket } from "../../src/components/live/client";
import { LiveClient } from "../../src/components/live/client";
import { RtPhone } from "../../src/components/live/rt-client";
import type { LiveAction } from "../../src/components/live/state";
import type { VoiceEvent } from "../../src/lib/live/contract";
import { HopWindow, MeetingHops } from "../../services/realtime/hops";
import { internalHandler } from "../../services/realtime/internal";
import { startRtServer, type RtServer } from "../../services/realtime/server";
import { MemoryStore } from "../../services/realtime/store";
import { signTicket } from "../../services/realtime/ticket";
import { fakeVoice } from "./helpers";

const SECRET = "s";
const stubBrain = (): BrainPort => ({
  async post() {
    return { ok: true, status: 200, json: async () => ({}) };
  },
  open(_q, h: StreamHandlers) {
    setTimeout(() => h.open(), 0);
    return { close() {} };
  },
});

describe("홉 지연 세기", () => {
  it("흔적에서 brain, tts, phone, reply를 재고 작업자 전체 창에도 넣는다", () => {
    const all = new HopWindow(60_000);
    const counters = { sttDown: 0, sttLimit: 0 };
    const h = new MeetingHops(all, counters);
    h.observe("voice", { type: "final", text: "미티야", id: 1 }, 1000);
    h.observe("agent", { type: "speak", actionId: "a" }, 1900);
    h.observe("tts_ready", { ms: 250 }, 2200);
    h.observe("clip_first_sent", { clip: 1 }, 2200);
    h.observe("clip_play", { clip: 1 }, 2280);
    h.observe("first_sound", { actionId: "a" }, 2300);
    h.observe("first_sound", { actionId: "b" }, 2400); // 같은 final에 두 번째 소리는 안 센다
    h.observe("voice", { type: "stt", state: "down", reason: "limit" }, 2500);
    h.observe("voice", { type: "stt", state: "down" }, 2600);
    expect(h.hops.summary()).toEqual({
      brain: { n: 1, p50: 900, p90: 900, max: 900 },
      tts: { n: 1, p50: 250, p90: 250, max: 250 },
      phone: { n: 1, p50: 80, p90: 80, max: 80 },
      reply: { n: 1, p50: 1300, p90: 1300, max: 1300 },
    });
    expect([h.sttDown, h.sttLimit]).toEqual([2, 1]);
    expect(counters).toEqual({ sttDown: 2, sttLimit: 1 });
    expect(Object.keys(all.summary(Date.now()))).toEqual(["brain", "tts", "phone", "reply"]);
    expect(all.summary(Date.now() + 120_000)).toEqual({}); // 창이 지나면 빠진다
  });
});

describe("받아쓰기 한도 알림", () => {
  it("음성 서버 stt down reason limit은 사람이 많다는 안내로", () => {
    const acts: LiveAction[] = [];
    const c = new LiveClient({ meetingId: "m", brain: "", voiceUrl: "ws://v/ws", dispatch: (a) => acts.push(a), brainPort: stubBrain(), audio: { play: () => ({ done: Promise.resolve(true), stop() {} }) } as never });
    c.onVoice({ type: "stt", state: "down", reason: "limit" } as unknown as VoiceEvent);
    c.onVoice({ type: "stt", state: "down" } as unknown as VoiceEvent);
    const texts = acts.filter((a) => a.src === "ui" && a.type === "toast").map((a) => (a as { text: string }).text);
    expect(texts[0]).toContain("사람이 많아");
    expect(texts[1]).toContain("잠깐 멎었어요");
  });
});

describe("작업자 둘, 저장소 하나 (회의 수 한도, 입장권 한 번만)", () => {
  const store = new MemoryStore();
  let voice: Awaited<ReturnType<typeof fakeVoice>>;
  let A: RtServer;
  let B: RtServer;
  const phones: RtPhone[] = [];
  const opts = (workerId: string) => ({ workerId, store, ticketSecret: SECRET, voiceUrl: voice.url, brain: stubBrain, maxMeetings: 2, renewMs: 100, leaseMs: 2000 });
  const phone = (url: string, m: string, ticket = signTicket({ m, k: "k", r: "host" }, SECRET), resume?: string) => {
    const toasts: string[] = [];
    const p = new RtPhone({ url, ticket, audio: false, dispatch: (a) => a.src === "ui" && a.type === "toast" && toasts.push(a.text) });
    if (resume) (p as unknown as { resume: string }).resume = resume;
    phones.push(p);
    return { p, toasts };
  };

  beforeAll(async () => {
    voice = await fakeVoice([{ type: "tick", t: 1, recv: 0.1 } as VoiceEvent & { recv: number }], 1);
    A = await startRtServer(opts("A"));
    B = await startRtServer(opts("B"));
  });
  afterAll(async () => {
    for (const p of phones) p.close();
    await A.close();
    await B.close();
    await voice.close();
  });

  it("한도까지는 두 작업자에 나눠 받고, 넘으면 새 회의는 '사람이 많아요'로 거절", async () => {
    await phone(A.url, "m1").p.connect();
    await phone(B.url, "m2").p.connect();
    expect(await store.activeMeetings()).toBe(2);
    const third = phone(A.url, "m3");
    await expect(third.p.connect()).rejects.toThrow(/사람이 많아요/);
    expect(third.toasts[0]).toContain("사람이 많아요");
    // 이미 열린 회의에 붙는 두 번째 폰은 막지 않는다 (같은 작업자)
    await phone(A.url, "m1").p.connect();
    const m = (await (await fetch(`http://127.0.0.1:${A.port}/metrics`)).json()) as { meetings: number; capacity: { active: number; max: number; refused: number }; rssMb: number };
    expect(m.meetings).toBe(1);
    expect(m.capacity).toEqual({ active: 2, max: 2, refused: 1 });
    expect(m.rssMb).toBeGreaterThan(0);
  });

  it("같은 입장권은 다른 작업자에서도 한 번만", async () => {
    // 한도를 비우려고 m2를 닫는다 (B의 세션)
    B.sessions.get("m2")!.close();
    await new Promise((r) => setTimeout(r, 50));
    const t = signTicket({ m: "m4", k: "k", r: "host" }, SECRET);
    await phone(B.url, "m4", t).p.connect();
    await expect(phone(A.url, "m4", t).p.connect()).rejects.toThrow(/입장권/);
  });

  it("다시 붙기(resume)는 한도에 막히지 않는다 (작업자가 죽은 회의 이어받기)", async () => {
    expect(await store.activeMeetings()).toBe(2); // m1, m4
    const first = phones.find((p) => (p as unknown as { meetingId?: string }).meetingId === "m4")!;
    const resume = (first as unknown as { resume: string }).resume;
    // B를 죽인다: m4 임대가 풀릴 때까지 기다린 뒤 다른 회의 m5가 그 자리를 먼저 차지
    await B.crash();
    await new Promise((r) => setTimeout(r, 2100));
    await phone(A.url, "m5").p.connect();
    expect(await store.activeMeetings()).toBe(2); // m1, m5
    const back = phone(A.url, "m4", undefined, resume);
    await back.p.connect(); // 한도가 찼어도 이미 있던 회의라 받는다
    expect(await store.activeMeetings()).toBe(3);
  });
});

describe("내부 시작 한도 (/internal/start, /internal/capacity)", () => {
  it("한도면 503 full, capacity는 ok false", async () => {
    const h = internalHandler("it", undefined, async () => ({ active: 2, max: 2 }));
    const http = await import("node:http");
    const srv = http.createServer(async (req, res) => void ((await h(req, res)) || res.writeHead(404).end()));
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const port = (srv.address() as { port: number }).port;
    const cap = await fetch(`http://127.0.0.1:${port}/internal/capacity`, { headers: { "x-rt-internal": "it" } });
    expect(await cap.json()).toEqual({ active: 2, max: 2, ok: false });
    const r = await fetch(`http://127.0.0.1:${port}/internal/start`, {
      method: "POST",
      headers: { "x-rt-internal": "it", "content-type": "application/json" },
      body: JSON.stringify({ spaceId: "sp", title: "t", agenda: [], intensity: "mid" }),
    });
    expect(r.status).toBe(503);
    expect(await r.json()).toMatchObject({ code: "full" });
    srv.close();
  });
});

describe("작업자가 죽으면 이어받은 작업자가 (11/10 Docker 작업자 둘에서 찾은 것)", () => {
  // 연결마다 0.1초에 final 하나 (resume이면 그 번호 다음부터)
  async function perConnVoice() {
    const http = await import("node:http");
    const { WebSocketServer } = await import("ws");
    const server = http.createServer((_q, r) => r.writeHead(200).end("{}"));
    const wss = new WebSocketServer({ server, path: "/ws" });
    wss.on("connection", (ws) => {
      let timer: ReturnType<typeof setInterval> | null = null;
      ws.on("message", (d, bin) => {
        const m = bin ? null : JSON.parse(String(d));
        if (m?.type !== "start" || timer) return;
        let id = m.resume?.id ?? 0;
        timer = setInterval(() => {
          id++;
          if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: "final", id, t0: id, t1: id + 0.5, text: `말 ${id}`, speaker: "기헌" }));
        }, 100);
      });
      ws.on("close", () => timer && clearInterval(timer));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    return { url: `ws://127.0.0.1:${(server.address() as { port: number }).port}/ws`, close: () => (wss.close(), server.close()) };
  }

  it("begin을 다시 걸어 말이 두뇌로 가고, 폰이 받은 순번 뒤부터 센다", async () => {
    const store = new MemoryStore();
    const voice = await perConnVoice();
    const posts: { worker: string; path: string; body: unknown }[] = [];
    const brain = (worker: string) => (): BrainPort => ({
      async post(path, body) {
        posts.push({ worker, path, body });
        return { ok: true, status: 200, json: async () => ({}) };
      },
      open(_q, h: StreamHandlers) {
        setTimeout(() => h.open(), 0);
        return { close() {} };
      },
    });
    const opts = (w: string) => ({ workerId: w, store, ticketSecret: SECRET, voiceUrl: voice.url, brain: brain(w), leaseMs: 300, renewMs: 100 });
    const A = await startRtServer(opts("A"));
    const B = await startRtServer(opts("B"));
    let url = A.url;
    const finals: string[] = [];
    const bSeqs: number[] = []; // B에 붙은 소켓으로 받은 순번
    const p = new RtPhone({
      url: "",
      ticket: signTicket({ m: "tk", k: "k", r: "host" }, SECRET),
      audio: false,
      retryMaxMs: 100,
      openSocket: (u) => {
        const ws = new WsClient(u || url);
        const toB = (u || url) === B.url;
        ws.on("message", (d, bin) => !bin && JSON.parse(String(d)).type === "ev" && toB && bSeqs.push(JSON.parse(String(d)).seq));
        return ws as unknown as VoiceSocket;
      },
      dispatch: (a) => a.src === "voice" && a.ev.type === "final" && finals.push(a.ev.text),
    });
    (p as unknown as { d: { url: string } }).d.url = A.url;
    await p.connect();
    p.cmd({ name: "begin", save: false });
    await new Promise((r) => setTimeout(r, 500));
    expect(posts.filter((x) => x.worker === "A" && x.path === "utterance").length).toBeGreaterThan(2);
    (p as unknown as { d: { url: string } }).d.url = B.url;
    url = B.url;
    await A.crash();
    // A가 저장소에 마지막 몇 개를 못 쓰고 죽은 것처럼: 기록을 덜어 낸다 (폰은 받았다)
    const seen = (p as unknown as { lastSeq: number }).lastSeq;
    const ev = (store as unknown as { events: Map<string, { seq: number }[]> }).events.get("tk")!;
    ev.splice(ev.length - 3, 3);
    expect(await store.maxSeq("tk")).toBeLessThan(seen);
    await new Promise((r) => setTimeout(r, 1200));
    const afterB = posts.filter((x) => x.worker === "B" && x.path === "utterance");
    expect(afterB.length).toBeGreaterThan(2); // 이어받은 작업자도 말을 두뇌로 넘긴다
    const n = finals.length;
    await new Promise((r) => setTimeout(r, 300));
    expect(finals.length).toBeGreaterThan(n);
    // 말 번호가 이어지고(0부터 다시 세지 않음) 폰이 B의 첫 이벤트들을 "다시 받은 것"으로 버리지 않는다: 빠짐도 겹침도 없다.
    // (A가 못 쓴 마지막 이벤트 3개에 든 말은 B가 모르니 그 번호부터 다시 올 수 있다 → 겹침만 허용하지 않고 빠짐만 본다)
    const ids = finals.map((f) => Number(f.split(" ")[1]));
    const uniq = [...new Set(ids)].sort((a, b) => a - b);
    expect(uniq[0]).toBe(1);
    expect(uniq.at(-1)! - uniq[0] + 1).toBe(uniq.length); // 빠진 번호 없음
    const bIds = posts.filter((x) => x.worker === "B" && x.path === "utterance").map((x) => (x.body as { id: number }).id);
    const aIds = posts.filter((x) => x.worker === "A" && x.path === "utterance").map((x) => (x.body as { id: number }).id);
    expect(Math.min(...bIds)).toBeGreaterThan(Math.max(...aIds) - 3); // B가 1부터 다시 세지 않는다
    // B가 낸 순번은 폰이 이미 받은 것(seen)보다 뒤 (같은 순번을 다시 쓰면 폰이 "다시 받은 것"으로 버린다)
    expect(bSeqs.length).toBeGreaterThan(3);
    expect(Math.min(...bSeqs)).toBeGreaterThan(seen);
    p.close();
    await B.close();
    voice.close();
  });
});

describe("speech_start를 두뇌로 (11/10 통합 A: 받아쓰기가 빠진 6초를 두뇌가 침묵으로 봄)", () => {
  const recording = () => {
    const posts: [string, unknown][] = [];
    const port: BrainPort = {
      async post(path, body) {
        posts.push([path, body]);
        return { ok: true, status: 200, json: async () => ({}) };
      },
      open(_q, h: StreamHandlers) {
        setTimeout(() => h.open(), 0);
        return { close() {} };
      },
    };
    return { posts, port };
  };

  it("옛 경로(화면 LiveClient): 회의 중 사람 speech_start는 /speech로, 미티 소리 중이나 시작 전엔 안 보냄", () => {
    const { posts, port } = recording();
    const c = new LiveClient({ meetingId: "m", brain: "", voiceUrl: "ws://v/ws", dispatch() {}, brainPort: port, audio: { play: () => ({ done: Promise.resolve(true), stop() {} }) } as never });
    c.onVoice({ type: "speech_start", id: 1, t: 0.5 });
    expect(posts).toEqual([]); // begin 전
    c.forwarding = true;
    c.onVoice({ type: "speech_start", id: 2, t: 7.4 });
    expect(posts).toEqual([["speech", { id: 2 }]]);
    (c as unknown as { ttsOn: boolean }).ttsOn = true;
    c.onVoice({ type: "speech_start", id: 3, t: 9 }); // 미티 목소리일 수 있다 (barge_in이 따로)
    expect(posts).toHaveLength(1);
  });

  it("새 경로(작업자): 폰이 begin한 회의에서 음성 서버 speech_start가 두뇌로 간다", async () => {
    const { posts, port } = recording();
    const voice = await fakeVoice([{ type: "speech_start", id: 1, t: 0.2, recv: 0.3 } as VoiceEvent & { recv: number }], 1);
    const rt = await startRtServer({ ticketSecret: SECRET, voiceUrl: voice.url, brain: () => port });
    const p = new RtPhone({ url: rt.url, ticket: signTicket({ m: "sp1", k: "k", r: "host" }, SECRET), audio: false, dispatch() {} });
    await p.connect();
    p.cmd({ name: "begin", save: false });
    await voice.done;
    expect(posts).toContainEqual(["speech", { id: 1 }]);
    p.close();
    await rt.close();
    await voice.close();
  });

  it("같은 프로세스 두뇌: /speech가 onSpeechStart까지 닿는다", async () => {
    const { createSpace } = await import("../../src/lib/service");
    const { startMeeting, getMeeting, shutdownMeetings } = await import("../../src/lib/live/meeting");
    const { localBrain } = await import("../../services/realtime/brain-local");
    const m = startMeeting({ spaceId: createSpace("sp").id, title: "말 시작", agenda: [], intensity: "mid" });
    expect(getMeeting(m.id)!.lastSpeechAt).toBe(0);
    const r = await localBrain(m.id, m.controlToken).post("speech", { id: 1 });
    expect(r.ok).toBe(true);
    expect(getMeeting(m.id)!.lastSpeechAt).toBeGreaterThan(0);
    shutdownMeetings();
  });
});
