// 사건 기록을 어디에 저장하나 (target.md 6절 "저장 자리는 0단계에서 정한다"). 세 시험으로 자리 넷을 견준다.
//   (a) 기록 사건이 폰이나 어느 화면으로도 안 간다 (outAfter와, 폰으로 가는 다른 읽기 길)
//   (b) 이어받은 뒤 다이얼, 조절 값, 오래 남는 상태가 살아 있던 회의와 같다 (저장 켬과 끔 모두)
//   (c) 부름 첫 소리 시각은 tests/live/trail-store.test.ts가 본다 (저장이 멈추거나 던지거나 느려도 20ms 안)
// 여기에 "저장한 것을 잃지 않는다"를 하나 더 본다 (같은 열쇠가 부딪혀 조용히 버려지는지).
//
// 자리 넷
//   A  live_events, dir="out", seq는 기록 seq
//   B2 live_events, 새 dir="trail", seq는 회의의 마지막 순번 뒤 (지금 순번과 안 부딪히게)
//   B3 live_events, 새 dir="trail", seq는 음수 (-기록 seq)
//   C  회의마다 파일 (src/lib/live/trail-store.ts, 고른 것)
//
// 먼저 진짜 작업자 둘(A가 죽고 B가 이어받음)과 가짜 음성, 가짜 모델로 회의 하나를 저장 끔과 파일 저장 켬으로 돌린다.
// 그다음 끔 판이 남긴 live_events 줄에 자리마다 기록 줄을 더해, 같은 읽기 함수(outAfter, maxSeq, firstOf, eventsAfter, restoreFromStore)가
// 무엇을 돌려주는지 끔 판과 견준다. 줄 순서(기록 줄이 먼저 닿음, 나중에 닿음)를 둘 다 본다.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { z } from "zod";
import type { LiveAction } from "../../src/components/live/state";
import { RtPhone } from "../../src/components/live/rt-client";
import type { ModelRole, StartMeetingReq, VoiceEvent } from "../../src/lib/live/contract";
import { setLlm, type CallInput, type LlmFn } from "../../src/lib/live/llm";
import { durableState, getMeeting, onUtterance, shutdownMeetings, TIMING, type DurableState } from "../../src/lib/live/meeting";
import { WATCH_SYSTEM } from "../../src/lib/live/prompts";
import { setTrailSink, TRAIL, trailOf, type TrailEvent } from "../../src/lib/live/trail";
import { createTrailStore, readTrail } from "../../src/lib/live/trail-store";
import { createSpace } from "../../src/lib/service";
import { localBrain, localKeyOk } from "../../services/realtime/brain-local";
import { internalHandler } from "../../services/realtime/internal";
import { startRtServer, type RtServer } from "../../services/realtime/server";
import { MemoryStore, type StoredEvent } from "../../services/realtime/store";
import { signTicket } from "../../services/realtime/ticket";
import { restoreFromStore, snapshotOf, type MeetingSnapshot } from "../../services/realtime/takeover";
import { fakeVoice } from "../realtime/helpers";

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
const fin = (id: number, text: string, at: number) =>
  [
    { type: "speech_start", id, t: at, recv: at },
    { type: "speech_end", id, t0: at, t1: at + 0.8, recv: at + 0.9 },
    { type: "final", id, t0: at, t1: at + 0.8, text, speaker: "기헌", recv: at + 1.0 },
  ] as (VoiceEvent & { recv: number })[];
// 첫 말은 스냅샷 앞, 둘째 말과 다이얼, 역할 끄기는 스냅샷 뒤 (기록으로만 남는다)
const SCRIPT = [...fin(1, "오늘은 출시 날짜부터 정할게요", 0.1), ...fin(2, "출시는 12월 첫 주로 하죠", 1.4)];

// 조절 값과 오래 남는 상태 가운데 이어받기가 지켜야 하는 것 (시각처럼 판마다 다른 값은 뺀다)
function durable(s: DurableState) {
  return {
    id: s.id,
    controlToken: s.controlToken,
    intensity: s.intensity,
    participation: s.participation,
    rolesOverride: s.rolesOverride ?? {},
    quietAsked: s.quietAsked,
    solo: s.solo,
    speakersSeen: [...s.speakersSeen].sort(),
    utts: s.utts.map((u) => ({ id: u.id, text: u.text, speaker: u.speaker })),
    cards: s.cards.map((c) => ({ id: c.cardId, title: c.title, to: c.to })),
    flagged: [...s.flagged].sort(),
    spoken: s.spoken.map((x) => x.text),
    hands: (s.hands ?? []).map((h) => h.actionId),
    acts: s.acts.map((a) => a.ev.type),
    summary: s.summary,
  };
}

interface Run {
  meetingId: string;
  living: ReturnType<typeof durable>;
  restored: ReturnType<typeof durable>;
  livingTrail: readonly TrailEvent[];
  restoredTrail: readonly TrailEvent[];
  rows: StoredEvent[];
  snap: { snapshot: unknown; seq: number };
  seq0B: number; // 작업자 B가 회의를 열 때 센 순번 (폰이 보는 다음 순번의 바탕)
  maxSeqAtCrash: number;
  got: LiveAction[];
  storeStats?: ReturnType<ReturnType<typeof createTrailStore>["stats"]>;
}

async function runTakeover(dir?: string): Promise<Run> {
  const store = new MemoryStore();
  const setups = new Map<string, MeetingSnapshot["setup"]>();
  const traces: { worker: string; kind: string; data: unknown }[] = [];
  const voice = await fakeVoice(SCRIPT, 1);
  let snapOn = true;
  const ts = dir ? createTrailStore({ dir, limits: { flushMs: 20 } }) : undefined;
  setTrailSink(ts?.sink);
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
      if (setup) setups.set(t.m, setup);
    },
    session: { client: { quietMs: 50 } },
    trace: (kind: string, data?: unknown) => traces.push({ worker: workerId, kind, data }),
  });
  const A = await startRtServer(opts("A"));
  let B: RtServer | null = null;
  let phone: RtPhone | null = null;
  try {
    const req: StartMeetingReq = { spaceId: createSpace("trail-store-place").id, title: "저장 자리", agenda: [{ title: "출시", expected: ["날짜"] }], intensity: "mid", participants: ["기헌", "준영"] };
    const r = await fetch(`http://127.0.0.1:${A.port}/internal/start`, { method: "POST", headers: { "content-type": "application/json", "x-rt-internal": "it" }, body: JSON.stringify(req) });
    const { meetingId, controlToken } = (await r.json()) as { meetingId: string; controlToken: string };
    const got: LiveAction[] = [];
    phone = new RtPhone({ url: A.url, ticket: signTicket({ m: meetingId, k: controlToken, r: "host" }, SECRET), audio: false, retryMaxMs: 100, dispatch: (a) => got.push(a) });
    await phone.connect();
    phone.cmd({ name: "begin", save: false });
    await until(() => (getMeeting(meetingId)?.utts.length ?? 0) >= 1);
    await sleep(250); // 첫 말이 든 스냅샷
    snapOn = false;
    await sleep(150);
    // 스냅샷 뒤의 조절: 다이얼과 역할 끄기 (이어받을 때 기록에서 되살려야 한다)
    phone.cmd({ name: "participation", value: 3, intensity: "low" });
    phone.cmd({ name: "roles", roles: { suggest: false }, intensity: "low" });
    await until(() => {
      const m = getMeeting(meetingId);
      return !!m && m.utts.length >= 2 && m.participation === 3 && m.rolesOverride?.suggest === false;
    });
    await sleep(300); // 기록 묶음(EventWriter 200ms)이 저장소에 닿게
    const lm = getMeeting(meetingId)!;
    const living = durable(JSON.parse(JSON.stringify(durableState(lm))));
    const livingTrail = trailOf(lm).events;
    await ts?.flush();
    const maxSeqAtCrash = await store.maxSeq(meetingId);
    await A.crash();
    shutdownMeetings();
    B = await startRtServer(opts("B", A.port));
    await until(() => !!B!.sessions.get(meetingId), 8000);
    await until(() => !!getMeeting(meetingId), 8000);
    const rm = getMeeting(meetingId)!;
    const restored = durable(JSON.parse(JSON.stringify(durableState(rm))));
    // 이어받은 회의에 말 하나: 새 회의 객체라 기록 seq가 1부터 다시 선다 (저장 자리에서 부딪히는지 보려고)
    onUtterance(rm, { id: 3, t0: 3, t1: 4, text: "그럼 날짜는 그렇게 갈게요", speaker: "준영" });
    await sleep(100);
    const restoredTrail = trailOf(rm).events;
    await ts?.flush();
    await sleep(200); // 다시 붙은 폰이 backlog를 받게
    const open = traces.find((t) => t.worker === "B" && t.kind === "session_open" && (t.data as { meeting?: string }).meeting === meetingId);
    return {
      meetingId,
      living,
      restored,
      livingTrail,
      restoredTrail,
      rows: await store.eventsAfter(meetingId, -Infinity),
      snap: (await store.loadSnapshot(meetingId))!,
      seq0B: (open?.data as { seq0: number }).seq0,
      maxSeqAtCrash,
      got,
      storeStats: ts?.stats(),
    };
  } finally {
    phone?.close();
    await B?.close();
    await voice.close();
    shutdownMeetings();
    setTrailSink(undefined);
    ts?.stop();
  }
}

const trailLike = (x: unknown) => {
  const o = x as Record<string, unknown> | null;
  return !!o && typeof o === "object" && ("scope" in o || "grade" in o || o.kind === "verdict" || o.kind === "step" || o.kind === "floor" || "w" in o);
};

let tmp: string;
let off: Run;
let on: Run;
beforeAll(async () => {
  setLlm(fakeLlm);
  TIMING.agent = false;
  process.env.LIVE_AUTO_PROCESS = "0";
  TRAIL.on = true;
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "trail-place-"));
  off = await runTakeover();
  on = await runTakeover(tmp);
}, 60_000);
afterAll(() => {
  TRAIL.on = process.env.MEETY_TRAIL === "on";
  setLlm(null);
  shutdownMeetings();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("진짜 작업자 둘로 이어받기: 파일 저장 켬과 끔", () => {
  it("끔과 켬 모두 이어받은 회의의 다이얼, 역할 끄기, 오래 남는 상태가 살아 있던 회의와 같다 (b)", () => {
    for (const r of [off, on]) {
      expect(r.living.participation).toBe(3);
      expect(r.living.rolesOverride).toMatchObject({ suggest: false });
      expect(r.restored).toEqual(r.living);
      expect(r.livingTrail.length).toBeGreaterThan(0); // 기록이 실제로 돌았다
    }
    // 판마다 회의 id와 열쇠는 새로 뽑는다. 그 둘을 빼면 켬과 끔이 같다
    const strip = (d: ReturnType<typeof durable>) => ({ ...d, id: "", controlToken: "" });
    expect(strip(on.restored)).toEqual(strip(off.restored));
  });

  it("켬: live_events에는 in과 out 줄만 있고 기록 사건 꼴의 줄이 없다. 이어받는 작업자의 순번은 저장소 순번 그대로 (a, b)", () => {
    for (const r of [off, on]) {
      expect(new Set(r.rows.map((x) => x.dir))).toEqual(new Set(["in", "out"]));
      expect(r.rows.filter((x) => trailLike(x.body)).length).toBe(0);
      expect(r.seq0B).toBeGreaterThanOrEqual(r.maxSeqAtCrash);
    }
  });

  it("켬: 폰이 받은 것(다시 붙어 받은 backlog 포함)에 기록 사건이 없다 (a)", () => {
    for (const r of [off, on]) {
      expect(r.got.length).toBeGreaterThan(0);
      for (const a of r.got) {
        expect(trailLike(a)).toBe(false);
        expect(trailLike((a as { ev?: unknown }).ev)).toBe(false);
      }
    }
    // 폰이 다시 붙어 "다시 연결됐어요"를 받았다 (backlog 길을 실제로 지났다)
    expect(on.got.some((a) => a.src === "ui" && a.type === "toast" && a.text === "다시 연결됐어요")).toBe(true);
  });

  it("켬: 기록은 새 자리(파일)에만 있고, 이어받기 앞뒤 기록이 하나도 안 빠졌다", async () => {
    const team = await readTrail(tmp, on.meetingId, "team");
    const writers = [...new Set(team.map((e) => e.w))];
    expect(writers.length).toBe(1); // 한 프로세스 안 시험이라 쓰는 손잡이는 하나
    const n = on.livingTrail.filter((e) => e.scope === "team").length + on.restoredTrail.filter((e) => e.scope === "team").length;
    expect(team.length).toBe(n);
    // 이어받은 회의의 seq가 1부터 다시 서도 줄이 겹쳐 버려지지 않는다 (같은 seq가 두 번)
    expect(team.filter((e) => e.seq === 1).length).toBe(2);
    expect(on.storeStats).toMatchObject({ errors: 0, lost: 0, dropped: { noMeeting: 0, events: 0, bytes: 0, pending: 0, stopped: 0 } });
    const files = fs.readdirSync(path.join(tmp, on.meetingId));
    expect(files).toContain("team.jsonl");
  });
});

// ── 자리 넷 견주기 (저장소 읽기 함수만, 같은 줄로) ─────────────────────
type Place = "A" | "B2" | "B3";
// 기록 줄은 세대마다(살아 있던 회의, 이어받은 회의) 따로 닿는다. 세대 하나가 묶음 하나
function rowsFor(place: Place, gens: (readonly TrailEvent[])[], maxSeq: number): StoredEvent[][] {
  return gens.map((g) =>
    g.map((e): StoredEvent => {
      const body = { ...e };
      if (place === "A") return { seq: e.seq, dir: "out", type: `trail:${e.kind}`, body };
      if (place === "B2") return { seq: maxSeq + e.seq, dir: "trail" as "in", type: `trail:${e.kind}`, body };
      return { seq: -e.seq, dir: "trail" as "in", type: `trail:${e.kind}`, body };
    }),
  );
}

async function storeOf(run: Run, extra: StoredEvent[][], extraFirst: boolean) {
  const s = new MemoryStore();
  if (extraFirst) for (const b of extra) await s.append(run.meetingId, b);
  await s.append(run.meetingId, run.rows);
  if (!extraFirst) for (const b of extra) await s.append(run.meetingId, b);
  await s.saveSnapshot(run.meetingId, run.snap.snapshot, run.snap.seq);
  return s;
}

async function restoredFrom(s: MemoryStore, id: string) {
  shutdownMeetings();
  await restoreFromStore(s, id);
  const m = getMeeting(id)!;
  const d = durable(JSON.parse(JSON.stringify(durableState(m))));
  shutdownMeetings();
  return d;
}

interface Verdict {
  a: boolean; // 폰으로 가는 읽기(outAfter, 어느 lastSeq에서든)에 기록 줄이 없다
  b: boolean; // 이어받기가 읽는 것(maxSeq, firstOf, 되살린 상태, backlog)이 끔과 같다
  keep: boolean; // 회의 줄과 기록 줄이 모두 남았다
}
async function judge(run: Run, extra: StoredEvent[][], extraFirst: boolean): Promise<Verdict> {
  const id = run.meetingId;
  const base = await storeOf(run, [], false);
  const s = await storeOf(run, extra, extraFirst);
  const top = Math.max(await base.maxSeq(id), await s.maxSeq(id));
  let a = true;
  let backlogSame = true;
  for (let k = 0; k <= top; k++) {
    const got = await s.outAfter(id, k);
    if (got.some((x) => trailLike(x.a))) a = false;
    if (JSON.stringify(got) !== JSON.stringify(await base.outAfter(id, k))) backlogSame = false;
  }
  const b =
    backlogSame &&
    (await s.maxSeq(id)) === (await base.maxSeq(id)) &&
    JSON.stringify(await s.firstOf(id, "cmd:begin")) === JSON.stringify(await base.firstOf(id, "cmd:begin")) &&
    JSON.stringify(await restoredFrom(s, id)) === JSON.stringify(await restoredFrom(base, id));
  const all = await s.eventsAfter(id, -Infinity);
  const realKept = run.rows.every((r) => all.some((x) => x.seq === r.seq && x.type === r.type && JSON.stringify(x.body) === JSON.stringify(r.body)));
  const extraKept = extra.flat().every((r) => all.some((x) => x.seq === r.seq && x.type === r.type && JSON.stringify(x.body) === JSON.stringify(r.body)));
  return { a, b, keep: realKept && extraKept };
}

describe("자리 넷 견주기: 같은 회의 줄에 자리마다 기록 줄을 더해 읽기 함수가 무엇을 돌려주나", () => {
  const verdicts: Record<string, { first: Verdict; last: Verdict }> = {};
  beforeAll(async () => {
    const gens = [off.livingTrail, off.restoredTrail];
    expect(off.livingTrail.length).toBeGreaterThan(0);
    expect(off.restoredTrail[0]?.seq).toBe(1); // 이어받은 회의의 기록 seq는 1부터 다시
    const maxSeq = Math.max(...off.rows.map((r) => r.seq));
    for (const p of ["A", "B2", "B3"] as const) {
      const extra = rowsFor(p, gens, maxSeq);
      verdicts[p] = { first: await judge(off, extra, true), last: await judge(off, extra, false) };
    }
  }, 60_000);

  it("A (dir=out): 기록 줄이 먼저 닿으면 다시 붙는 폰의 backlog로 나간다. 어느 쪽이든 줄이 부딪혀 버려진다", () => {
    expect(verdicts.A.first.a).toBe(false);
    expect(verdicts.A.first.b).toBe(false);
    expect(verdicts.A.first.keep).toBe(false);
    expect(verdicts.A.last.keep).toBe(false);
  });

  it("B2 (새 dir, 마지막 순번 뒤): 폰으로는 안 가지만 maxSeq가 올라 이어받는 작업자의 순번이 바뀐다", () => {
    for (const v of [verdicts.B2.first, verdicts.B2.last]) {
      expect(v.a).toBe(true);
      expect(v.b).toBe(false);
    }
  });

  it("B3 (새 dir, 음수 seq): (a)와 (b)는 지나지만, 이어받은 회의의 seq가 다시 1부터라 앞 작업자의 기록 줄과 부딪혀 버려진다", () => {
    for (const v of [verdicts.B3.first, verdicts.B3.last]) {
      expect(v.a).toBe(true);
      expect(v.b).toBe(true);
      expect(v.keep).toBe(false);
    }
  });

  it("C (회의마다 파일): live_events를 안 건드려 (a)와 (b)가 끔과 같고, 줄을 잃지 않는다 (위 진짜 작업자 판)", async () => {
    // 파일 저장은 저장소에 아무 줄도 더하지 않으니 끔 판의 줄 그대로를 읽는다
    const v = await judge(off, [], false);
    expect(v).toEqual({ a: true, b: true, keep: true });
  });
});
