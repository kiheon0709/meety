// 8단계 이어받기: 두뇌가 작업자 안에 있는 회의(RT_BRAIN=local)에서 작업자 A가 죽으면, B가 저장소의 스냅샷과 그 뒤 이벤트로
// 두뇌를 되살리고(restoreMeeting, 3번 7e7cbb7) 폰이 같은 resume으로 이어 간다. 모델은 가짜.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { z } from "zod";
import { RtPhone } from "../../src/components/live/rt-client";
import type { ModelRole, StartMeetingReq, VoiceEvent } from "../../src/lib/live/contract";
import { setLlm, type CallInput, type LlmFn } from "../../src/lib/live/llm";
import { getMeeting, shutdownMeetings, TIMING } from "../../src/lib/live/meeting";
import { WATCH_SYSTEM } from "../../src/lib/live/prompts";
import { createSpace } from "../../src/lib/service";
import { localBrain, localKeyOk } from "../../services/realtime/brain-local";
import { internalHandler } from "../../services/realtime/internal";
import { startRtServer, type RtServer } from "../../services/realtime/server";
import { MemoryStore } from "../../services/realtime/store";
import { signTicket } from "../../services/realtime/ticket";
import { restoreFromStore, snapshotOf, toRestoreEvents, type MeetingSnapshot } from "../../services/realtime/takeover";
import { fakeVoice } from "./helpers";

const SECRET = "s";
const NONE = JSON.stringify({ conflict: { found: false, node_ids: [], fact_ids: [], said: "", against: "" }, agreement: { found: false, title: "", from: null, to: "", utt_ids: [] }, call: { addressed: false, want: "none", question: "" }, resolved: [] });
const fakeLlm = (async (role: ModelRole, input: CallInput<z.ZodType>) => {
  const text = input.system[0] === WATCH_SYSTEM ? NONE : "";
  const out = input.schema ? input.schema.parse(JSON.parse(text || NONE)) : text;
  return { text, out, stat: { role, model: "fake", ms: 1, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0.001 } };
}) as LlmFn;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => boolean, ms = 6000) => {
  const t = Date.now();
  while (!f()) {
    if (Date.now() - t > ms) throw new Error("시간 초과");
    await sleep(20);
  }
};

// 첫 말은 스냅샷 앞, 둘째 말은 스냅샷 뒤 (A가 기록만 하고 죽는다)
const fin = (id: number, text: string, at: number) =>
  [
    { type: "speech_start", id, t: at, recv: at },
    { type: "speech_end", id, t0: at, t1: at + 0.8, recv: at + 0.9 },
    { type: "final", id, t0: at, t1: at + 0.8, text, speaker: "기헌", recv: at + 1.0 },
  ] as (VoiceEvent & { recv: number })[];
const SCRIPT = [...fin(1, "오늘은 출시 날짜부터 정할게요", 0.1), ...fin(2, "출시는 12월 첫 주로 하죠", 1.2)];

describe("작업자가 죽어도 회의 두뇌를 이어받는다", () => {
  const store = new MemoryStore();
  const setups = new Map<string, MeetingSnapshot["setup"]>();
  let voice: Awaited<ReturnType<typeof fakeVoice>>;
  let A: RtServer;
  let B: RtServer | null = null;
  let phone: RtPhone;
  let meetingId = "";
  let token = "";
  let snapSeq = -1;
  const restored: string[] = [];
  let snapOn = true; // 첫 말 뒤 스냅샷을 멈춰서 둘째 말은 이벤트 기록으로만 남게 한다

  const opts = (workerId: string, port?: number) => ({
    port,
    workerId,
    store,
    leaseMs: 300,
    renewMs: 50,
    snapshotMs: 100,
    ticketSecret: SECRET,
    voiceUrl: voice.url,
    brain: (t: { m: string; k?: string }) => localBrain(t.m, t.k),
    authorize: (t: { m: string; k?: string }) => localKeyOk(t.m, t.k),
    internal: internalHandler("it", async (m) => {
      setups.set(m.id, m.setup);
      await store.acquire(m.id, workerId, 300);
      const s = snapshotOf(m.id, m.setup);
      if (s) await store.saveSnapshot(m.id, s, 0);
    }),
    snapshot: (id: string) => (snapOn ? snapshotOf(id, setups.get(id)) : null),
    beforeOpen: async (t: { m: string }) => {
      const setup = await restoreFromStore(store, t.m);
      if (setup) {
        setups.set(t.m, setup);
        restored.push(t.m);
      }
    },
    session: { client: { quietMs: 50 } },
  });

  beforeAll(async () => {
    setLlm(fakeLlm);
    TIMING.agent = false;
    process.env.LIVE_AUTO_PROCESS = "0";
    voice = await fakeVoice(SCRIPT, 1);
    A = await startRtServer(opts("A"));
    const sp = createSpace("takeover");
    const req: StartMeetingReq = { spaceId: sp.id, title: "이어받기", agenda: [{ title: "출시", expected: ["날짜"] }], intensity: "mid", participants: ["기헌", "준영"] };
    const r = await fetch(`http://127.0.0.1:${A.port}/internal/start`, { method: "POST", headers: { "content-type": "application/json", "x-rt-internal": "it" }, body: JSON.stringify(req) });
    ({ meetingId, controlToken: token } = await r.json());
    phone = new RtPhone({ url: A.url, ticket: signTicket({ m: meetingId, k: token, r: "host" }, SECRET), audio: false, retryMaxMs: 100, dispatch() {} });
    await phone.connect();
    phone.cmd({ name: "begin", save: false });
    // 첫 말이 두뇌에 들어가고 스냅샷이 찍힌 뒤, 둘째 말이 들어갈 때까지
    await until(() => (getMeeting(meetingId)?.utts.length ?? 0) >= 1);
    await sleep(250);
    snapOn = false;
    await sleep(150);
    snapSeq = (await store.loadSnapshot(meetingId))!.seq;
    expect(((await store.loadSnapshot(meetingId))!.snapshot as MeetingSnapshot).state.utts.length).toBe(1);
    await until(() => (getMeeting(meetingId)?.utts.length ?? 0) >= 2);
    await sleep(250); // 기록 묶음이 저장소에 닿게
    // 작업자 A가 죽는다: 연결이 끊기고 이 프로세스의 회의 두뇌도 사라진다 (다른 기계로 옮기는 것과 같게)
    await A.crash();
    shutdownMeetings();
    expect(getMeeting(meetingId)).toBeUndefined();
    B = await startRtServer(opts("B", A.port));
    await until(() => !!B!.sessions.get(meetingId), 8000);
  }, 20_000);

  afterAll(async () => {
    phone?.close();
    await B?.close();
    await voice?.close();
    setLlm(null);
    shutdownMeetings();
  });

  it("스냅샷 뒤에 들어온 말까지 되살린다", async () => {
    const snap = (await store.loadSnapshot(meetingId))!;
    expect(snap.seq).toBe(snapSeq);
    expect(snapSeq).toBeGreaterThan(0);
    const m = getMeeting(meetingId)!;
    expect(restored).toContain(meetingId);
    expect(m.utts.map((u) => u.text)).toEqual(["오늘은 출시 날짜부터 정할게요", "출시는 12월 첫 주로 하죠"]);
    expect(m.controlToken).toBe(token); // 같은 열쇠 (폰의 resume 안 입장권 열쇠가 그대로 맞다)
    expect(m.openingScheduled).toBe(true); // 여는 말을 또 하지 않는다
    // 스냅샷엔 첫 말만 있었고, 둘째 말은 스냅샷 뒤 기록(in brain:utterance)에서 되살렸다
    expect((snap.snapshot as MeetingSnapshot).state.utts.map((u) => u.text)).toEqual(["오늘은 출시 날짜부터 정할게요"]);
    expect((await store.eventsAfter(meetingId, snap.seq)).some((e) => e.type === "brain:utterance")).toBe(true);
  });

  it("비용 누계가 이어진다 (비용 상한이 처음부터 다시 세지 않게)", () => {
    const m = getMeeting(meetingId)!;
    expect(m.stats.reduce((a, s) => a + s.cost, 0)).toBeGreaterThan(0);
  });

  it("임대는 B로", async () => {
    expect((await store.owner(meetingId))?.workerId).toBe("B");
  });

  it("기록 → 되살리기 이벤트: 두뇌로 넣은 말과 두뇌가 낸 것만", () => {
    const ev = toRestoreEvents([
      { seq: 1, dir: "in", type: "brain:utterance", body: { id: 3, text: "가" } },
      { seq: 2, dir: "in", type: "brain:gap", body: { after_id: 3, ms: 300 } },
      { seq: 3, dir: "in", type: "cmd:respond", body: {} },
      { seq: 4, dir: "out", type: "agent:change_card", body: { src: "agent", ev: { type: "change_card", cardId: "c1", title: "t", to: "x", evidence: [] } } },
      { seq: 5, dir: "out", type: "voice:final", body: { src: "voice", ev: { type: "final" } } },
    ]);
    expect(ev.map((e) => `${e.dir}:${e.type}`)).toEqual(["in:utterance", "out:change_card"]);
  });
});
