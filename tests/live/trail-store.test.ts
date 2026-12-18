// 사건 기록 저장 (src/lib/live/trail-store.ts, target.md 6절과 10절 S0).
// 스위치, 범위마다 파일 가르기(사설이 team 읽기로 안 샘), 크기 상한과 넘친 수, 실패를 세고 조용함,
// (c) 저장이 멈추거나 던지거나 느려도 부름 첫 소리가 20ms 안, 저장을 켜도 golden이 글자 그대로,
// 작업자 배선(스위치를 켤 때만 단다), 이 모듈을 가져오는 곳이 작업자 배선 하나뿐인지를 본다.
// 잠깐 실패한 줄은 회의 상한에서 되돌린다. 쓰기 실패 알림은 처음 한 번과 1분에 한 번, 수와 오류 코드만.
// 작업자는 센 수를 /metrics의 trailStore 칸으로 꺼내고, 내릴 때 남은 줄을 마저 쓴다 (디스크가 멈춰도 closeMs만 기다린다).
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { append, fire, hold, setTrailSink, sinkStats, TRAIL, type TrailEvent } from "../../src/lib/live/trail";
import { createTrailStore, meetingKey, readTrail, scopeFile, startTrailStore, trailStoreDir, trailStoreWanted, TRAIL_STORE_LIMITS, type TrailStoreIo } from "../../src/lib/live/trail-store";
import { onUtterance, shutdownMeetings, startMeeting, subscribe, TIMING, type OutEvent } from "../../src/lib/live/meeting";
import { setLlm } from "../../src/lib/live/llm";
import { BASE_TIMING, goldenPath, installModel, runScript, serialize, setupTeam, type Setup } from "./same-output/harness";
import { scripts } from "./same-output/scripts";

vi.mock("../../src/server/live-store", async (orig) => {
  const real = await orig<typeof import("../../src/server/live-store")>();
  const fake = {
    createMeeting: async (m: { meetingId: string }) => ({ id: `se_${m.meetingId}` }),
    saveLiveRecord: async () => {},
    process: async () => undefined,
    getTopics: async () => null,
    setTopics: async () => {},
    endEmpty: async () => {},
  };
  return { ...real, liveStore: () => fake };
});

let tmp: string;
const was = { on: TRAIL.on };
beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "trail-store-"));
});
afterEach(() => {
  TRAIL.on = was.on;
  setTrailSink(undefined);
});
afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});
const sub = (name: string) => {
  const d = path.join(tmp, name);
  fs.mkdirSync(d, { recursive: true });
  return d;
};
const ev = (seq: number, meetingId: string | undefined, scope: string, extra: Record<string, unknown> = {}): TrailEvent =>
  Object.freeze({ seq, at: 1000 + seq, ...(meetingId ? { meetingId } : {}), surface: "meeting", scope: scope as TrailEvent["scope"], grade: "self", kind: "verdict", body: Object.freeze({ role: "research", verdict: "hold", code: "no_trigger", uttId: seq, ...extra }) });

// 파일 함수를 바꿔 끼운다: 멈춤(끝나지 않음), 던짐(부르는 순간), 거절, 2초 느림
const realIo = (): TrailStoreIo => ({
  mkdir: (p, o) => fs.promises.mkdir(p, o),
  appendFile: (p, d, o) => fs.promises.appendFile(p, d, o),
  readdir: (p) => fs.promises.readdir(p),
  stat: (p) => fs.promises.stat(p),
  readFile: (p, e) => fs.promises.readFile(p, e),
});
const badIo = (kind: "hang" | "throw" | "reject" | "slow2s"): TrailStoreIo & { calls: number } => {
  const io = { calls: 0 } as TrailStoreIo & { calls: number };
  const r = realIo();
  const wrap =
    <A extends unknown[], T>(f: (...a: A) => Promise<T>) =>
    (...a: A): Promise<T> => {
      io.calls++;
      if (kind === "hang") return new Promise<T>(() => {});
      if (kind === "throw") throw new Error("저장 고장");
      if (kind === "reject") return Promise.reject(new Error("저장 거절"));
      return new Promise<T>((res, rej) => setTimeout(() => f(...a).then(res, rej), 2000));
    };
  io.mkdir = wrap(r.mkdir);
  io.appendFile = wrap(r.appendFile);
  io.readdir = wrap(r.readdir);
  io.stat = wrap(r.stat);
  io.readFile = wrap(r.readFile);
  return io;
};

describe("스위치", () => {
  it("MEETY_TRAIL_STORE=on이고 기록이 켜져 있고 베타 지우기가 아닐 때만 켠다", () => {
    TRAIL.on = true;
    expect(trailStoreWanted({ MEETY_TRAIL_STORE: "on" })).toBe(true);
    expect(trailStoreWanted({})).toBe(false);
    expect(trailStoreWanted({ MEETY_TRAIL_STORE: "off" })).toBe(false);
    expect(trailStoreWanted({ MEETY_TRAIL_STORE: "1" })).toBe(false);
    expect(trailStoreWanted({ MEETY_TRAIL_STORE: "on", MEETY_EPHEMERAL: "1" })).toBe(false);
    TRAIL.on = false;
    expect(trailStoreWanted({ MEETY_TRAIL_STORE: "on" })).toBe(false);
    expect(trailStoreDir({ MEETY_TRAIL_DIR: "/x/y" })).toBe("/x/y");
    expect(trailStoreDir({})).toBe(path.join(process.cwd(), "data", "meeting-logs", "trail"));
  });

  it("꺼져 있으면 startTrailStore가 아무것도 안 만들고 sink도 안 단다 (기록을 켜도 sink 대기열이 안 찬다)", async () => {
    TRAIL.on = true;
    const dir = sub("off");
    for (const env of [{}, { MEETY_TRAIL_STORE: "off", MEETY_TRAIL_DIR: dir }, { MEETY_TRAIL_STORE: "on", MEETY_TRAIL_DIR: dir, MEETY_EPHEMERAL: "1" }]) {
      expect(startTrailStore(env)).toBeUndefined();
      hold({ id: "mt_off" }, 1, "research", "no_trigger", { uttId: 1 });
      expect(sinkStats().pending).toBe(0);
    }
    TRAIL.on = false;
    expect(startTrailStore({ MEETY_TRAIL_STORE: "on", MEETY_TRAIL_DIR: dir })).toBeUndefined();
    await new Promise((r) => setTimeout(r, 30));
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("켜면 sink를 달고 기록이 파일에 닿는다. stop은 sink를 뗀다", async () => {
    TRAIL.on = true;
    const dir = sub("on");
    const s = startTrailStore({ MEETY_TRAIL_STORE: "on", MEETY_TRAIL_DIR: dir }, { limits: { flushMs: 5 } })!;
    expect(s).toBeDefined();
    hold({ id: "mt_on" }, 1, "research", "no_trigger", { uttId: 1 });
    await new Promise((r) => setTimeout(r, 0));
    await s.flush();
    expect((await readTrail(dir, "mt_on", "team")).map((e) => e.body.code)).toEqual(["no_trigger"]);
    s.stop();
    hold({ id: "mt_on" }, 2, "research", "dup", { uttId: 2 });
    expect(sinkStats().pending).toBe(0); // sink를 뗐다
  });

  // 옛 stop과 close는 전역 sink를 무조건 뗐다. 그래서 먼저 단 손잡이를 내리면 뒤에 단 손잡이의 sink까지 떨어져 기록이 안 닿았다
  it("손잡이 둘: 먼저 단 것을 멈추거나 닫아도 나중에 단 것의 sink는 그대로이고, 나중 것을 닫으면 그때 뗀다", async () => {
    TRAIL.on = true;
    const da = sub("two-a");
    const db = sub("two-b");
    const a = startTrailStore({ MEETY_TRAIL_STORE: "on", MEETY_TRAIL_DIR: da }, { limits: { flushMs: 5 } })!;
    const b = startTrailStore({ MEETY_TRAIL_STORE: "on", MEETY_TRAIL_DIR: db }, { limits: { flushMs: 5 } })!; // 이제 b의 sink가 달렸다
    a.stop();
    expect(await a.close(200)).toBe(true);
    hold({ id: "mt_two" }, 1, "research", "no_trigger", { uttId: 1 });
    expect(sinkStats().pending).toBe(1); // b의 sink가 아직 달려 있어 묶음에 든다
    await new Promise((r) => setTimeout(r, 0));
    await b.flush();
    expect((await readTrail(db, "mt_two", "team")).map((e) => e.body.uttId)).toEqual([1]);
    expect(fs.readdirSync(da)).toEqual([]); // a에는 안 간다
    expect(await b.close(200)).toBe(true);
    hold({ id: "mt_two" }, 2, "research", "dup", { uttId: 2 });
    expect(sinkStats().pending).toBe(0); // 이제 뗐다
  });
});

describe("범위마다 파일: 사설은 team 읽기로 안 샌다", () => {
  it("team, 사람마다 private, 깨진 범위를 다른 파일에 쓰고, 읽는 쪽 범위로만 돌려준다", async () => {
    const dir = sub("scope");
    const s = createTrailStore({ dir, writer: "w1", limits: { flushMs: 1 } });
    const r = s.sink([ev(1, "mt_s", "team"), ev(2, "mt_s", "private:태은"), ev(3, "mt_s", "private:준영"), ev(4, "mt_s", "private:"), ev(5, "mt_s", "weird"), ev(6, "mt_s", "team")]);
    expect(r).toBeUndefined();
    await s.flush();
    const files = fs.readdirSync(path.join(dir, "mt_s")).sort();
    expect(files).toEqual([scopeFile("private:준영"), scopeFile("private:태은"), "team.jsonl", "unscoped.jsonl"].sort());
    expect(files.some((f) => f.includes("태은") || f.includes("준영"))).toBe(false); // 파일 이름에 사람 이름이 안 든다
    expect((await readTrail(dir, "mt_s", "team")).map((e) => e.seq)).toEqual([1, 6]);
    expect((await readTrail(dir, "mt_s", "private:태은")).map((e) => e.seq)).toEqual([2]);
    expect((await readTrail(dir, "mt_s", "private:준영")).map((e) => e.seq)).toEqual([3]);
    // 깨진 범위는 아무 읽는 쪽에도 안 준다
    for (const reader of ["private:", "weird", "", "private: "]) expect(await readTrail(dir, "mt_s", reader)).toEqual([]);
    // 줄마다 쓴 손잡이 id
    expect((await readTrail(dir, "mt_s", "team")).every((e) => e.w === "w1")).toBe(true);
    // 파일 권한: 주인만 (윈도우가 아니면)
    if (process.platform !== "win32") {
      expect(fs.statSync(path.join(dir, "mt_s", "team.jsonl")).mode & 0o077).toBe(0);
      expect(fs.statSync(path.join(dir, "mt_s")).mode & 0o077).toBe(0);
    }
  });

  it("team 파일에 다른 범위 줄이 섞여 들어가도 team 읽기는 team 줄만 돌려준다 (두 번 거름)", async () => {
    const dir = sub("scope2");
    fs.mkdirSync(path.join(dir, "mt_x"), { recursive: true });
    const lines = [{ ...ev(1, "mt_x", "team"), w: "a" }, { ...ev(2, "mt_x", "private:태은"), w: "a" }, { ...ev(3, "mt_other", "team"), w: "a" }].map((e) => JSON.stringify(e)).join("\n");
    fs.writeFileSync(path.join(dir, "mt_x", "team.jsonl"), `${lines}\n{깨진 줄`);
    expect((await readTrail(dir, "mt_x", "team")).map((e) => e.seq)).toEqual([1]);
  });

  it("회의 id가 파일 이름으로 못 쓰는 글이면 해시로 바꾼다 (폴더 밖으로 못 나간다)", async () => {
    const dir = sub("key");
    expect(meetingKey("mt_abc-1")).toBe("mt_abc-1");
    expect(meetingKey("../../etc")).toMatch(/^h_[0-9a-f]{24}$/);
    const s = createTrailStore({ dir, limits: { flushMs: 1 } });
    s.sink([ev(1, "../../etc", "team")]);
    await s.flush();
    expect(fs.readdirSync(dir)).toEqual([meetingKey("../../etc")]);
    expect((await readTrail(dir, "../../etc", "team")).length).toBe(1);
  });
});

describe("크기 상한과 넘친 수", () => {
  it("회의마다 사건 수 상한: 넘친 것은 버리고 센다. 다른 회의는 따로 센다", async () => {
    const dir = sub("cap-events");
    const s = createTrailStore({ dir, limits: { flushMs: 1, maxEvents: 3 } });
    s.sink([1, 2, 3, 4, 5].map((i) => ev(i, "mt_a", "team")));
    s.sink([ev(1, "mt_b", "team")]);
    await s.flush();
    expect((await readTrail(dir, "mt_a", "team")).map((e) => e.seq)).toEqual([1, 2, 3]);
    expect((await readTrail(dir, "mt_b", "team")).length).toBe(1);
    expect(s.stats()).toMatchObject({ written: 4, dropped: { events: 2 } });
  });

  it("회의마다 바이트 상한: 이미 있던 파일 크기도 센다 (다시 켠 프로세스가 처음부터 세지 않는다)", async () => {
    const dir = sub("cap-bytes");
    const line = `${JSON.stringify({ w: "w1", ...ev(1, "mt_c", "team") })}\n`;
    const b = Buffer.byteLength(line);
    const one = createTrailStore({ dir, writer: "w1", limits: { flushMs: 1, maxBytes: b * 3 } });
    one.sink([ev(1, "mt_c", "team"), ev(2, "mt_c", "team")]);
    await one.flush();
    const two = createTrailStore({ dir, writer: "w2", limits: { flushMs: 1, maxBytes: b * 3 } });
    two.sink([ev(1, "mt_c", "team"), ev(2, "mt_c", "team"), ev(3, "mt_c", "team")]);
    await two.flush();
    const got = await readTrail(dir, "mt_c", "team");
    expect(got.map((e) => `${e.w}:${e.seq}`)).toEqual(["w1:1", "w1:2", "w2:1"]);
    expect(two.stats().dropped.bytes).toBe(2);
  });

  it("저장이 멈추면 대기열이 바이트 상한까지만 차고 그 뒤는 버리고 센다", async () => {
    const dir = sub("cap-pending");
    const io = badIo("hang");
    const s = createTrailStore({ dir, io, limits: { flushMs: 1, maxPendingBytes: 4096 } });
    for (let i = 0; i < 200; i++) s.sink([ev(i + 1, "mt_p", "team")]);
    await new Promise((r) => setTimeout(r, 20));
    const st = s.stats();
    expect(st.pendingBytes).toBeLessThanOrEqual(4096);
    expect(st.dropped.pending).toBeGreaterThan(0);
    expect(st.accepted + st.dropped.pending).toBe(200);
    expect(st.written).toBe(0);
  });

  it("회의 수를 세는 표도 상한이 있다", async () => {
    const dir = sub("cap-meetings");
    const s = createTrailStore({ dir, limits: { flushMs: 1, maxMeetings: 4 } });
    s.sink(Array.from({ length: 10 }, (_, i) => ev(1, `mt_m${i}`, "team")));
    await s.flush();
    expect(s.stats().meetings).toBe(4);
    expect(s.stats().written).toBe(10);
  });

  it("meetingId가 없는 사건은 쓰지 않고 센다", async () => {
    const s = createTrailStore({ dir: sub("nomeeting"), limits: { flushMs: 1 } });
    s.sink([ev(1, undefined, "team")]);
    await s.flush();
    expect(s.stats()).toMatchObject({ written: 0, dropped: { noMeeting: 1 } });
  });

  it("기본 상한은 기록 상한(TRAIL.max)과 같은 사건 수다", () => {
    expect(TRAIL_STORE_LIMITS.maxEvents).toBe(TRAIL.max);
  });
});

// 그림자 사건(floor, ground)이 판정과 단계 줄을 밀어내지 못한다 (trail.ts의 floorMax, groundMax와 같은 가름)
describe("상한의 몫: floor와 ground는 따로 센다", () => {
  const kev = (seq: number, meetingId: string, kind: string, body: Record<string, unknown> = {}): TrailEvent =>
    Object.freeze({ seq, at: 1000 + seq, meetingId, surface: "meeting", scope: "team", grade: "self", kind, body: Object.freeze({ role: "conflict", ...body }) });
  // 회의 하나에 floor와 ground를 넘치게 쏟은 뒤 판정과 단계를 적는다
  const flood = (meetingId: string, n: number): TrailEvent[] => {
    const out: TrailEvent[] = [];
    let seq = 0;
    for (let i = 0; i < n; i++) out.push(kev(++seq, meetingId, "floor", { gate: "open" }));
    for (let i = 0; i < n; i++) out.push(kev(++seq, meetingId, "ground", { checks: i }));
    out.push(kev(++seq, meetingId, "verdict", { verdict: "fire", form: "voice", uttId: 1 }));
    out.push(kev(++seq, meetingId, "step", { step: "wait", code: "speaking" }));
    out.push(kev(++seq, meetingId, "verdict", { verdict: "hold", code: "no_trigger", uttId: 2 }));
    return out;
  };
  const kinds = (got: { kind: string }[]) => got.reduce<Record<string, number>>((a, e) => ((a[e.kind] = (a[e.kind] ?? 0) + 1), a), {});

  it("사건 수: floor와 ground가 저마다 몫을 넘쳐도 판정과 단계는 다 남는다", async () => {
    const dir = sub("share-events");
    const s = createTrailStore({ dir, limits: { flushMs: 1, maxEvents: 3, floorMaxEvents: 4, groundMaxEvents: 5 } });
    s.sink(flood("mt_se", 10));
    await s.flush();
    const got = await readTrail(dir, "mt_se", "team");
    expect(kinds(got)).toEqual({ floor: 4, ground: 5, verdict: 2, step: 1 });
    expect(got.filter((e) => e.kind === "verdict" || e.kind === "step").map((e) => e.seq)).toEqual([21, 22, 23]);
    expect(s.stats()).toMatchObject({ written: 12, dropped: { events: 11, floorEvents: 6, groundEvents: 5, bytes: 0, pending: 0 } });
  });

  it("사건 수: 판정이 제 몫을 넘치면 판정만 버리고, floor와 ground는 제 몫대로 남는다", async () => {
    const dir = sub("share-events-rest");
    const s = createTrailStore({ dir, limits: { flushMs: 1, maxEvents: 1, floorMaxEvents: 2, groundMaxEvents: 2 } });
    s.sink(flood("mt_ser", 2));
    await s.flush();
    expect(kinds(await readTrail(dir, "mt_ser", "team"))).toEqual({ floor: 2, ground: 2, verdict: 1 });
    expect(s.stats().dropped).toMatchObject({ events: 2, floorEvents: 0, groundEvents: 0 });
  });

  it("바이트: floor와 ground 줄이 회의 바이트를 다 써도 판정과 단계는 제 몫으로 남는다", async () => {
    const dir = sub("share-bytes");
    const big = "가".repeat(400);
    const evs = flood("mt_sb", 0);
    const floods = Array.from({ length: 30 }, (_, i) => kev(100 + i, "mt_sb", i % 2 ? "ground" : "floor", { pad: big }));
    const line = (e: TrailEvent) => Buffer.byteLength(`${JSON.stringify({ w: "w1", ...e })}\n`);
    const rest = evs.reduce((a, e) => a + line(e), 0);
    const s = createTrailStore({ dir, writer: "w1", limits: { flushMs: 1, maxBytes: rest, floorMaxBytes: line(floods[0]) * 2, groundMaxBytes: line(floods[1]) * 3 } });
    s.sink([...floods, ...evs]);
    await s.flush();
    expect(kinds(await readTrail(dir, "mt_sb", "team"))).toEqual({ floor: 2, ground: 3, verdict: 2, step: 1 });
    expect(s.stats()).toMatchObject({ dropped: { bytes: 25, floorBytes: 13, groundBytes: 12, events: 0 } });
  });

  it("바이트: 다시 켠 프로세스도 이미 있던 floor와 ground 줄을 제 몫으로 센다 (판정 몫을 갉아먹지 않는다)", async () => {
    const dir = sub("share-seed");
    const big = "나".repeat(400);
    const one = createTrailStore({ dir, writer: "w1", limits: { flushMs: 1 } });
    const old = Array.from({ length: 20 }, (_, i) => kev(i + 1, "mt_ss", i % 2 ? "ground" : "floor", { pad: big }));
    one.sink(old);
    await one.flush();
    const size = (kind: string) => old.filter((e) => e.kind === kind).reduce((a, e) => a + Buffer.byteLength(`${JSON.stringify({ w: "w1", ...e })}\n`), 0);
    const had = fs.readdirSync(path.join(dir, "mt_ss")).reduce((a, f) => a + fs.statSync(path.join(dir, "mt_ss", f)).size, 0);
    expect(size("floor") + size("ground")).toBe(had);
    const evs = flood("mt_ss", 0);
    const rest = evs.reduce((a, e) => a + Buffer.byteLength(`${JSON.stringify({ w: "w2", ...e })}\n`), 0);
    // 판정 몫은 판정 줄이 겨우 들어가는 크기, floor와 ground 몫은 이미 있던 것으로 꽉 참
    const two = createTrailStore({ dir, writer: "w2", limits: { flushMs: 1, maxBytes: rest, floorMaxBytes: size("floor"), groundMaxBytes: size("ground") } });
    two.sink([kev(50, "mt_ss", "floor", { pad: big }), ...evs]);
    await two.flush();
    const got = await readTrail(dir, "mt_ss", "team");
    expect(got.filter((e) => e.w === "w2").map((e) => e.kind)).toEqual(["verdict", "step", "verdict"]);
    expect(two.stats().dropped).toMatchObject({ bytes: 1, floorBytes: 1, groundBytes: 0 });
  });

  it("대기열: 저장이 멈춘 채 floor와 ground가 쏟아져도 판정과 단계는 대기열에 든다", async () => {
    const dir = sub("share-pending");
    const s = createTrailStore({ dir, io: badIo("hang"), limits: { flushMs: 1, maxPendingBytes: 4096, floorMaxPendingBytes: 2048, groundMaxPendingBytes: 2048 } });
    s.sink(flood("mt_sp", 200));
    await new Promise((r) => setTimeout(r, 20));
    const st = s.stats();
    expect(st.accepted).toBeGreaterThanOrEqual(3);
    expect(st.dropped.pending).toBe(st.dropped.floorPending + st.dropped.groundPending);
    expect(st.dropped.floorPending).toBeGreaterThan(0);
    expect(st.dropped.groundPending).toBeGreaterThan(0);
    expect(st.pendingBytes).toBeLessThanOrEqual(4096 + 2048 + 2048);
    expect(st.accepted + st.dropped.pending).toBe(403);
  });

  it("대기열: 판정과 단계 몫이 그 줄만큼뿐이어도, 먼저 쏟아진 floor와 ground가 그 몫을 쓰지 못한다", async () => {
    const dir = sub("share-pending-tight");
    const evs = flood("mt_spt", 200);
    const rest = evs.filter((e) => e.kind !== "floor" && e.kind !== "ground").reduce((a, e) => a + Buffer.byteLength(`${JSON.stringify({ w: "w1", ...e })}\n`), 0);
    const s = createTrailStore({ dir, writer: "w1", io: badIo("hang"), limits: { flushMs: 1, maxPendingBytes: rest, floorMaxPendingBytes: 2048, groundMaxPendingBytes: 2048 } });
    s.sink(evs);
    const st = s.stats();
    expect(st.dropped.floorPending).toBeGreaterThan(0);
    expect(st.dropped.groundPending).toBeGreaterThan(0);
    expect(st.dropped.pending - st.dropped.floorPending - st.dropped.groundPending).toBe(0); // 판정과 단계는 하나도 안 버림
    expect(st.pendingBytes).toBeLessThanOrEqual(rest + 2048 + 2048);
  });

  it("넘친 수의 새 칸은 덧붙이기만 한다 (원래 칸과 꼴 그대로, 처음엔 모두 0)", () => {
    const s = createTrailStore({ dir: sub("share-shape"), limits: { flushMs: 1 } });
    const st = s.stats();
    expect(Object.keys(st).sort()).toEqual(["accepted", "dropped", "errors", "lost", "meetings", "pendingBytes", "written"]);
    expect(st.dropped).toEqual({ noMeeting: 0, events: 0, bytes: 0, pending: 0, stopped: 0, floorEvents: 0, floorBytes: 0, floorPending: 0, groundEvents: 0, groundBytes: 0, groundPending: 0 });
  });

  it("기본 몫은 기록의 몫(TRAIL.floorMax, TRAIL.groundMax)과 같은 사건 수, 바이트와 대기열은 원래 상한과 같은 크기다", () => {
    expect(TRAIL_STORE_LIMITS.floorMaxEvents).toBe(TRAIL.floorMax);
    expect(TRAIL_STORE_LIMITS.groundMaxEvents).toBe(TRAIL.groundMax);
    expect(TRAIL_STORE_LIMITS.floorMaxBytes).toBe(TRAIL_STORE_LIMITS.maxBytes);
    expect(TRAIL_STORE_LIMITS.groundMaxBytes).toBe(TRAIL_STORE_LIMITS.maxBytes);
    expect(TRAIL_STORE_LIMITS.floorMaxPendingBytes).toBe(TRAIL_STORE_LIMITS.maxPendingBytes);
    expect(TRAIL_STORE_LIMITS.groundMaxPendingBytes).toBe(TRAIL_STORE_LIMITS.maxPendingBytes);
  });

  it("기록에서 저장까지: 그림자 사건이 기록 몫을 넘치게 와도 파일의 판정 줄은 기록과 같다", async () => {
    TRAIL.on = true;
    const dir = sub("share-e2e");
    const s = createTrailStore({ dir, limits: { flushMs: 1, maxEvents: 5 } });
    setTrailSink(s.sink);
    const m = { id: "mt_e2e" };
    for (let i = 0; i < 50; i++) append(m, 1000 + i, { meetingId: m.id, kind: "floor", body: { gate: "open" } });
    for (let i = 0; i < 50; i++) append(m, 2000 + i, { meetingId: m.id, kind: "ground", body: { checks: i } });
    fire(m, 3000, "conflict", "voice", { uttId: 1, actionId: "a1" });
    hold(m, 3001, "research", "no_trigger", { uttId: 1 });
    await new Promise((r) => setTimeout(r, 5));
    await s.flush();
    const got = await readTrail(dir, "mt_e2e", "team");
    expect(got.filter((e) => e.kind === "verdict").map((e) => e.body.role)).toEqual(["conflict", "research"]);
    expect(kinds(got)).toEqual({ floor: 50, ground: 50, verdict: 2 });
  });
});

describe("실패는 세기만 하고 조용하다", () => {
  for (const kind of ["throw", "reject"] as const) {
    it(`${kind}: sink는 안 던지고, 잃은 사건과 오류를 세고, 거절된 약속을 남기지 않는다`, async () => {
      const io = badIo(kind);
      const warn = vi.spyOn(console, "warn");
      const error = vi.spyOn(console, "error");
      const log = vi.spyOn(console, "log");
      const s = createTrailStore({ dir: sub(`fail-${kind}`), io, limits: { flushMs: 1 } });
      expect(() => s.sink([ev(1, "mt_f", "team"), ev(2, "mt_f", "private:태은")])).not.toThrow();
      await s.flush();
      s.sink([ev(3, "mt_f", "team")]);
      await s.flush();
      const st = s.stats();
      expect(st.written).toBe(0);
      expect(st.lost).toBe(3);
      expect(st.errors).toBeGreaterThan(0);
      expect(st.pendingBytes).toBe(0);
      expect(warn).not.toHaveBeenCalled();
      expect(error).not.toHaveBeenCalled();
      expect(log).not.toHaveBeenCalled();
      vi.restoreAllMocks();
    });
  }

  it("sink는 줄을 대기열에 넣고 곧바로 돌아온다: 약속을 안 돌려주고, 파일 함수를 그 자리에서 안 부른다", () => {
    const io = badIo("hang");
    const s = createTrailStore({ dir: sub("sync"), io, limits: { flushMs: 1 } });
    const t0 = performance.now();
    const r = s.sink(Array.from({ length: 500 }, (_, i) => ev(i + 1, "mt_sync", i % 2 ? "team" : "private:태은")));
    const ms = performance.now() - t0;
    expect(r).toBeUndefined();
    expect(io.calls).toBe(0);
    expect(ms).toBeLessThan(50);
    s.stop();
  });

  // 쓰다 실패한 줄은 회의 상한(사건 수, 바이트)에서 되돌린다. 안 되돌리면 잠깐의 실패가 상한을 갉아먹어 뒤의 줄까지 "넘침"으로 버린다
  const failOnce = (code: string): TrailStoreIo & { fails: number } => {
    const r = realIo();
    const io = { ...r, fails: 1 } as TrailStoreIo & { fails: number };
    io.appendFile = (p, d, o) => (io.fails-- > 0 ? Promise.reject(Object.assign(new Error("잠깐 실패"), { code })) : r.appendFile(p, d, o));
    return io;
  };
  it("잠깐 실패한 줄은 사건 수 상한에서 되돌린다 (잃은 줄이 상한을 갉아먹지 않는다)", async () => {
    const dir = sub("rollback-events");
    const s = createTrailStore({ dir, io: failOnce("EIO"), limits: { flushMs: 1, maxEvents: 3 } });
    s.sink([1, 2, 3].map((i) => ev(i, "mt_rb", "team")));
    await s.flush();
    expect(s.stats()).toMatchObject({ written: 0, lost: 3, errors: 1 });
    s.sink([4, 5, 6].map((i) => ev(i, "mt_rb", "team")));
    await s.flush();
    expect((await readTrail(dir, "mt_rb", "team")).map((e) => e.seq)).toEqual([4, 5, 6]);
    expect(s.stats()).toMatchObject({ written: 3, lost: 3, dropped: { events: 0, bytes: 0 } });
  });
  it("잠깐 실패한 줄은 바이트 상한에서도 되돌린다", async () => {
    const dir = sub("rollback-bytes");
    const b = Buffer.byteLength(`${JSON.stringify({ w: "w1", ...ev(1, "mt_rbb", "team") })}\n`);
    const s = createTrailStore({ dir, writer: "w1", io: failOnce("ENOSPC"), limits: { flushMs: 1, maxBytes: b * 3 } });
    s.sink([1, 2, 3].map((i) => ev(i, "mt_rbb", "team")));
    await s.flush();
    expect(s.stats()).toMatchObject({ written: 0, lost: 3 });
    s.sink([4, 5, 6].map((i) => ev(i, "mt_rbb", "team")));
    await s.flush();
    expect((await readTrail(dir, "mt_rbb", "team")).map((e) => e.seq)).toEqual([4, 5, 6]);
    expect(s.stats()).toMatchObject({ written: 3, dropped: { events: 0, bytes: 0 } });
  });

  it("stop 뒤에 온 묶음은 쓰지 않고 센다", async () => {
    const s = createTrailStore({ dir: sub("stopped"), limits: { flushMs: 1 } });
    s.stop();
    s.sink([ev(1, "mt_st", "team")]);
    await s.flush();
    expect(s.stats()).toMatchObject({ written: 0, dropped: { stopped: 1 } });
  });
});

describe("쓰기 실패 알림과 내릴 때 마저 쓰기", () => {
  it("log를 주면 처음 실패에 한 줄, 그 뒤로는 1분에 한 줄까지. 수와 오류 코드만 적는다", async () => {
    const dir = sub("log-rate");
    const lines: string[] = [];
    let t = 1_000_000;
    const io = realIo();
    io.appendFile = () => Promise.reject(Object.assign(new Error(`쓰기 거절 ${dir}/mt_log/team.jsonl`), { code: "EACCES" }));
    const s = createTrailStore({ dir, io, log: (l) => lines.push(l), now: () => t, limits: { flushMs: 1 } });
    s.sink([ev(1, "mt_log", "team"), ev(2, "mt_log", "private:태은", { said: "사건 글" })]);
    await s.flush();
    expect(lines).toHaveLength(1);
    t += 30_000;
    s.sink([ev(3, "mt_log", "team")]);
    await s.flush();
    expect(lines).toHaveLength(1); // 1분 안의 실패는 세기만 한다
    t += 30_001;
    s.sink([ev(4, "mt_log", "team")]);
    await s.flush();
    expect(lines).toHaveLength(2);
    const st = s.stats();
    expect(st).toMatchObject({ errors: 4, lost: 4, written: 0 });
    expect(lines[1]).toBe("[trail-store] 기록 쓰기 실패 errors=4 lost=4 code=EACCES");
    for (const l of lines) {
      expect(l).toMatch(/^\[trail-store\] 기록 쓰기 실패 errors=\d+ lost=\d+ code=EACCES$/);
      for (const bad of [dir, "mt_log", "태은", "사건 글", ".jsonl"]) expect(l).not.toContain(bad);
    }
  });

  it("오류 코드가 없거나 이상한 꼴이면 unknown으로 적는다. log가 던져도 저장은 조용하다", async () => {
    const lines: string[] = [];
    const io = realIo();
    io.appendFile = () => Promise.reject(new Error("코드 없음"));
    const s = createTrailStore({ dir: sub("log-unknown"), io, log: (l) => lines.push(l), limits: { flushMs: 1 } });
    s.sink([ev(1, "mt_u", "team")]);
    await s.flush();
    expect(lines).toEqual(["[trail-store] 기록 쓰기 실패 errors=1 lost=1 code=unknown"]);
    const io2 = realIo();
    io2.appendFile = () => Promise.reject(Object.assign(new Error("x"), { code: "/home/someone/secret" }));
    const s2 = createTrailStore({
      dir: sub("log-throw"),
      io: io2,
      log: () => {
        throw new Error("알림 고장");
      },
      limits: { flushMs: 1 },
    });
    s2.sink([ev(1, "mt_u", "team")]);
    await expect(s2.flush()).resolves.toBeUndefined();
    expect(s2.stats()).toMatchObject({ errors: 1, lost: 1 });
  });

  it("close는 아직 안 쓴 줄(모아 쓰는 간격 안)을 마저 쓰고 멈춘다", async () => {
    const dir = sub("close-real");
    const s = createTrailStore({ dir, limits: { flushMs: 60_000 } }); // 간격이 길어 close가 없으면 안 써진다
    s.sink([ev(1, "mt_close", "team"), ev(2, "mt_close", "private:태은")]);
    expect(await s.close()).toBe(true);
    expect((await readTrail(dir, "mt_close", "team")).map((e) => e.seq)).toEqual([1]);
    expect((await readTrail(dir, "mt_close", "private:태은")).map((e) => e.seq)).toEqual([2]);
    s.sink([ev(3, "mt_close", "team")]);
    expect(s.stats()).toMatchObject({ written: 2, dropped: { stopped: 1 } });
  });

  it("저장이 멈춰 있으면 close는 정한 시간만 기다리고 false로 돌아온다 (던지지 않고, 알림은 수만)", async () => {
    const dir = sub("close-hang");
    const lines: string[] = [];
    const s = createTrailStore({ dir, io: badIo("hang"), log: (l) => lines.push(l), limits: { flushMs: 1 } });
    s.sink([ev(1, "mt_ch", "team")]);
    await new Promise((r) => setTimeout(r, 20)); // 쓰기가 시작돼 멈춘 뒤
    s.sink([ev(2, "mt_ch", "team")]);
    const t0 = performance.now();
    expect(await s.close(150)).toBe(false);
    const ms = performance.now() - t0;
    expect(ms).toBeGreaterThanOrEqual(140);
    expect(ms).toBeLessThan(2000);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^\[trail-store\] 내릴 때 마저 쓰기를 150ms 안에 못 끝냄 pendingBytes=\d+ errors=0 lost=0$/);
    expect(lines[0]).not.toContain(dir);
    s.sink([ev(3, "mt_ch", "team")]);
    expect(s.stats().dropped.stopped).toBe(1);
  });

  it("startTrailStore의 close는 기록이 다음 매크로태스크에 넘기는 마지막 묶음까지 쓰고 sink를 뗀다", async () => {
    TRAIL.on = true;
    const dir = sub("close-start");
    const s = startTrailStore({ MEETY_TRAIL_STORE: "on", MEETY_TRAIL_DIR: dir })!;
    hold({ id: "mt_cs" }, 1, "research", "no_trigger", { uttId: 1 }); // 아직 sink에 안 닿음 (다음 매크로태스크)
    expect(await s.close()).toBe(true);
    expect((await readTrail(dir, "mt_cs", "team")).map((e) => e.body.code)).toEqual(["no_trigger"]);
    hold({ id: "mt_cs" }, 2, "research", "dup", { uttId: 2 });
    expect(sinkStats().pending).toBe(0); // sink를 뗐다
  });
});

describe("(c) 저장이 멈추거나 던지거나 느려도 부름 첫 소리 시각이 20ms 안", () => {
  let setup: Setup;
  beforeAll(async () => {
    setup = await setupTeam();
  });
  // 진짜 시계: 부름 첫 소리(answer speak)가 나가는 시각 (tests/live/trail.test.ts와 같은 회의)
  async function firstAnswerMs(trailOn: boolean, io?: TrailStoreIo): Promise<number> {
    TRAIL.on = trailOn;
    const s = io ? createTrailStore({ dir: sub("c"), io, limits: { flushMs: 1 } }) : undefined;
    setTrailSink(s?.sink);
    Object.assign(TIMING, structuredClone(BASE_TIMING));
    installModel({ answer: [{ when: "홍보 예산", text: `홍보 예산은 30만 원으로 적혀 있어요.\n근거: ${setup.F("홍보 예산")}` }] });
    const m = startMeeting({ spaceId: setup.spaceId, title: "부름 시각", agenda: [], intensity: "mid", participation: 7, docIds: [setup.docId], participants: ["기헌", "준영", "태은"] });
    try {
      await m.templatesReady;
      for (let i = 1; i <= 3; i++) onUtterance(m, { id: i, t0: i * 3, t1: i * 3 + 2, text: `진행 이야기 ${i}번이에요.`, speaker: "기헌" });
      await new Promise((r) => setTimeout(r, 30));
      const first = new Promise<number>((resolve) => {
        subscribe(m, (e: OutEvent) => {
          if (e.type === "speak" && e.kind === "answer") resolve(performance.now());
        });
      });
      const t0 = performance.now();
      onUtterance(m, { id: 4, t0: 12, t1: 14, text: "미티야, 홍보 예산 얼마였지?", speaker: "준영" });
      const t1 = await Promise.race([first, new Promise<number>((r) => setTimeout(() => r(Infinity), 5000))]);
      return t1 - t0;
    } finally {
      shutdownMeetings();
      setLlm(null);
      setTrailSink(undefined);
      s?.stop();
    }
  }
  const median = async (on: boolean, make?: () => TrailStoreIo) => {
    const xs: number[] = [];
    for (let i = 0; i < 5; i++) xs.push(await firstAnswerMs(on, make?.()));
    return xs.sort((a, b) => a - b)[2];
  };

  it("기록 끔, 기록 켬에 저장 끔과 견줘 멈춘·던지는·거절하는·느린 저장, 진짜 파일 저장 모두 20ms 안", async () => {
    const offAll = await median(false);
    const trailOnly = await median(true);
    expect(offAll).toBeLessThan(1000); // 부름 대답이 실제로 나왔다
    const ios: Record<string, () => TrailStoreIo> = { hang: () => badIo("hang"), throw: () => badIo("throw"), reject: () => badIo("reject"), slow2s: () => badIo("slow2s"), real: realIo };
    for (const [name, make] of Object.entries(ios)) {
      const ms = await median(true, make);
      expect(ms - offAll, `${name}: ${ms.toFixed(1)}ms vs 기록 끔 ${offAll.toFixed(1)}ms`).toBeLessThan(20);
      expect(ms - trailOnly, `${name}: ${ms.toFixed(1)}ms vs 저장 끔 ${trailOnly.toFixed(1)}ms`).toBeLessThan(20);
    }
  }, 120_000);
});

describe("출력 같음: 저장을 켜도 golden이 글자 그대로이고, 새 자리에만 파일이 생긴다", () => {
  let setup: Setup;
  beforeAll(async () => {
    setup = await setupTeam();
  });
  it("대본 여섯, 진짜 파일 저장", async () => {
    TRAIL.on = true;
    const dir = sub("golden");
    const s = createTrailStore({ dir, limits: { flushMs: 1 } });
    for (const sc of scripts(setup)) {
      setTrailSink(undefined); // runScript가 끝에 타이머를 모두 지우니 sink 묶음 타이머를 대본마다 새로
      setTrailSink(s.sink);
      const { capture } = await runScript(sc, setup);
      expect(serialize(capture), sc.name).toBe(fs.readFileSync(goldenPath(sc.name), "utf8"));
    }
    await s.flush();
    const st = s.stats();
    expect(st.written).toBeGreaterThan(0);
    expect(st).toMatchObject({ errors: 0, lost: 0, dropped: { noMeeting: 0, events: 0, bytes: 0, pending: 0, stopped: 0 } });
    // 회의 폴더는 대본 회의 id들뿐이고 그 안에는 범위 파일뿐
    for (const d of fs.readdirSync(dir)) {
      expect(d.startsWith("mt_")).toBe(true);
      for (const f of fs.readdirSync(path.join(dir, d))) expect(f).toMatch(/^(team|unscoped|private-[0-9a-f]{16})\.jsonl$/);
    }
    // 조용한 멤버 사설(대본 D)은 private 파일로 갔고 team 파일에는 없다
    const dTeam = await readTrail(dir, "mt_d-quiet-suggest", "team");
    expect(dTeam.length).toBeGreaterThan(0);
    expect(dTeam.some((e) => String(e.scope).startsWith("private:"))).toBe(false);
    expect(fs.readdirSync(path.join(dir, "mt_d-quiet-suggest")).some((f) => f.startsWith("private-"))).toBe(true);
    s.stop();
  }, 120_000);

  for (const kind of ["hang", "throw", "slow2s"] as const) {
    it(`대본 A·D, ${kind} 저장`, async () => {
      TRAIL.on = true;
      const s = createTrailStore({ dir: sub(`golden-${kind}`), io: badIo(kind), limits: { flushMs: 1 } });
      for (const sc of scripts(setup).filter((x) => x.name === "a-conflict-call-end" || x.name === "d-quiet-suggest")) {
        setTrailSink(undefined);
        setTrailSink(s.sink);
        const { capture } = await runScript(sc, setup);
        expect(serialize(capture), sc.name).toBe(fs.readFileSync(goldenPath(sc.name), "utf8"));
      }
      expect(s.stats().accepted).toBeGreaterThan(0);
      s.stop();
    }, 60_000);
  }
});

describe("작업자 배선 (services/realtime/worker.ts)", () => {
  async function boot(env: Record<string, string>) {
    const { startWorker } = await import("../../services/realtime/worker");
    const { rt } = await startWorker({ RT_TICKET_SECRET: "s", RT_INTERNAL_TOKEN: "t", RT_MAX_MEETINGS: "0", ...env }, { port: 0 });
    return rt;
  }
  it("스위치를 켜면 사건 기록이 그 폴더에 쌓이고, 끄면 sink를 안 단다", async () => {
    TRAIL.on = true;
    const dir = sub("worker");
    const offRt = await boot({ MEETY_TRAIL_DIR: dir });
    try {
      hold({ id: "mt_worker_off" }, 1, "research", "no_trigger", { uttId: 1 });
      expect(sinkStats().pending).toBe(0);
    } finally {
      await offRt.close();
    }
    const httpRt = await boot({ MEETY_TRAIL_STORE: "on", MEETY_TRAIL_DIR: dir, RT_BRAIN: "http" });
    try {
      hold({ id: "mt_worker_http" }, 1, "research", "no_trigger", { uttId: 1 });
      expect(sinkStats().pending).toBe(0); // 두뇌가 이 프로세스에 없으면 안 단다
    } finally {
      await httpRt.close();
    }
    const onRt = await boot({ MEETY_TRAIL_STORE: "on", MEETY_TRAIL_DIR: dir });
    try {
      fire({ id: "mt_worker_on" }, 1, "quiet_member", "private", { uttId: 2 }, "private:태은");
      append({ id: "mt_worker_on" }, 2, { meetingId: "mt_worker_on", kind: "note", body: {} });
      const t = Date.now();
      while (!fs.existsSync(path.join(dir, "mt_worker_on", "team.jsonl")) && Date.now() - t < 3000) await new Promise((r) => setTimeout(r, 20));
      expect((await readTrail(dir, "mt_worker_on", "team")).map((e) => e.kind)).toEqual(["note"]);
      expect((await readTrail(dir, "mt_worker_on", "private:태은")).map((e) => e.body.role)).toEqual(["quiet_member"]);
    } finally {
      await onRt.close();
      setTrailSink(undefined);
    }
    expect(fs.readdirSync(dir).sort()).toEqual(["mt_worker_on"]);
  }, 30_000);

  const metrics = async (rt: { port: number }) => (await (await fetch(`http://127.0.0.1:${rt.port}/metrics`)).json()) as Record<string, unknown>;
  const STORE_KEYS = ["accepted", "dropped", "errors", "lost", "meetings", "pendingBytes", "written"];

  it("끄면 /metrics에 trailStore 칸이 없다 (원래 칸 그대로)", async () => {
    TRAIL.on = true;
    const rt = await boot({ MEETY_TRAIL_DIR: sub("worker-metrics-off") });
    try {
      const j = await metrics(rt);
      expect(Object.keys(j).sort()).toEqual(["capacity", "draining", "heapMb", "hops", "meetings", "phones", "rssMb", "stt", "uptimeS", "worker"]);
    } finally {
      await rt.close();
    }
  }, 30_000);

  it("쓸 수 없는 폴더: 센 수가 /metrics에 나오고, 처음 실패에 경고 한 줄(수와 오류 코드만)", async () => {
    TRAIL.on = true;
    const base = sub("worker-unwritable");
    fs.chmodSync(base, 0o500);
    // 관리자 권한으로 돌면 권한을 무시하니, 그때는 파일 아래 폴더(ENOTDIR)로 쓸 수 없는 자리를 만든다
    let canWrite = true;
    try {
      fs.writeFileSync(path.join(base, "probe"), "");
    } catch {
      canWrite = false;
    }
    let dir = base;
    if (canWrite) {
      fs.writeFileSync(path.join(base, "file"), "");
      dir = path.join(base, "file", "trail");
    }
    const code = canWrite ? "ENOTDIR" : "EACCES";
    const warn = vi.spyOn(console, "warn");
    const rt = await boot({ MEETY_TRAIL_STORE: "on", MEETY_TRAIL_DIR: dir });
    try {
      append({ id: "mt_unw" }, 1, { meetingId: "mt_unw", kind: "note", body: { said: "남에게 보이면 안 되는 글" } });
      fire({ id: "mt_unw" }, 2, "quiet_member", "private", { uttId: 2 }, "private:태은");
      let st: { errors: number; lost: number } | undefined;
      const t = Date.now();
      while (Date.now() - t < 5000) {
        st = (await metrics(rt)).trailStore as typeof st;
        if (st && st.lost >= 2) break;
        await new Promise((r) => setTimeout(r, 30));
      }
      expect(st).toBeDefined();
      expect(Object.keys(st!).sort()).toEqual(STORE_KEYS);
      expect(st).toMatchObject({ accepted: 2, written: 0, lost: 2, dropped: { noMeeting: 0, events: 0, bytes: 0, pending: 0, stopped: 0 } });
      expect(st!.errors).toBeGreaterThanOrEqual(1);
      // 칸에는 수만 있다 (경로, 회의 id, 글 없음)
      const flat = JSON.stringify(st);
      for (const bad of [dir, "mt_unw", "태은", "남에게"]) expect(flat).not.toContain(bad);
      expect(Object.values(st!).every((v) => typeof v === "number" || (typeof v === "object" && Object.values(v as object).every((x) => typeof x === "number")))).toBe(true);
      // 경고는 처음 실패에 한 줄
      const said = warn.mock.calls.map((c) => String(c[0])).filter((l) => l.startsWith("[trail-store]"));
      expect(said).toHaveLength(1);
      expect(said[0]).toMatch(new RegExp(`^\\[trail-store\\] 기록 쓰기 실패 errors=\\d+ lost=\\d+ code=${code}$`));
      for (const bad of [dir, base, "mt_unw", "태은", "남에게", os.userInfo().username]) expect(said[0]).not.toContain(bad);
      // 1분 안의 다음 실패는 세기만 한다
      append({ id: "mt_unw" }, 3, { meetingId: "mt_unw", kind: "note", body: {} });
      const t2 = Date.now();
      while (Date.now() - t2 < 5000 && ((await metrics(rt)).trailStore as { lost: number }).lost < 3) await new Promise((r) => setTimeout(r, 30));
      expect(((await metrics(rt)).trailStore as { lost: number }).lost).toBe(3);
      expect(warn.mock.calls.filter((c) => String(c[0]).startsWith("[trail-store]"))).toHaveLength(1);
    } finally {
      await rt.close();
      warn.mockRestore();
      setTrailSink(undefined);
      fs.chmodSync(base, 0o700);
    }
  }, 30_000);

  it("내리면(rt.close) 모아 쓰는 간격(200ms) 안에 있던 마지막 사건도 파일에 남는다", async () => {
    TRAIL.on = true;
    const dir = sub("worker-close-flush");
    const rt = await boot({ MEETY_TRAIL_STORE: "on", MEETY_TRAIL_DIR: dir });
    append({ id: "mt_last" }, 1, { meetingId: "mt_last", kind: "note", body: {} });
    fire({ id: "mt_last" }, 2, "quiet_member", "private", { uttId: 2 }, "private:태은");
    await rt.close();
    expect((await readTrail(dir, "mt_last", "team")).map((e) => e.kind)).toEqual(["note"]);
    expect((await readTrail(dir, "mt_last", "private:태은")).map((e) => e.body.role)).toEqual(["quiet_member"]);
    // 내린 뒤에는 sink를 뗐다
    hold({ id: "mt_last" }, 3, "research", "no_trigger", { uttId: 3 });
    expect(sinkStats().pending).toBe(0);
  }, 30_000);

  it("디스크가 멈추면 내리기는 마저 쓰기를 closeMs(1초)만 기다리고 끝난다", async () => {
    TRAIL.on = true;
    const dir = sub("worker-close-hang");
    const orig = fsp.appendFile.bind(fsp);
    const hang = vi.spyOn(fsp, "appendFile").mockImplementation(((p: Parameters<typeof fsp.appendFile>[0], ...rest: unknown[]) =>
      String(p).startsWith(dir) ? new Promise<void>(() => {}) : (orig as (...a: unknown[]) => Promise<void>)(p, ...rest)) as typeof fsp.appendFile);
    const warn = vi.spyOn(console, "warn");
    const rt = await boot({ MEETY_TRAIL_STORE: "on", MEETY_TRAIL_DIR: dir });
    try {
      append({ id: "mt_hang" }, 1, { meetingId: "mt_hang", kind: "note", body: {} });
      const t = Date.now();
      while (Date.now() - t < 5000 && !hang.mock.calls.some((c) => String(c[0]).startsWith(dir))) await new Promise((r) => setTimeout(r, 20));
      expect(hang.mock.calls.some((c) => String(c[0]).startsWith(dir))).toBe(true); // 쓰기가 시작돼 멈췄다
      append({ id: "mt_hang" }, 2, { meetingId: "mt_hang", kind: "note", body: {} });
      const t0 = performance.now();
      await rt.close();
      const ms = performance.now() - t0;
      expect(ms).toBeGreaterThanOrEqual(TRAIL_STORE_LIMITS.closeMs - 50);
      expect(ms).toBeLessThan(TRAIL_STORE_LIMITS.closeMs + 4000);
      const said = warn.mock.calls.map((c) => String(c[0])).filter((l) => l.startsWith("[trail-store]"));
      expect(said).toHaveLength(1);
      expect(said[0]).toMatch(/^\[trail-store\] 내릴 때 마저 쓰기를 1000ms 안에 못 끝냄 pendingBytes=\d+ errors=0 lost=0$/);
      expect(said[0]).not.toContain(dir);
    } finally {
      hang.mockRestore();
      warn.mockRestore();
      setTrailSink(undefined);
    }
  }, 30_000);
});

describe("저장은 두뇌 길 밖에 있다", () => {
  const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : /\.(ts|tsx)$/.test(e.name) ? [path.join(d, e.name)] : []));
  it("trail-store를 가져오는 곳은 작업자 배선 하나뿐 (두뇌, 화면, 폰 길, 저장소 읽기 어디서도 안 가져온다)", () => {
    const users = ["src", "services", "voice"]
      .filter((d) => fs.existsSync(d))
      .flatMap(walk)
      .filter((f) => !f.endsWith(path.join("live", "trail-store.ts")))
      .filter((f) => /from\s+["'][^"']*trail-store["']|import\(["'][^"']*trail-store["']\)/.test(fs.readFileSync(f, "utf8")));
    expect(users).toEqual([path.join("services", "realtime", "worker.ts")]);
  });
  it("trail-store는 내보내기·화면·모델 쪽 모듈을 가져오지 않는다", () => {
    const src = fs.readFileSync(path.join("src", "lib", "live", "trail-store.ts"), "utf8");
    const imports = [...src.matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1]).sort();
    expect(imports).toEqual(["./trail", "node:crypto", "node:fs/promises", "node:path"]);
  });
});
