// 사건 기록 (src/lib/live/trail.ts, target.md 6절과 10절 S0).
// 꼴, 상한과 넘친 수, 저장(sink)이 멈추거나 던지거나 느려도 두뇌가 내보내는 것과 부름 첫 소리 시각이 그대로인지,
// 일곱 역할이 저마다 참음 코드와 나섬을 하나 이상 남기는지, 스위치를 끄면 아무것도 안 적는지 본다.
// 완결성(판단마다 역할 일곱의 판정)과, 대본 여섯이 안 지나는 자리(입구 갈림, 리서치의 웹·노션 찾기)의 판정과 출력 같음도 본다.
import fs from "node:fs";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { append, ADDED_CODES, completeness, fire, hold, holdChanged, HOLD_CODES, ROLE_CODES, SEVEN_ROLES, SHARED_CODES, setTrailSink, sinkStats, step, TRAIL, trailOf, type TrailEvent } from "../../src/lib/live/trail";
import { onUtterance, shutdownMeetings, startMeeting, subscribe, TIMING, type OutEvent } from "../../src/lib/live/meeting";
import { setLlm } from "../../src/lib/live/llm";
import { onRoleCandidates } from "../../src/lib/live/brain/team-roles";
import { newCandidate } from "../../src/lib/live/brain/conflict";
import { deliver, expireStale, raise } from "../../src/lib/live/brain/speak";
import { onBarge, onRespond, tryDeliver } from "../../src/lib/live/brain/turns";
import type { Meeting } from "../../src/lib/live/brain/state";
import { setTeamLookups } from "../../src/lib/live/team-lookup";
import { BASE_TIMING, goldenPath, installModel, runScript, serialize, setupTeam, type Setup } from "./same-output/harness";
import { scripts } from "./same-output/scripts";
import type { Script } from "./same-output/harness";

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

let setup: Setup;
beforeAll(async () => {
  setup = await setupTeam();
});
const was = { on: TRAIL.on, max: TRAIL.max, floorMax: TRAIL.floorMax, groundMax: TRAIL.groundMax };
afterEach(() => {
  TRAIL.on = was.on;
  TRAIL.max = was.max;
  TRAIL.floorMax = was.floorMax;
  TRAIL.groundMax = was.groundMax;
  setTrailSink(undefined);
});

const SEVEN = ["conflict", "owner_gap", "research", "feedback", "structure", "quiet_member", "suggest"] as const;
const verdicts = (evs: readonly TrailEvent[]) => evs.filter((e) => e.kind === "verdict").map((e) => e.body as { role: string; verdict: "hold" | "fire"; code?: string; form?: string });
// 판정과, 끝 판정 뒤에 같은 후보에 온 일(단계 after)을 판정 꼴로 (역할이 어떤 꼴로 나섰고 어떤 코드로 참았는지 다 보려고)
const outcomes = (evs: readonly TrailEvent[]) => [
  ...verdicts(evs),
  ...evs.filter((e) => e.kind === "step" && e.body.step === "after").map((e) => ({ ...(e.body as { role: string; code?: string; form?: string }), verdict: e.body.then as "hold" | "fire" })),
];

describe("사건 꼴", () => {
  it("seq·at·meetingId·surface·scope·grade·kind·body를 갖고, 얼어 있어 고칠 수 없다", () => {
    const owner = { id: "mt_shape" };
    const a = hold(owner, 1000, "research", "answered_by_human", { uttId: 3 });
    const b = fire(owner, 1005, "quiet_member", "private", { uttId: 4 }, "private:태은");
    const [e1, e2] = trailOf(owner).events;
    expect([a, b]).toEqual([1, 2]);
    expect(e1).toEqual({ seq: 1, at: 1000, meetingId: "mt_shape", surface: "meeting", scope: "team", grade: "self", kind: "verdict", body: { uttId: 3, role: "research", verdict: "hold", code: "answered_by_human" } });
    expect(e2).toMatchObject({ seq: 2, at: 1005, scope: "private:태은", body: { role: "quiet_member", verdict: "fire", form: "private" } });
    expect(Object.isFrozen(e1) && Object.isFrozen(e1.body)).toBe(true);
    expect(() => {
      (e1 as { at: number }).at = 0;
    }).toThrow();
    // parent와 다른 surface·grade
    append(owner, 1010, { surface: "channel", grade: "outside", parent: 1, kind: "note", body: {} });
    expect(trailOf(owner).events[2]).toMatchObject({ seq: 3, surface: "channel", grade: "outside", parent: 1, kind: "note" });
  });

  it("까닭 코드 목록은 닫혀 있고 3절 코드가 먼저 다 들어 있다", () => {
    for (const c of [...Object.values(ROLE_CODES).flat(), ...SHARED_CODES, ...ADDED_CODES]) expect(HOLD_CODES).toContain(c);
    expect(HOLD_CODES.indexOf("self_repair")).toBe(0);
    expect(HOLD_CODES.indexOf(ADDED_CODES[0])).toBeGreaterThan(HOLD_CODES.indexOf("no_ticket"));
  });

  it("기록하는 쪽 객체가 이상해도 던지지 않는다", () => {
    const evil = Object.defineProperty({}, "id", {
      get() {
        throw new Error("x");
      },
    });
    expect(() => hold(evil, 1, "shared", "no_trigger")).not.toThrow();
    expect(() => append(evil, 1, { kind: "x", body: null as unknown as Record<string, unknown> })).not.toThrow();
  });
});

describe("상한과 넘친 수", () => {
  it("상한을 넘으면 새 사건을 버리고 버린 수를 센다 (앞 사건은 그대로)", () => {
    TRAIL.max = 5;
    const owner = { id: "mt_over" };
    for (let i = 0; i < 12; i++) hold(owner, i, "shared", "no_trigger", { i });
    const t = trailOf(owner);
    expect(t.events.length).toBe(5);
    expect(t.overflow).toBe(7);
    expect(t.events.map((e) => e.body.i)).toEqual([0, 1, 2, 3, 4]);
  });

  it("건너뛴 참음(repeats)과 사건이 상한 하나를 같이 쓴다 (repeats가 찬 뒤의 사건도 넘친 수로)", () => {
    TRAIL.max = 3;
    const owner = { id: "mt_cap_shared" };
    for (let i = 1; i <= 3; i++) holdChanged(owner, i, "research", "no_trigger", { uttId: i }); // 사건 1, repeats 2
    hold(owner, 4, "feedback", "minor", { uttId: 4 });
    fire(owner, 5, "feedback", "voice", { uttId: 4 });
    const t = trailOf(owner);
    expect(t.events.length + t.repeats.length).toBe(3);
    expect(t.overflow).toBe(2);
  });

  it("발언권 문 그림자 사건(kind floor)은 따로 센다: 아무리 많아도 역할 판정을 밀어내지 않고, 제 상한에서 넘친 수로", () => {
    TRAIL.max = 3;
    TRAIL.floorMax = 2;
    const owner = { id: "mt_floor_budget" };
    for (let i = 0; i < 5; i++) append(owner, i, { kind: "floor", body: { i } });
    for (let i = 1; i <= 3; i++) hold(owner, 10 + i, "suggest", "flowing", { uttId: i });
    hold(owner, 20, "suggest", "deciding", { uttId: 4 }); // 판정 몫은 3에서 찬다
    const t = trailOf(owner);
    expect(t.events.filter((e) => e.kind === "floor").length).toBe(2);
    expect(t.events.filter((e) => e.kind === "verdict").length).toBe(3);
    expect(t.overflow).toBe(4); // floor 3 + 판정 1
    expect(t.floorOverflow).toBe(3);
  });

  it("sink 묶음도 floor 몫을 따로 둔다: floor가 넘쳐도 판정 사건은 sink로 간다", async () => {
    TRAIL.max = 3;
    TRAIL.floorMax = 2;
    const got: TrailEvent[] = [];
    setTrailSink((b) => void got.push(...b));
    const a = { id: "mt_sink_a" };
    const b = { id: "mt_sink_b" };
    // 회의 둘의 floor가 같은 묶음에 쌓인다 (묶음은 프로세스에 하나)
    for (let i = 0; i < 2; i++) append(a, i, { kind: "floor", body: { i } });
    for (let i = 0; i < 2; i++) append(b, i, { kind: "floor", body: { i } });
    hold(a, 10, "quiet_member", "too_few", { uttId: 1 });
    const before = sinkStats().dropped;
    await new Promise((r) => setTimeout(r, 5));
    expect(got.filter((e) => e.kind === "verdict").length).toBe(1);
    expect(got.filter((e) => e.kind === "floor").length).toBe(2);
    expect(sinkStats().dropped).toBe(before); // 묶음을 비운 뒤라 그대로
  });

  // 검토에서 더함: floor가 판정 몫보다 많이 쌓여도 판정은 sink로 가고, 묶음을 비우거나 sink를 떼면 floor 몫도 처음부터 다시 센다
  it("sink 묶음: floor가 판정 몫(TRAIL.max)보다 많아도 판정이 버려지지 않고, 비운 뒤와 sink를 다시 단 뒤에는 floor 몫이 새로 찬다", async () => {
    TRAIL.max = 2;
    TRAIL.floorMax = 3;
    const got: TrailEvent[] = [];
    const fn = (b: readonly TrailEvent[]) => void got.push(...b);
    setTrailSink(fn);
    const owner = { id: "mt_sink_floor_many" };
    for (let i = 0; i < 3; i++) append(owner, i, { kind: "floor", body: { i } });
    hold(owner, 10, "suggest", "flowing", { uttId: 1 });
    hold(owner, 11, "suggest", "deciding", { uttId: 2 });
    await new Promise((r) => setTimeout(r, 5));
    expect(got.filter((e) => e.kind === "verdict").length).toBe(2);
    expect(got.filter((e) => e.kind === "floor").length).toBe(3);
    // 묶음을 비운 뒤 (같은 프로세스의 다음 묶음)
    const other = { id: "mt_sink_floor_next" };
    for (let i = 0; i < 3; i++) append(other, i, { kind: "floor", body: { i } });
    await new Promise((r) => setTimeout(r, 5));
    expect(got.filter((e) => e.kind === "floor").length).toBe(6);
    // 묶음에 floor가 찬 채로 sink를 떼었다가 다시 달면
    const third = { id: "mt_sink_floor_reattach" };
    for (let i = 0; i < 3; i++) append(third, i, { kind: "floor", body: { i } });
    setTrailSink(undefined);
    setTrailSink(fn);
    const fourth = { id: "mt_sink_floor_reattach2" };
    for (let i = 0; i < 3; i++) append(fourth, i, { kind: "floor", body: { i, after: "reattach" } });
    await new Promise((r) => setTimeout(r, 5));
    expect(got.filter((e) => e.kind === "floor" && e.body.after === "reattach").length).toBe(3);
  });

  // 근거 검사 그림자 사건(kind ground, ground-shadow.ts가 append로 적는다)도 따로 센다. 옛 기록은 판정과 몫 하나를 같이 써서
  // 긴 회의에서 ground가 판정 몫을 다 쓰면 판정이 버려졌다
  it("근거 검사 그림자 사건(kind ground)도 따로 센다: 아무리 많아도 판정을 밀어내지 않고, 제 상한에서 넘친 수로", () => {
    TRAIL.max = 3;
    TRAIL.groundMax = 2;
    const owner = { id: "mt_ground_budget" };
    for (let i = 0; i < 5; i++) append(owner, i, { kind: "ground", body: { i } });
    for (let i = 0; i < 2; i++) append(owner, 5 + i, { kind: "floor", body: { i } });
    for (let i = 1; i <= 3; i++) hold(owner, 10 + i, "suggest", "flowing", { uttId: i });
    hold(owner, 20, "suggest", "deciding", { uttId: 4 }); // 판정 몫은 3에서 찬다
    const t = trailOf(owner);
    expect(t.events.filter((e) => e.kind === "ground").length).toBe(2);
    expect(t.events.filter((e) => e.kind === "verdict").length).toBe(3);
    expect(t.events.filter((e) => e.kind === "floor").length).toBe(2);
    expect(t.overflow).toBe(4); // ground 3 + 판정 1
    expect(t.groundOverflow).toBe(3);
    expect(t.floorOverflow).toBe(0);
  });

  it("sink 묶음도 ground 몫을 따로 둔다: ground가 판정 몫보다 많아도 판정은 sink로 간다", async () => {
    TRAIL.max = 2;
    TRAIL.groundMax = 3;
    const got: TrailEvent[] = [];
    setTrailSink((b) => void got.push(...b));
    const owner = { id: "mt_sink_ground_many" };
    for (let i = 0; i < 3; i++) append(owner, i, { kind: "ground", body: { i } });
    hold(owner, 10, "research", "no_source", { uttId: 1 });
    fire(owner, 11, "research", "card", { uttId: 2, actionId: "r1" });
    const before = sinkStats().dropped;
    await new Promise((r) => setTimeout(r, 5));
    expect(got.filter((e) => e.kind === "verdict").length).toBe(2);
    expect(got.filter((e) => e.kind === "ground").length).toBe(3);
    expect(sinkStats().dropped).toBe(before);
  });

  it("건너뛴 참음(repeats)의 상한은 floor 사건을 세지 않는다", () => {
    TRAIL.max = 2;
    TRAIL.floorMax = 5;
    const owner = { id: "mt_repeat_floor" };
    for (let i = 0; i < 3; i++) append(owner, i, { kind: "floor", body: { i } });
    for (let i = 1; i <= 3; i++) holdChanged(owner, 10 + i, "research", "no_trigger", { uttId: i }); // 사건 1, repeats 1, 넘침 1
    const t = trailOf(owner);
    expect(t.events.filter((e) => e.kind === "verdict").length).toBe(1);
    expect(t.repeats.length).toBe(1);
    expect(t.overflow).toBe(1);
    expect(t.floorOverflow).toBe(0);
  });
});

describe("사건 몸통의 배열", () => {
  it("SEVEN_ROLES는 얼어 있고, 몸통에 넘긴 배열은 적을 때 베껴 얼린다 (넘긴 쪽이 나중에 바꿔도 기록은 그대로)", () => {
    expect(Object.isFrozen(SEVEN_ROLES)).toBe(true);
    const owner = { id: "mt_body_copy" };
    const roles = ["conflict", "owner_gap"];
    hold(owner, 1, "shared", "no_trigger", { uttId: 1, roles });
    hold(owner, 2, "shared", "ended", { uttId: 2, roles: SEVEN_ROLES });
    roles.push("feedback");
    const [e1, e2] = trailOf(owner).events;
    expect(e1.body.roles).toEqual(["conflict", "owner_gap"]);
    expect(Object.isFrozen(e1.body.roles)).toBe(true);
    expect(e2.body.roles).toEqual([...SEVEN_ROLES]);
    expect(e2.body.roles).not.toBe(SEVEN_ROLES);
    expect(Object.isFrozen(e2.body.roles)).toBe(true);
  });
});

// ── 후보마다 끝 상태 하나와 까닭 코드 하나 (target.md 6절) ─────────────
describe("후보의 기록: 확인 기다림, 끊김, 낡음", () => {
  function meetingOf(): Meeting {
    installModel({});
    const m = startMeeting({ spaceId: setup.spaceId, title: "후보 기록", agenda: [], intensity: "mid", participation: 5, participants: ["기헌", "준영", "태은"] });
    const u = { id: 1, t0: 0, t1: 2, text: "부스는 이틀 하기로 했죠.", speaker: "기헌", receivedAt: Date.now() };
    m.utts.push(u);
    return m;
  }
  // 판정과 단계만 (MEETY_FLOOR=shadow, MEETY_GROUND=shadow로 돌리면 같은 actionId의 floor, ground 사건도 남는다)
  const ofCand = (m: Meeting, actionId: string) => trailOf(m).events.filter((e) => e.body.actionId === actionId && e.kind !== "floor" && e.kind !== "ground");

  // 기다림은 판정이 아니다 (후보마다 끝 판정 하나). 단계 wait로 한 번만 적고, 끝 판정은 확인 뒤에 따로 남는다
  it("확인 전인 애매한 말(c.hold)은 기다림 verify_pending 하나만 적는다 (틱마다 되풀이하지 않고 busy도 안 쓰고 판정으로도 안 친다)", () => {
    TRAIL.on = true;
    const m = meetingOf();
    try {
      const c = newCandidate(m, m.utts[0], "conflict", { sentences: ["부스는 사흘로 정했어요."], hold: true });
      c.state = "ready";
      for (let i = 0; i < 4; i++) tryDeliver(m);
      expect(HOLD_CODES).toContain("verify_pending");
      expect(ADDED_CODES).toContain("verify_pending");
      const evs = ofCand(m, c.actionId);
      expect(evs.map((e) => [e.kind, e.body])).toEqual([["step", expect.objectContaining({ role: "conflict", step: "wait", code: "verify_pending", at: "tryDeliver", uttId: 1 })]]);
      expect(evs[0].body).not.toHaveProperty("why");
      expect(evs[0].body).not.toHaveProperty("verdict");
      // 건너뛴 틱은 판정이 아니라 repeats에도 안 남는다
      expect(trailOf(m).repeats.filter((r) => r.code === "verify_pending")).toEqual([]);
      // 확인이 끝나 말하면 그 후보의 판정은 소리 나섬 하나다
      c.verified = true;
      deliver(m, c, "ready");
      expect(ofCand(m, c.actionId).filter((e) => e.kind === "verdict").map((e) => e.body)).toEqual([expect.objectContaining({ role: "conflict", verdict: "fire", form: "voice" })]);
    } finally {
      shutdownMeetings();
      setLlm(null);
    }
  });

  // 옛 기록은 "같은 참음 한 번만"을 역할마다 봐서 둘째 후보의 기다림이 repeats로만 가고 그 후보의 기록(actionId)이 사라졌다
  it("같은 역할의 후보 둘이 같은 기다림을 해도 후보마다 기록이 남는다", () => {
    TRAIL.on = true;
    const m = meetingOf();
    try {
      const a = newCandidate(m, m.utts[0], "conflict", { sentences: ["부스는 사흘로 정했어요."], hold: true });
      a.state = "ready";
      tryDeliver(m);
      a.state = "dropped"; // 앞 후보가 빠진 뒤 같은 역할의 다음 후보가 같은 까닭으로 기다린다
      const b = newCandidate(m, m.utts[0], "conflict", { sentences: ["홍보는 둘이 맡기로 했어요."], hold: true });
      b.state = "ready";
      tryDeliver(m);
      tryDeliver(m);
      // 둘째 후보부터 본다 (옛 기록에서는 여기가 비었다)
      for (const [name, c] of [["둘째", b], ["첫째", a]] as const) expect(ofCand(m, c.actionId).map((e) => [e.body.step, e.body.code]), `${name} 후보`).toEqual([["wait", "verify_pending"]]);
    } finally {
      shutdownMeetings();
      setLlm(null);
    }
  });

  it("holdChanged도 후보의 참음(actionId)은 후보마다 본다: 다른 후보의 같은 코드는 사건으로, 같은 후보의 되풀이만 repeats로", () => {
    const owner = { id: "mt_hold_changed_cand" };
    holdChanged(owner, 1, "conflict", "speaking", { actionId: "a", uttId: 1 });
    holdChanged(owner, 2, "conflict", "speaking", { actionId: "b", uttId: 2 });
    holdChanged(owner, 3, "conflict", "speaking", { actionId: "b", uttId: 3 });
    const t = trailOf(owner);
    expect(t.events.map((e) => e.body.actionId)).toEqual(["a", "b"]);
    expect(t.repeats).toEqual([{ role: "conflict", code: "speaking", uttId: 3 }]);
  });

  it("손든 뒤 사람이 거절하거나 받은 후보도 끝 판정은 손 나섬 하나다 (거절과 받아 말함은 단계 after, parent는 손 나섬)", () => {
    TRAIL.on = true;
    const m = meetingOf();
    try {
      const no = newCandidate(m, m.utts[0], "owner_gap", { sentences: ["누가 맡을까요?"], verified: true });
      raise(m, no, "cooldown");
      expect(onRespond(m, no.actionId, false)).toBe(true);
      const yes = newCandidate(m, m.utts[0], "feedback", { sentences: ["이틀이면 재고가 남을 수 있어요."], verified: true });
      raise(m, yes);
      expect(onRespond(m, yes.actionId, true)).toBe(true);
      for (const [c, then] of [
        [no, { then: "hold", code: "dismissed" }],
        [yes, { then: "fire", form: "voice", via: "respond" }],
      ] as const) {
        const evs = ofCand(m, c.actionId);
        expect(evs.map((e) => e.kind)).toEqual(["verdict", "step"]);
        expect(evs[0].body).toMatchObject({ verdict: "fire", form: "hand" });
        expect(evs[1].body).toMatchObject({ step: "after", role: c.kind, uttId: 1, ...then });
        expect(evs[1].body).not.toHaveProperty("verdict");
        expect(evs[1].parent).toBe(evs[0].seq);
      }
      expect(completeness(trailOf(m)).candidates).toEqual({ final: 2, twice: 0 });
    } finally {
      shutdownMeetings();
      setLlm(null);
    }
  });

  it("끝 판정을 넘쳐서 못 적은 후보에 뒤의 판정이 와도 끝 판정이 되지 않는다 (after, parent 없음)", () => {
    TRAIL.max = 1;
    const owner = { id: "mt_final_overflow" };
    hold(owner, 1, "shared", "no_trigger", { uttId: 1 });
    fire(owner, 2, "conflict", "hand", { actionId: "x", uttId: 1 }); // 넘침
    TRAIL.max = 5;
    hold(owner, 3, "conflict", "dismissed", { actionId: "x", uttId: 1 });
    const t = trailOf(owner);
    expect(t.overflow).toBe(1);
    expect(t.events.map((e) => [e.kind, e.body.step ?? e.body.verdict, e.parent])).toEqual([
      ["verdict", "hold", undefined],
      ["step", "after", undefined],
    ]);
  });

  it("소리로 나간 뒤 끊긴 후보는 끝 상태가 소리 나섬 하나다 (끊김은 판정이 아닌 단계 barge_in)", () => {
    TRAIL.on = true;
    const m = meetingOf();
    try {
      const c = newCandidate(m, m.utts[0], "feedback", { sentences: ["이틀이면 재고가 남을 수 있어요."], verified: true });
      c.state = "ready";
      deliver(m, c, "ready");
      onBarge(m, undefined, undefined, c.actionId);
      expect(c.state).toBe("cancelled");
      const evs = ofCand(m, c.actionId);
      expect(evs.filter((e) => e.kind === "verdict").map((e) => e.body)).toEqual([expect.objectContaining({ role: "feedback", verdict: "fire", form: "voice" })]);
      expect(evs.filter((e) => e.kind === "step").map((e) => e.body)).toEqual([expect.objectContaining({ role: "feedback", step: "barge_in", uttId: 1, respeak: false })]);
    } finally {
      shutdownMeetings();
      setLlm(null);
    }
  });

  it("일찍 끊겨 다시 말할 후보도 끊긴 후보의 판정은 소리 나섬 하나이고, 단계에 respeak가 참으로 남는다", () => {
    TRAIL.on = true;
    const m = meetingOf();
    try {
      const c = newCandidate(m, m.utts[0], "feedback", { sentences: ["이틀이면 재고가 남을 수 있어요.", "사흘이면 어떨까요?"], verified: true });
      c.state = "ready";
      deliver(m, c, "ready");
      onBarge(m, 0, undefined, c.actionId);
      clearTimeout(m.pendingBarge?.timer);
      expect(m.pendingBarge?.cand).toBe(c);
      const evs = ofCand(m, c.actionId);
      expect(evs.filter((e) => e.kind === "verdict").map((e) => e.body)).toEqual([expect.objectContaining({ role: "feedback", verdict: "fire", form: "voice" })]);
      expect(evs.filter((e) => e.kind === "step").map((e) => e.body)).toEqual([expect.objectContaining({ role: "feedback", step: "barge_in", uttId: 1, respeak: true })]);
    } finally {
      shutdownMeetings();
      setLlm(null);
    }
  });

  it("낡아 버린 후보: 생각(준비) 중이던 어긋남은 stale_think, 준비된 말과 역할 빈칸은 stale_turns", () => {
    TRAIL.on = true;
    const m = meetingOf();
    try {
      const thinking = newCandidate(m, m.utts[0], "conflict", { sentences: [] }); // preparing (준비 호출 중)
      const owner = newCandidate(m, m.utts[0], "owner_gap", { sentences: ["누가 맡을까요?"], verified: true }); // preparing (담당 없는 한 마디를 기다림)
      const ready = newCandidate(m, m.utts[0], "suggest", { sentences: ["포스터를 두 장 붙여요."], verified: true });
      ready.state = "ready";
      for (let i = 2; i <= 5; i++) m.utts.push({ id: i, t0: i * 3, t1: i * 3 + 2, text: `다른 이야기 ${i}번이에요.`, speaker: "준영", receivedAt: Date.now() });
      expireStale(m);
      const code = (c: { actionId: string }) => ofCand(m, c.actionId).map((e) => e.body.code);
      expect(code(thinking)).toEqual(["stale_think"]);
      expect(code(owner)).toEqual(["stale_turns"]);
      expect(code(ready)).toEqual(["stale_turns"]);
      expect([thinking, owner, ready].map((c) => c.state)).toEqual(["cancelled", "cancelled", "cancelled"]);
    } finally {
      shutdownMeetings();
      setLlm(null);
    }
  });
});

describe("스위치", () => {
  it("끄면 회의 하나를 다 돌려도 아무것도 안 적는다", async () => {
    TRAIL.on = false;
    for (const s of scripts(setup)) {
      const { meeting } = await runScript(s, setup);
      expect(trailOf(meeting).events.length).toBe(0);
    }
  }, 60_000);
});

describe("일곱 역할의 참음과 나섬", () => {
  it("대본 여섯 개를 기록을 켜고 돌리면 역할마다 참음 코드 하나 이상, 나섬 하나 이상", async () => {
    TRAIL.on = true;
    const all: ReturnType<typeof verdicts> = [];
    for (const s of scripts(setup)) {
      const { meeting } = await runScript(s, setup);
      const t = trailOf(meeting);
      expect(t.overflow).toBe(0);
      expect(t.errors).toBe(0);
      for (const e of t.events) expect(e.meetingId).toBe(meeting.id);
      all.push(...outcomes(t.events)); // 갈등 구조의 손은 카드 나섬(끝 판정) 뒤의 after 단계로 남는다
    }
    for (const v of all) if (v.verdict === "hold") expect(HOLD_CODES).toContain(v.code);
    const table = Object.fromEntries(SEVEN.map((r) => [r, { hold: [...new Set(all.filter((v) => v.role === r && v.verdict === "hold").map((v) => v.code))].sort(), fire: [...new Set(all.filter((v) => v.role === r && v.verdict === "fire").map((v) => v.form))].sort() }]));
    for (const r of SEVEN) {
      expect(table[r].hold.length, `${r} 참음`).toBeGreaterThan(0);
      expect(table[r].fire.length, `${r} 나섬`).toBeGreaterThan(0);
    }
    // 대본이 정한 자리의 코드 (scripts.ts 주석)
    expect(table.conflict.hold).toEqual(expect.arrayContaining(["dup", "check_fail"]));
    expect(table.conflict.fire).toEqual(expect.arrayContaining(["voice", "hand"]));
    expect(table.owner_gap.hold).toEqual(expect.arrayContaining(["not_action", "owner_named"]));
    expect(table.owner_gap.fire).toContain("hand");
    expect(table.research.hold).toEqual(expect.arrayContaining(["cooldown", "addressed"]));
    expect(table.research.fire).toContain("card");
    expect(table.feedback.hold).toEqual(expect.arrayContaining(["objection_raised", "no_source", "role_off"]));
    expect(table.feedback.fire).toContain("voice");
    expect(table.structure.hold).toEqual(expect.arrayContaining(["cooldown", "role_off"]));
    expect(table.structure.fire).toEqual(expect.arrayContaining(["card", "hand"]));
    expect(table.quiet_member.hold).toEqual(expect.arrayContaining(["too_early", "once"]));
    expect(table.quiet_member.fire).toContain("private");
    expect(table.suggest.hold).toEqual(expect.arrayContaining(["flowing", "cooldown", "model_none", "role_off"]));
    expect(table.suggest.fire).toEqual(expect.arrayContaining(["voice", "card"]));
    // 같이 걸리는 참음 (shared)
    expect(all.some((v) => v.role === "shared" && v.verdict === "hold" && v.code === "no_trigger")).toBe(true);
  }, 60_000);

  // golden 대본 C의 "포스터는 언제 붙였더라?"는 지식 공백 꼴(isKnowledgeGap)에 안 걸려 사람이 먼저 답한 리서치 참음이 안 나온다.
  // golden은 다시 만들지 않으니 기록만 보는 짧은 대본을 따로 돌린다
  it("리서치: 물음 뒤 사람이 먼저 답하면 answered_by_human", async () => {
    TRAIL.on = true;
    const s: Script = {
      name: "x-research-answered",
      title: "리서치 참음",
      participation: 5,
      participants: ["기헌", "준영", "태은"],
      agenda: [],
      model: {},
      steps: [
        { say: "부스 이야기 시작할게요.", who: "기헌" },
        { say: "부스 운영은 며칠이었지?", who: "준영" },
        { say: "2일이에요.", who: "태은" },
        { gap: 1600, after: 3000 },
        { end: true },
      ],
    };
    const { meeting, capture } = await runScript(s, setup);
    const v = verdicts(trailOf(meeting).events);
    expect(v).toContainEqual(expect.objectContaining({ role: "research", verdict: "hold", code: "answered_by_human" }));
    expect(capture.log.some((e) => "call" in e && e.call.route === "research")).toBe(false); // 찾지 않았다
  }, 60_000);

  // golden 대본 C에서 격한 말은 3분 쉼 안에 나와 cooldown이 먼저 걸린다. 쉼 없이 격한 말이 낀 맞섬을 따로 돌린다
  it("갈등 구조: 맞서는 말이 셋이어도 격한 말이 끼면 heated", async () => {
    TRAIL.on = true;
    const s: Script = {
      name: "x-structure-heated",
      title: "갈등 구조 참음",
      participation: 5,
      participants: ["기헌", "준영", "태은"],
      agenda: [],
      model: {},
      steps: [
        { say: "근데 커피는 따뜻한 것도 팔아야죠.", who: "준영" },
        { say: "왜 자꾸 그래요, 커피는 아이스가 잘 팔려요.", who: "기헌" },
        { say: "아니 커피는 따뜻한 게 더 남아요.", who: "준영" },
        { say: "그래도 커피는 아이스예요.", who: "기헌" },
        { end: true },
      ],
    };
    const { meeting, capture } = await runScript(s, setup);
    expect(verdicts(trailOf(meeting).events)).toContainEqual(expect.objectContaining({ role: "structure", verdict: "hold", code: "heated" }));
    expect(capture.log.some((e) => "call" in e && e.call.route === "structure")).toBe(false);
  }, 60_000);
});

// 까닭 코드를 고르느라 두뇌 상태를 바꾸는 함수(canThink: 쉼이 끝났으면 건강을 바꾸고 status를 내보낸다)를 부르면 안 된다.
// 갈등 구조 쉼 안에 watch 역할 후보가 오면 옛 코드는 canThink를 부르지 않는다 (|| 앞에서 끝남). 스위치를 끄든 켜든 그대로여야 한다
describe("까닭 코드를 고르는 것이 두뇌 상태를 바꾸지 않는다", () => {
  for (const on of [false, true]) {
    it(`갈등 구조 쉼 + 판단 쉼이 끝난 때의 watch 역할 후보 (기록 ${on ? "켬" : "끔"}): status를 안 내고 건강도 그대로`, () => {
      TRAIL.on = on;
      installModel({}); // 가짜 모델 (바깥으로 안 나간다)
      const m = startMeeting({ spaceId: setup.spaceId, title: "쉼 끝", agenda: [], intensity: "mid", participation: 5, participants: ["기헌", "준영", "태은"] });
      try {
        const out: OutEvent[] = [];
        subscribe(m, (ev) => out.push(ev));
        onUtterance(m, { id: 1, t0: 0, t1: 2, text: "근데 커피는 따뜻한 것도 팔아야죠.", speaker: "준영" });
        m.health.state = "paused";
        m.health.pausedUntil = Date.now() - 1; // 쉼은 끝났지만 아직 아무도 canThink를 안 부름
        m.lastStructureAt = Date.now(); // 갈등 구조 3분 쉼 안
        const before = out.length;
        onRoleCandidates(m, m.utts[m.utts.length - 1], [{ kind: "structure", text: "두 입장을 정리" }]);
        expect(out.slice(before).filter((e) => e.type === "status")).toEqual([]);
        expect(m.health.state).toBe("paused");
        expect(m.roleLog.at(-1)?.note).toBe("갈등 구조 쉼");
        if (on) expect(verdicts(trailOf(m).events)).toContainEqual(expect.objectContaining({ role: "structure", verdict: "hold", code: "cooldown" }));
      } finally {
        shutdownMeetings();
        setLlm(null);
      }
    });
  }
});

describe("저장(sink)이 멈추거나 던지거나 느려도 두뇌가 내보내는 것은 그대로", () => {
  const sinks: Record<string, () => (b: readonly TrailEvent[]) => unknown> = {
    hang: () => () => new Promise(() => {}),
    throw: () => () => {
      throw new Error("sink 고장");
    },
    reject: () => () => Promise.reject(new Error("sink 거절")),
    slow2s: () => () => new Promise((r) => setTimeout(r, 2000)),
  };
  for (const [name, make] of Object.entries(sinks)) {
    it(`${name}: 대본 A·D의 사건과 모델 호출이 golden과 글자 그대로`, async () => {
      TRAIL.on = true;
      let got = 0;
      const sink = make();
      setTrailSink((b) => {
        got += b.length;
        return sink(b);
      });
      for (const s of scripts(setup).filter((x) => x.name === "a-conflict-call-end" || x.name === "d-quiet-suggest")) {
        const { capture } = await runScript(s, setup);
        expect(serialize(capture)).toBe(fs.readFileSync(goldenPath(s.name), "utf8"));
      }
      expect(got).toBeGreaterThan(0); // sink가 실제로 불렸다
    }, 60_000);
  }

  // 진짜 시계: 부름 첫 소리(answer speak)가 나가는 시각. 기록 끔과 견줘 20ms 넘게 늦으면 멈출 조건 (target.md 12절 10행)
  async function firstAnswerMs(trailOn: boolean, sink?: (b: readonly TrailEvent[]) => unknown): Promise<number> {
    TRAIL.on = trailOn;
    setTrailSink(sink);
    Object.assign(TIMING, structuredClone(BASE_TIMING));
    installModel({ answer: [{ when: "홍보 예산", text: `홍보 예산은 30만 원으로 적혀 있어요.\n근거: ${setup.F("홍보 예산")}` }] });
    const m = startMeeting({ spaceId: setup.spaceId, title: "부름 시각", agenda: [], intensity: "mid", participation: 7, docIds: [setup.docId], participants: ["기헌", "준영", "태은"] });
    try {
      await m.templatesReady;
      // 앞 말 몇 개로 기록을 채워 둔다 (기록 켠 판은 sink로 넘길 사건이 쌓인다)
      for (let i = 1; i <= 3; i++) onUtterance(m, { id: i, t0: i * 3, t1: i * 3 + 2, text: `진행 이야기 ${i}번이에요.`, speaker: "기헌" });
      await new Promise((r) => setTimeout(r, 30));
      const first = new Promise<number>((resolve) => {
        subscribe(m, (ev: OutEvent) => {
          if (ev.type === "speak" && ev.kind === "answer") resolve(performance.now());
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
    }
  }

  it("부름 첫 소리 시각: 기록 끔과 견줘 멈춘·던지는·느린 sink 모두 20ms 안", async () => {
    const median = async (on: boolean, sink?: (b: readonly TrailEvent[]) => unknown) => {
      const xs: number[] = [];
      for (let i = 0; i < 5; i++) xs.push(await firstAnswerMs(on, sink));
      return xs.sort((a, b) => a - b)[2];
    };
    const base = await median(false);
    expect(base).toBeLessThan(1000); // 부름 대답이 실제로 나왔다
    for (const [name, make] of Object.entries(sinks)) {
      // sink가 불린 수를 세고, 그 사이 sink 오류 수가 얼마나 늘었는지 본다: 던지거나 거절하는 sink는 부를 때마다 하나, 멈추거나 느린 sink는 0
      const inner = make();
      let calls = 0;
      const errorsBefore = sinkStats().errors;
      const ms = await median(true, (b) => {
        calls++;
        return inner(b);
      });
      await new Promise((r) => setTimeout(r, 0)); // 거절 처리(마이크로태스크)까지 돈다
      expect(ms - base, `${name}: ${ms.toFixed(1)}ms vs 끔 ${base.toFixed(1)}ms`).toBeLessThan(20);
      expect(calls, `${name}: sink가 불림`).toBeGreaterThan(0);
      expect(sinkStats().errors - errorsBefore, `${name}: sink 오류 수`).toBe(name === "throw" || name === "reject" ? calls : 0);
    }
  }, 60_000);
});

// ── 완결성 (trail.ts completeness) ─────────────────────────────
describe("완결성: 판단마다 역할 일곱의 판정", () => {
  it("순수 함수: 역할 판정, shared의 roles, 건너뛴 참음(repeats), 닫힌 목록 밖 코드, 발화 번호 없는 판정", () => {
    const owner = { id: "mt_complete" };
    hold(owner, 1, "research", "no_trigger", { uttId: 1 });
    holdChanged(owner, 2, "quiet_member", "too_early", { uttId: 1 });
    holdChanged(owner, 3, "quiet_member", "too_early", { uttId: 2 }); // 사건 대신 repeats
    hold(owner, 4, "shared", "no_trigger", { uttId: 2, roles: ["conflict", "owner_gap", "feedback"] });
    hold(owner, 5, "shared", "addressed", { uttId: 3 }); // roles 없는 shared는 어느 역할에도 안 센다
    hold(owner, 6, "suggest", "no_trigger", { uttId: 3 });
    fire(owner, 7, "suggest", "card", { uttId: 3 }); // 같은 판단에 참음과 나섬이 있으면 나섬
    hold(owner, 8, "structure", "made_up" as never, { uttId: 3 }); // 닫힌 목록 밖 코드는 판정으로 안 친다
    hold(owner, 9, "feedback", "judge_failed", { at: "watch" }); // 발화 번호 없음
    step(owner, 10, "research", "search_start", { uttId: 4, via: "web" }); // 단계는 판정이 아니다
    const t = trailOf(owner);
    expect(t.repeats).toEqual([{ role: "quiet_member", code: "too_early", uttId: 2 }]);
    const c = completeness(t, [1, 2, 3, 4]);
    expect(c.judgements).toBe(4);
    expect(c.unattributed).toBe(1);
    expect(c.roles.research).toEqual({ judged: 1, none: 3, fire: 0, hold: 1 });
    expect(c.roles.quiet_member).toEqual({ judged: 2, none: 2, fire: 0, hold: 2 });
    expect(c.roles.conflict).toEqual({ judged: 1, none: 3, fire: 0, hold: 1 });
    expect(c.roles.suggest).toEqual({ judged: 1, none: 3, fire: 1, hold: 0 });
    expect(c.roles.structure.judged).toBe(0);
    expect(c.roles.feedback.judged).toBe(1); // uttId 2의 shared roles
  });

  // 쓰는 차례와 상관없이 나섬이 이긴다 (나섬 뒤에 참음이 와도 그 판단은 나섬)
  it("같은 판단에 나섬이 먼저 오고 참음이 뒤에 와도 나섬으로 센다 (역할 판정, shared의 roles, repeats 모두)", () => {
    const owner = { id: "mt_fire_first" };
    fire(owner, 1, "suggest", "card", { uttId: 1 });
    hold(owner, 2, "suggest", "no_trigger", { uttId: 1 });
    fire(owner, 3, "conflict", "voice", { uttId: 2 });
    hold(owner, 4, "shared", "echo_input", { uttId: 2, roles: ["conflict"] });
    fire(owner, 5, "research", "card", { uttId: 3 });
    holdChanged(owner, 6, "research", "no_trigger", { uttId: 2 });
    holdChanged(owner, 7, "research", "no_trigger", { uttId: 3 }); // repeats
    const t = trailOf(owner);
    expect(t.repeats).toEqual([{ role: "research", code: "no_trigger", uttId: 3 }]);
    const c = completeness(t);
    expect(c.roles.suggest).toEqual({ judged: 1, none: 2, fire: 1, hold: 0 });
    expect(c.roles.conflict).toEqual({ judged: 1, none: 2, fire: 1, hold: 0 });
    expect(c.roles.research).toEqual({ judged: 2, none: 1, fire: 1, hold: 1 });
  });

  // 기록은 같은 후보의 둘째 판정을 단계 after로 적어서 twice가 늘 0이다. 그래서 손으로 짠 기록으로 그 줄이 실제로 세는지 본다
  // (세는 줄이 빠지면 "끝 판정이 둘"인 기록을 놓친다. 예전 꼴의 기록이나 다른 쓰는 쪽이 만든 기록을 읽을 때)
  it("같은 후보에 끝 판정이 또 있으면 twice로 센다 (손으로 짠 기록)", () => {
    let seq = 0;
    const v = (body: Record<string, unknown>, kind = "verdict"): TrailEvent => Object.freeze({ seq: ++seq, at: seq, meetingId: "mt_twice", surface: "meeting", scope: "team", grade: "self", kind, body: Object.freeze(body) });
    const events: TrailEvent[] = [
      v({ role: "conflict", verdict: "fire", form: "hand", uttId: 1, actionId: "a1" }),
      v({ role: "conflict", verdict: "hold", code: "dismissed", uttId: 2, actionId: "a1" }), // 같은 후보의 둘째 끝 판정
      v({ role: "conflict", step: "after", then: "fire", form: "voice", uttId: 3, actionId: "a1" }, "step"), // 단계는 안 센다
      v({ role: "research", verdict: "hold", code: "no_trigger", uttId: 1, actionId: "b1" }),
      v({ role: "research", verdict: "fire", form: "card", actionId: "b1" }), // 발화 번호 없어도 후보로는 센다
      v({ role: "research", verdict: "fire", form: "card", uttId: 4, actionId: "b1" }), // 셋째
      v({ role: "suggest", verdict: "fire", form: "card", uttId: 4, actionId: "c1" }),
      v({ role: "suggest", verdict: "maybe", uttId: 5, actionId: "c1" }), // 나섬도 참음도 아닌 것은 끝 판정이 아니다
      v({ role: "feedback", verdict: "hold", code: "minor", uttId: 5 }), // actionId 없음
    ];
    const t = { events, repeats: [], overflow: 0, floorOverflow: 0, groundOverflow: 0, errors: 0 };
    expect(completeness(t).candidates).toEqual({ final: 3, twice: 3 });
    // 후보마다 하나씩이면 0
    expect(completeness({ ...t, events: [events[0], events[3], events[6]] }).candidates).toEqual({ final: 3, twice: 0 });
  });

  it("건너뛴 참음도 상한에 들고, 넘치면 넘친 수로 센다", () => {
    TRAIL.max = 3;
    const owner = { id: "mt_repeat_over" };
    for (let i = 1; i <= 6; i++) holdChanged(owner, i, "research", "no_trigger", { uttId: i });
    const t = trailOf(owner);
    expect(t.events.length + t.repeats.length).toBe(3);
    expect(t.overflow).toBe(3);
  });

  // 대본 여섯의 판단(발화)마다 역할 일곱의 판정 수. 이 표가 바뀌면 참는 자리가 늘거나 준 것이다
  // 제안·추천의 d 2곳은 아이디어를 찾는 말이다: 막힌 말이 이어지면 판정(카드 또는 쉼)이 그 막힌 말 쪽에 남고, 찾는 말 쪽에는 안 남는다
  const EXPECTED: Record<string, { judgements: number; none: Partial<Record<(typeof SEVEN_ROLES)[number], number>> }> = {
    "a-conflict-call-end": { judgements: 8, none: {} },
    "b-card-feedback-owner": { judgements: 9, none: {} },
    "c-research-structure": { judgements: 13, none: {} },
    "d-quiet-suggest": { judgements: 37, none: { suggest: 2 } },
    "e-agent-plan": { judgements: 3, none: {} },
    "f-low-dial": { judgements: 9, none: {} },
  };
  it("대본 여섯: 판정 없는 판단의 수가 표와 같다", async () => {
    TRAIL.on = true;
    for (const s of scripts(setup)) {
      const { meeting } = await runScript(s, setup);
      const c = completeness(trailOf(meeting), meeting.utts.map((u) => u.id));
      const want = EXPECTED[s.name];
      expect(c.judgements, s.name).toBe(want.judgements);
      expect(c.unattributed, s.name).toBe(0);
      for (const r of SEVEN_ROLES) expect(c.roles[r].none, `${s.name} ${r}`).toBe(want.none[r] ?? 0);
    }
  }, 60_000);
});

// ── 대본 여섯이 안 지나는 기록 자리: 판정이 남고, 기록을 켜도 내보내는 것과 모델 입력은 글자 그대로 ──
describe("입구 갈림과 리서치의 웹·노션 찾기", () => {
  async function bothWays(s: Script) {
    TRAIL.on = false;
    const off = await runScript(s, setup);
    expect(trailOf(off.meeting).events.length).toBe(0);
    TRAIL.on = true;
    const on = await runScript(s, setup);
    expect(serialize(on.capture)).toBe(serialize(off.capture));
    return { verdicts: verdicts(trailOf(on.meeting).events) as Array<Record<string, unknown>>, events: trailOf(on.meeting).events, capture: on.capture };
  }

  it("입구: 미티 말이 되돌아옴, 부름 길, 참여자가 아닌 목소리의 설정 명령, 빈 말", async () => {
    const s: Script = {
      name: "x-entry-gates",
      title: "입구 갈림",
      participation: 5,
      participants: ["기헌", "준영", "태은"],
      agenda: [],
      model: {},
      steps: [
        { say: "부스 이야기 시작할게요.", who: "기헌" },
        { say: "미티야, 홍보 예산 얼마였지?", who: "준영", after: 2000 },
        { say: "기록에는 그렇게 되어 있어요.", who: "태은", echo: true },
        { say: "미티야, 끼어들지 마.", who: "손님" },
        { say: "   ", who: "기헌" },
        { end: true },
      ],
    };
    const { verdicts: v } = await bothWays(s);
    const shared = v.filter((x) => x.role === "shared");
    expect(shared).toContainEqual(expect.objectContaining({ uttId: 2, code: "addressed", by: "fast_call" }));
    expect(shared).toContainEqual(expect.objectContaining({ uttId: 3, code: "echo_input", by: "mine", roles: SEVEN_ROLES }));
    expect(shared).toContainEqual(expect.objectContaining({ uttId: 4, code: "unknown_speaker", by: "settings" }));
    expect(shared).toContainEqual(expect.objectContaining({ uttId: 5, code: "no_trigger", by: "empty", roles: SEVEN_ROLES }));
  }, 60_000);

  it("입구: 회의가 끝난 뒤 들어온 말은 shared ended (일곱 역할 모두)", () => {
    TRAIL.on = true;
    installModel({});
    const m = startMeeting({ spaceId: setup.spaceId, title: "끝난 뒤", agenda: [], intensity: "mid", participation: 5, participants: ["기헌", "준영", "태은"] });
    try {
      m.ended = true;
      onUtterance(m, { id: 7, t0: 0, t1: 2, text: "하나 더 있어요.", speaker: "기헌" });
      expect(verdicts(trailOf(m).events)).toEqual([expect.objectContaining({ uttId: 7, role: "shared", code: "ended", roles: SEVEN_ROLES })]);
    } finally {
      shutdownMeetings();
      setLlm(null);
    }
  });

  it("리서치 웹 찾기: 시작 단계와, 찾았는데 쓸 게 없으면 no_source (via web)", async () => {
    const s: Script = {
      name: "x-research-web",
      title: "리서치 웹",
      participation: 5,
      participants: ["기헌", "준영", "태은"],
      agenda: [],
      model: { research: [{ when: "하루 매출", text: "웹: 다른 학교 축제 부스 하루 매출" }] },
      steps: [
        { say: "부스 이야기 시작할게요.", who: "기헌" },
        { say: "다른 학교 축제 부스 하루 매출은 보통 얼마였지?", who: "준영" },
        { gap: 1600, after: 4000 },
        { end: true },
      ],
    };
    const { verdicts: v, events } = await bothWays(s);
    expect(events.filter((e) => e.kind === "step").map((e) => e.body)).toContainEqual(expect.objectContaining({ role: "research", step: "search_start", via: "web", uttId: 2 }));
    expect(v).toContainEqual(expect.objectContaining({ role: "research", verdict: "hold", code: "no_source", via: "web", uttId: 2 }));
  }, 60_000);

  it("리서치 노션 찾기: 시작 단계와, 페이지는 찾았지만 답이 없으면 no_source (via notion)", async () => {
    setTeamLookups(setup.spaceId, [{ id: "notion", name: "노션", search: async () => ({ found: [{ title: "부스 메모", url: "notion-page-x", path: "", text: "부스 메모" }], calls: 1, ms: 5 }) }]);
    try {
      const s: Script = {
        name: "x-research-notion",
        title: "리서치 노션",
        participation: 5,
        participants: ["기헌", "준영", "태은"],
        agenda: [],
        model: {},
        steps: [
          { say: "부스 이야기 시작할게요.", who: "기헌" },
          { say: "부스 운영 시간이 언제였지?", who: "준영" },
          { gap: 1600, after: 4000 },
          { end: true },
        ],
      };
      const { verdicts: v, events } = await bothWays(s);
      expect(events.filter((e) => e.kind === "step").map((e) => e.body)).toContainEqual(expect.objectContaining({ role: "research", step: "search_start", via: "notion", uttId: 2 }));
      expect(v).toContainEqual(expect.objectContaining({ role: "research", verdict: "hold", code: "no_source", via: "notion", by: "notion_no_answer", uttId: 2 }));
    } finally {
      setTeamLookups(setup.spaceId, []);
    }
  }, 60_000);
});
