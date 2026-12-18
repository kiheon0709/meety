// 발언권 문 순수 함수 (src/lib/live/floor.ts, target.md 5절과 9절) 시험. 모델을 부르지 않는다.
// (a)~(f)는 씨앗 난수로 만든 임의 입력과 사건 줄 위의 속성 시험이고, (g)는 CURRENT 설정이 지금 두뇌의 진짜 함수
// (turns.ts tryDeliver, onGap, speak.ts expireStale)와 같은 답을 내는지 손으로 만든 회의에서 견준다.
// 일곱 역할: 소리 슬롯을 쓰는 여섯(conflict, owner_gap, feedback, structure, research, suggest)은 (g)의 임의 견주기에
// (다이얼을 바꿔 카드나 꺼짐 채널이 된 준비된 후보 포함), 조용한 멤버(quiet_member)는 사설 꼴이라 (g)의 손으로 적은 경우와
// expireStale, onBarge 견주기에 든다. (h)는 이미 나간 것(끊긴 소리 onBarge, 낮춰 다시 내는 keepConflictAsHand)을 진짜 함수와 견주고,
// (i)는 15절(15-3, 15-7, 15-8)이 TARGET에 들어갔는지 본다.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CURRENT,
  TARGET,
  EMPTY_TALLY,
  FLOOR_CODES,
  FLOOR_STATES,
  FLOOR_TABLE,
  OUT_CODES,
  RUNG,
  cellOf,
  checkTicket,
  cooldownScaleOf,
  decideFloor,
  floorState,
  tallyTicket,
  ticketFor,
  type FloorConfig,
  type FloorDecision,
  type FloorForm,
  type FloorInput,
} from "../../src/lib/live/floor";
import { GAP_MS, type RoleKind } from "../../src/lib/live/contract";
import { profileOf } from "../../src/lib/live/roles";
import { GAP_FRESH_MS, STALE_AFTER, TIMING, type Candidate } from "../../src/lib/live/brain/state";
import { RESPEAK_UNDER_MS, MS_PER_CHAR, neededGap, onBarge, setIntensity } from "../../src/lib/live/brain/turns";
import { KEEP_AS_HAND_MS, keepConflictAsHand } from "../../src/lib/live/brain/speak";
import { floorInputOf } from "../../src/lib/live/floor-shadow";
import { setLlm } from "../../src/lib/live/llm";
import { makeRng, type Rng } from "./floor/rng";
import { randomConfig, randomInput, startWorld, step, type World } from "./floor/gen";
import { BACKCHANNEL_TEXT, FINISHED_TEXT, NOW, UNFINISHED_TEXT, formFor, runExpire, runToday, setUp, type TodayCase, type TodayOutcome } from "./floor/today";

const F = FINISHED_TEXT;
const U = UNFINISHED_TEXT;
const B = BACKCHANNEL_TEXT;
// 손으로 적은 입력의 시각. 쿨다운은 cooldownSince 0부터 세므로 회의가 충분히 지난 때로 둔다
const T = 100_000_000;
const SEEDS = Array.from({ length: 12 }, (_, i) => 1009 * (i + 1));
const CONFIGS: FloorConfig[] = [CURRENT, TARGET];
const deepFreeze = <T>(x: T): T => {
  if (x && typeof x === "object" && !Object.isFrozen(x)) {
    Object.freeze(x);
    for (const v of Object.values(x as object)) deepFreeze(v);
  }
  return x;
};
const BLOCKED_FOR_SOUND = new Set(["human", "handed", "quiet", "meety", "presentation"]);
// 이 상태에서 새 손을 들면 안 되나 (설정에 따라)
const handBlocked = (state: string, cfg: FloorConfig) => state === "handed" || state === "meety" || state === "presentation" || (state === "human" && !cfg.handWhileSpeaking) || (state === "quiet" && !cfg.handWhileQuiet);
const isOutAct = (a: string) => a === "pass" || a === "sound" || a === "hand" || a === "card" || a === "private";

// (e) 결정 하나가 지켜야 할 것
function checkDecision(d: FloorDecision, input: FloorInput) {
  expect(FLOOR_CODES).toContain(d.code);
  expect(d.code).not.toBe("no_ticket"); // 표 없음은 내보내는 쪽 코드다
  expect(FLOOR_STATES).toContain(d.state);
  if (d.act === "pass") {
    expect(OUT_CODES.has(d.code)).toBe(true);
    expect(d.retry).toBeNull();
    return;
  }
  // 나간 결정: 들어온 칸 그대로면 나감 코드, 내려갔으면 내려간 까닭
  if (isOutAct(d.act)) {
    expect(d.form).toBe(d.act);
    const lowered = RUNG[d.form] > RUNG[input.form];
    expect(OUT_CODES.has(d.code)).toBe(!lowered);
  } else {
    expect(OUT_CODES.has(d.code)).toBe(false);
  }
  // 다시 볼 때
  if (d.act === "sound" || d.act === "card" || d.act === "private" || d.act === "drop") expect(d.retry).toBeNull();
  if (d.act === "hand" && d.retry) {
    expect(d.retry.on).toBe("time");
    expect(d.retry.at!).toBeGreaterThan(input.now);
  }
  if (d.act === "wait") {
    expect(d.retry).not.toBeNull();
    if (d.retry!.at !== undefined) expect(d.retry!.at).toBeGreaterThan(input.now);
  }
  if (d.act === "save") expect(d.retry).toEqual({ on: "boundary" });
  if (d.act === "drop") expect(d.form).toBe("drop");
  if (d.act === "save") expect(d.form).toBe("save");
}

// (b) 사다리: 아래로만, 카드와 사설은 서로 안 바뀐다
function checkLadder(d: FloorDecision, from: FloorForm) {
  if (d.act === "pass") return;
  expect(RUNG[d.form]).toBeGreaterThanOrEqual(RUNG[from]);
  if (from === "private") expect(["private", "save", "drop"]).toContain(d.form);
  if (d.form === "private") expect(from).toBe("private");
}

describe("floor: 설정 두 벌", () => {
  it("CURRENT은 지금 코드가 쓰는 값과 같다 (contract.ts GAP_MS, state.ts GAP_FRESH_MS, STALE_AFTER, TIMING.cooldownMs, roles.ts profileOf)", () => {
    expect(CURRENT.gapMs).toEqual(GAP_MS);
    expect(CURRENT.gapFreshMs).toBe(GAP_FRESH_MS);
    expect(CURRENT.staleTurns).toBe(STALE_AFTER);
    expect(CURRENT.cooldownMs).toBe(TIMING.cooldownMs);
    expect(CURRENT.respeakUnderMs).toBe(RESPEAK_UNDER_MS);
    expect(CURRENT.loweredFreshMs).toBe(KEEP_AS_HAND_MS);
    for (let p = 0; p <= 10; p++) expect(cooldownScaleOf(p, CURRENT)).toBe(profileOf(p).cooldownScale);
    // turns.ts:36 안 끝난 말의 1500
    const { m } = setUp({ participation: 5, kind: "conflict", texts: [U], path: "ready" });
    expect(neededGap(m)).toBe(CURRENT.unfinishedGapMs);
  });

  it("CURRENT은 지금 코드에 짝이 없는 5절 규칙을 끈다", () => {
    expect(CURRENT.handedWaitMs).toBeNull();
    expect(CURRENT.presentation).toBeNull();
    expect(CURRENT.postAnswerUtts).toBeNull();
    expect(CURRENT.soundCap).toBeNull();
    expect(CURRENT.burst).toBeNull();
    expect(CURRENT.handExpiryMs).toBeNull();
    expect(CURRENT.soundWaitMs).toBeNull();
    expect(CURRENT.cardWaitMs).toBeNull();
    expect(CURRENT.staleThink).toBeNull();
    expect(CURRENT.meetyBlocks).toBe(false);
    expect(CURRENT.dropOnAgendaChange).toBe(false);
    expect(CURRENT.partialBlocks).toBe(false);
  });

  it("TARGET은 5절 표의 시작값에 15절을 얹은 것이다", () => {
    expect(TARGET.gapMs).toEqual({ high: 1500, mid: 1500 });
    // 15-3 사설은 틈을 안 기다림, 15-8 몫 규칙은 참석자 셋 이상, 5절 끊김 복구 5초
    expect(TARGET.privateNeedsGap).toBe(false);
    expect(TARGET.presentation?.shareMinParticipants).toBe(3);
    expect(TARGET.respeakUnderMs).toBe(5000);
    expect(TARGET.handExpiryMs).toBe(60_000);
    expect(TARGET.soundWaitMs).toBe(30_000);
    expect(TARGET.cardWaitMs).toBe(90_000);
    expect(TARGET.burst).toEqual({ windowMs: 120_000, max: 3 });
    expect(TARGET.postAnswerUtts).toBe(3);
    expect(TARGET.handedWaitMs).toBe(4000);
    expect(TARGET.presentation?.monologueMs).toBe(40_000);
    expect(TARGET.soundCap?.windowMs).toBe(30 * 60_000);
    expect(TARGET.staleThink).toEqual({ noVoiceAfter: 2, dropAfter: 4 });
    expect(TARGET.cooldownMs).toBe(TIMING.cooldownMs);
    expect(TARGET.staleTurns).toBe(STALE_AFTER);
    // 30분에 다이얼 5는 3번, 8은 6번
    const base: FloorInput = { now: 100_000_000, form: "sound", intensity: "mid", participation: 5, quiet: false, gap: { afterId: 3, ms: 1500, at: 100_000_000 }, lastRealId: 3, lastSpeechAt: 0, verified: true };
    const three = [1, 2, 3].map((k) => base.now - k * 60_000);
    expect(decideFloor({ ...base, recentSounds: three.slice(0, 2) }, TARGET).act).toBe("sound");
    expect(decideFloor({ ...base, recentSounds: three }, TARGET)).toMatchObject({ act: "hand", code: "cap" });
    expect(decideFloor({ ...base, participation: 8, recentSounds: three }, TARGET).act).toBe("sound");
  });

  it("숫자는 논리에 박혀 있지 않다: 설정을 바꾸면 그 값을 따른다", () => {
    const cfg: FloorConfig = { ...CURRENT, gapMs: { high: 777, mid: 777 }, cooldownMs: 1000, cooldownScale: [[10, 1]] };
    const base: FloorInput = { now: 50_000, form: "sound", intensity: "mid", participation: 5, quiet: false, gap: { afterId: 1, ms: 776, at: 50_000 }, lastRealId: 1, lastSpeechAt: 0, verified: true };
    expect(decideFloor(base, cfg)).toMatchObject({ act: "wait", code: "no_gap" });
    expect(decideFloor({ ...base, gap: { ...base.gap!, ms: 777 } }, cfg)).toMatchObject({ act: "sound", code: "gap_open" });
    expect(decideFloor({ ...base, gap: { ...base.gap!, ms: 777 }, cooldownSince: 49_100 }, cfg)).toMatchObject({ act: "hand", code: "cooldown" });
    expect(decideFloor({ ...base, gap: { ...base.gap!, ms: 777 }, cooldownSince: 49_000 }, cfg).act).toBe("sound");
  });
});

describe("floor: 이동 표", () => {
  it("스스로 내는 소리로 가는 이동은 '틈 열림' 하나뿐이다 (어느 설정에서도)", () => {
    const r = makeRng(7);
    for (const cfg of [CURRENT, TARGET, ...Array.from({ length: 30 }, () => randomConfig(r))])
      for (const s of FLOOR_STATES) expect(cellOf(s, "sound", cfg) === "go").toBe(s === "gap");
  });

  it("사람 말 중, 넘어간 차례, 조용히 행에는 소리 go가 없고, TARGET에서는 손 go도 없다", () => {
    for (const s of ["human", "handed", "quiet"] as const) {
      expect(FLOOR_TABLE[s].sound).not.toBe("go");
      expect(cellOf(s, "hand", TARGET)).not.toBe("go");
    }
  });

  it("카드는 발표 꼴 말고는 어느 행에서든 나간다 (틈을 기다리지 않는다)", () => {
    for (const cfg of CONFIGS) for (const s of FLOOR_STATES) expect(cellOf(s, "card", cfg)).toBe(s === "presentation" ? "save" : "go");
  });

  it("상태는 참는 쪽이 먼저다: 발표 > 조용히 > 넘어간 차례 > 미티 말 중 > 틈", () => {
    const base: FloorInput = { now: 10_000, form: "sound", intensity: "mid", participation: 5, quiet: false, gap: { afterId: 2, ms: 1500, at: 10_000 }, lastRealId: 2, lastSpeechAt: 0 };
    expect(floorState(base, TARGET)).toBe("gap");
    expect(floorState({ ...base, meetySpeaking: true }, TARGET)).toBe("meety");
    expect(floorState({ ...base, meetySpeaking: true, handed: { at: 9000, answered: false } }, TARGET)).toBe("handed");
    expect(floorState({ ...base, meetySpeaking: true, handed: { at: 9000, answered: false }, quiet: true }, TARGET)).toBe("quiet");
    expect(floorState({ ...base, quiet: true, phase: "presentation" }, TARGET)).toBe("presentation");
    // CURRENT은 넘어간 차례, 미티 말 중, 발표를 모른다
    expect(floorState({ ...base, meetySpeaking: true, handed: { at: 9000, answered: false }, phase: "presentation" }, CURRENT)).toBe("gap");
  });

  it("넘어간 차례는 그 사람이 답하거나 4초 조용하면 풀린다 (TARGET)", () => {
    // 틈 1.5초를 받은 때(T)부터 2.5초 더 조용하면 4초
    const base: FloorInput = { now: T, form: "sound", intensity: "mid", participation: 5, quiet: false, gap: { afterId: 2, ms: 1500, at: T }, lastRealId: 2, lastSpeechAt: 0, verified: true, handed: { at: T - 2000, answered: false } };
    expect(decideFloor(base, TARGET)).toMatchObject({ act: "wait", code: "handed" });
    expect(decideFloor({ ...base, now: T + 2499 }, TARGET).code).toBe("handed");
    expect(decideFloor({ ...base, now: T + 2500 }, TARGET).act).toBe("sound");
    expect(decideFloor({ ...base, handed: { at: T - 2000, answered: true } }, TARGET).act).toBe("sound");
  });

  it("TARGET 손 들기 60초 만료 뒤 카드, 소리 30초 대기 뒤 카드, 카드 90초 대기 뒤 저장 칸", () => {
    const base: FloorInput = { now: 1_000_000, form: "hand", intensity: "mid", participation: 5, quiet: false, gap: null, lastRealId: 4, lastSpeechAt: 999_000, verified: true };
    expect(decideFloor({ ...base, raisedAt: 1_000_000 - 59_999 }, TARGET)).toMatchObject({ act: "hand", code: "form", retry: { on: "time", at: 1_000_001 } });
    expect(decideFloor({ ...base, raisedAt: 1_000_000 - 60_000 }, TARGET)).toMatchObject({ act: "card", code: "hand_expired" });
    expect(decideFloor({ ...base, raisedAt: 1_000_000 - 60_000 }, CURRENT)).toMatchObject({ act: "hand", code: "form", retry: null });
    expect(decideFloor({ ...base, form: "sound", readyAt: 1_000_000 - 29_999 }, TARGET)).toMatchObject({ act: "wait", code: "speaking", retry: { on: "gap", at: 1_000_001 } });
    expect(decideFloor({ ...base, form: "sound", readyAt: 1_000_000 - 30_000 }, TARGET)).toMatchObject({ act: "card", code: "sound_wait" });
    expect(decideFloor({ ...base, form: "card", hold: true, verified: false, readyAt: 1_000_000 - 90_000 }, TARGET)).toMatchObject({ act: "save", code: "card_wait" });
  });

  it("TARGET 부름에 답한 뒤 사람 발언 3개 동안 소리와 손은 기다리고 카드는 나간다", () => {
    const base: FloorInput = { now: T, form: "sound", intensity: "mid", participation: 5, quiet: false, gap: { afterId: 2, ms: 1500, at: T }, lastRealId: 2, lastSpeechAt: 0, verified: true, humanUttsSinceAnswer: 2 };
    expect(decideFloor(base, TARGET)).toMatchObject({ act: "wait", code: "post_answer", retry: { on: "utterance" } });
    expect(decideFloor({ ...base, form: "card" }, TARGET).act).toBe("card");
    expect(decideFloor({ ...base, humanUttsSinceAnswer: 3 }, TARGET).act).toBe("sound");
  });

  it("TARGET 몰림 막이(2분에 3개)와 발표 꼴은 저장 칸으로, 조용히는 카드로", () => {
    const base: FloorInput = { now: 1_000_000, form: "card", intensity: "mid", participation: 5, quiet: false, gap: null, lastRealId: 4, lastSpeechAt: 0, verified: true };
    expect(decideFloor({ ...base, recentVisible: [999_000, 990_000, 950_000] }, TARGET)).toMatchObject({ act: "save", code: "burst" });
    expect(decideFloor({ ...base, monologueMs: 40_000 }, TARGET)).toMatchObject({ act: "save", code: "phase_hold" });
    expect(decideFloor({ ...base, form: "sound", quiet: true }, TARGET)).toMatchObject({ act: "card", code: "muted" });
    expect(decideFloor({ ...base, form: "sound", quiet: true, verified: true }, CURRENT)).toMatchObject({ act: "hand", code: "muted" });
  });
});

describe("floor: 속성 (씨앗 난수)", () => {
  it("(a) 사람 말 중, 넘어간 차례, 조용히에서는 새 소리가 없고 손은 설정이 허락할 때만", () => {
    let soundChecked = 0;
    let handFlagged = 0;
    for (const seed of SEEDS) {
      const r = makeRng(seed);
      const cfgs = [CURRENT, TARGET, randomConfig(r), randomConfig(r)];
      for (let i = 0; i < 400; i++) {
        const input = randomInput(r, { path: "self" });
        for (const cfg of cfgs) {
          const d = decideFloor(input, cfg);
          const raised = input.raisedAt !== undefined && input.form === "hand";
          if (BLOCKED_FOR_SOUND.has(d.state)) {
            soundChecked++;
            expect(d.act).not.toBe("sound");
          }
          if (!raised && handBlocked(d.state, cfg)) expect(d.act).not.toBe("hand");
          // CURRENT이 사람 말 중이나 조용히에 드는 손은 지금 두뇌의 동작이고, 두 스위치만 끄면 모두 사라진다
          if (!raised && d.act === "hand" && (d.state === "human" || d.state === "quiet")) {
            handFlagged++;
            expect(decideFloor(input, { ...cfg, handWhileSpeaking: false, handWhileQuiet: false }).act).not.toBe("hand");
          }
        }
      }
    }
    expect(soundChecked).toBeGreaterThan(5000);
    expect(handFlagged).toBeGreaterThan(50);
  });

  it("(a)(b) 임의 사건 줄: 틈 열림 말고는 새 소리가 없고, 한 후보의 꼴은 아래로만 간다", () => {
    let steps = 0;
    let sounds = 0;
    for (const seed of SEEDS) {
      const r = makeRng(seed + 1);
      for (const cfg of [CURRENT, TARGET, randomConfig(r), randomConfig(r)]) {
        let w: World = startWorld(r);
        let cand = newCand(r, w);
        for (let i = 0; i < 200; i++) {
          const s = step(r, w);
          w = s.w;
          if (s.newTurn) cand = { ...cand, turnsSince: (cand.turnsSince ?? 0) + 1 };
          if (r.chance(0.15)) cand = { ...cand, verified: true };
          const input: FloorInput = { ...w, ...cand };
          const d = decideFloor(input, cfg);
          steps++;
          checkDecision(d, input);
          checkLadder(d, cand.form);
          const raised = cand.raisedAt !== undefined;
          if (input.path === "self") {
            if (d.act === "sound") {
              sounds++;
              expect(d.state).toBe("gap");
              // 날것으로도: 마지막 틈 뒤에 누가 말을 시작했으면 소리 없음
              // (회의 첫머리를 틈으로 보는 설정에서는 아무도 말하지 않았을 때만)
              if (w.gap) expect(w.lastSpeechAt).toBeLessThan(w.gap.at);
              else expect(cfg.silentStartIsGap && w.lastRealId === 0 && w.lastSpeechAt === 0).toBe(true);
              if (cfg.partialBlocks) expect(w.partialOpen).toBeFalsy();
              if (w.quiet) throw new Error("조용히에서 소리");
            }
            if (!raised && handBlocked(d.state, cfg)) expect(d.act).not.toBe("hand");
          }
          // 후보에 결정을 적용한다
          if (d.act === "wait") cand = { ...cand, form: d.form as FloorForm };
          else if (d.act === "hand") {
            if (!raised) w = { ...w, recentVisible: [...(w.recentVisible ?? []), w.now] };
            cand = { ...cand, form: "hand", raisedAt: cand.raisedAt ?? w.now };
          } else {
            if (d.act === "sound") w = { ...w, cooldownSince: w.now, recentSounds: [...(w.recentSounds ?? []), w.now], recentVisible: [...(w.recentVisible ?? []), w.now] };
            if (d.act === "card") w = { ...w, recentVisible: [...(w.recentVisible ?? []), w.now] };
            w = { ...w, agendaChanged: false, thinkLag: 0 };
            cand = newCand(r, w);
          }
        }
      }
    }
    expect(steps).toBeGreaterThan(5000);
    expect(sounds).toBeGreaterThan(20);
  });

  it("(b) 한 번의 결정도 사다리를 거슬러 오르지 않는다", () => {
    for (const seed of SEEDS) {
      const r = makeRng(seed + 2);
      const cfgs = [CURRENT, TARGET, randomConfig(r)];
      for (let i = 0; i < 400; i++) {
        const input = randomInput(r);
        for (const cfg of cfgs) checkLadder(decideFloor(input, cfg), input.form);
      }
    }
  });

  it("(c) 카드는 틈과 무관하다: 틈, 말 시작, 중간 글, 안 끝난 말, 강도를 바꿔도 같은 결정", () => {
    let n = 0;
    for (const seed of SEEDS) {
      const r = makeRng(seed + 3);
      const cfgs = [CURRENT, TARGET, randomConfig(r)];
      for (let i = 0; i < 300; i++) {
        const input = randomInput(r, { form: "card" });
        const other = randomInput(r);
        const shaken: FloorInput = { ...input, gap: other.gap, lastSpeechAt: other.lastSpeechAt, partialOpen: other.partialOpen, lastUnfinished: other.lastUnfinished, lastRealId: other.lastRealId, intensity: other.intensity };
        for (const cfg of cfgs) {
          const a = decideFloor(input, cfg);
          const b = decideFloor(shaken, cfg);
          expect({ act: b.act, form: b.form, code: b.code, retry: b.retry }).toEqual({ act: a.act, form: a.form, code: a.code, retry: a.retry });
          n++;
        }
      }
    }
    expect(n).toBeGreaterThan(5000);
  });

  it("(d) 같은 입력이면 같은 결정, 입력과 설정은 고치지 않는다", () => {
    for (const seed of SEEDS) {
      const r = makeRng(seed + 4);
      const cfgs = [CURRENT, TARGET, randomConfig(r)].map((c) => deepFreeze(structuredClone(c)));
      for (let i = 0; i < 300; i++) {
        const raw = randomInput(r);
        const before = JSON.stringify(raw);
        const input = deepFreeze(structuredClone(raw));
        for (const cfg of cfgs) {
          const a = decideFloor(input, cfg);
          const b = decideFloor(structuredClone(raw), cfg);
          expect(b).toEqual(a);
        }
        expect(JSON.stringify(input)).toBe(before);
      }
    }
  });

  it("(e) 모든 결정에 닫힌 목록의 코드 하나, 나감과 참음이 코드와 맞고, 다시 볼 때가 말이 된다", () => {
    const seen = new Set<string>();
    for (const seed of SEEDS) {
      const r = makeRng(seed + 5);
      const cfgs = [CURRENT, TARGET, randomConfig(r), randomConfig(r)];
      for (let i = 0; i < 400; i++) {
        const input = randomInput(r);
        for (const cfg of cfgs) {
          const d = decideFloor(input, cfg);
          checkDecision(d, input);
          seen.add(d.code);
        }
      }
    }
    // no_ticket은 내보내는 쪽 코드라 decideFloor에서는 안 나온다
    const never = FLOOR_CODES.filter((c) => !seen.has(c));
    expect(never).toEqual(["no_ticket"]);
  });

  it("(f) 부름 답은 어떤 상태, 어떤 설정에서도 막히지 않고 버려지지 않는다", () => {
    for (const seed of SEEDS) {
      const r = makeRng(seed + 6);
      for (let i = 0; i < 300; i++) {
        const input = randomInput(r, { path: "call", roleOn: r.chance(0.5), quiet: r.chance(0.5), phase: r.pick([undefined, "presentation"]), checkFailed: r.chance(0.3), turnsSince: r.int(0, 9) });
        for (const cfg of [CURRENT, TARGET, randomConfig(r)]) expect(decideFloor(input, cfg)).toMatchObject({ act: "pass", code: "call_answer", retry: null });
      }
    }
  });
});

// 사건 줄 속 후보 하나
type Cand = Pick<FloorInput, "form" | "id" | "readyAt" | "raisedAt" | "verified" | "hold" | "handOnly" | "asked" | "turnsSince" | "staleAfter" | "path">;
function newCand(r: Rng, w: World): Cand {
  return {
    id: `c${r.int(1, 1e6)}`,
    path: r.chance(0.95) ? "self" : "call",
    form: r.pick(["sound", "sound", "hand", "card", "private"] as const),
    readyAt: w.now,
    verified: r.chance(0.7),
    hold: r.chance(0.2),
    handOnly: r.chance(0.1),
    asked: r.chance(0.1),
    turnsSince: 0,
    staleAfter: r.pick([undefined, 1, 3]),
  };
}

describe("floor: CURRENT이 지금 두뇌와 같은 답을 낸다 (g)", () => {
  beforeAll(() => setLlm(async () => Promise.reject(new Error("문 시험은 모델을 부르지 않는다"))));
  afterAll(() => setLlm(null));
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  const open = (afterId = 2, ms = 800) => ({ afterId, ms, age: 0 });
  // 손으로 적은 경우. 이름에 지금 코드의 자리를 적었다. 진짜 함수로 돌린 결과와 decideFloor 결과가 둘 다 기대와 같아야 한다
  const CASES: { name: string; tc: TodayCase; want: TodayOutcome }[] = [
    { name: "turns.ts:48 확인 전(hold) 어긋남은 틈이 열려도 기다린다", tc: { participation: 5, kind: "conflict", hold: true, texts: [F, F], path: "ready", gap: open() }, want: "wait" },
    { name: "turns.ts:49-50 강도 하(조용히)면 틈 없이 손", tc: { participation: 5, intensity: "low", quietAsked: true, kind: "conflict", verified: true, texts: [F, F], path: "ready", gap: null }, want: "hand" },
    { name: "turns.ts:49-50 손 채널(역할 빈칸 다이얼 4)은 사람 말 중에도 손", tc: { participation: 4, kind: "owner_gap", verified: true, texts: [F, F], path: "ready", gap: open(2, 1500), speechAfterGap: true }, want: "hand" },
    { name: "turns.ts:50 손 채널이라도 확인 전이면 손을 안 든다", tc: { participation: 4, kind: "owner_gap", texts: [F, F], path: "ready", gap: null }, want: "wait" },
    { name: "turns.ts:49 묶음 판단(handOnly)은 소리 채널이어도 손", tc: { participation: 5, kind: "conflict", handOnly: true, verified: true, texts: [F, F], path: "ready", gap: null }, want: "hand" },
    { name: "turns.ts:53, 39-43 이미 틈이 열려 있으면 준비되자마자 소리", tc: { participation: 5, kind: "conflict", verified: true, texts: [F, F], path: "ready", gap: open() }, want: "sound" },
    { name: "turns.ts:42 중(mid) 강도에 300ms 틈은 모자람", tc: { participation: 5, kind: "conflict", verified: true, texts: [F, F], path: "ready", gap: open(2, 300) }, want: "wait" },
    { name: "turns.ts:36 마지막 말이 안 끝났으면 800ms로 모자람", tc: { participation: 5, kind: "conflict", verified: true, texts: [F, U], path: "ready", gap: open(2, 800) }, want: "wait" },
    { name: "turns.ts:36 마지막 말이 안 끝났어도 1500ms면 소리", tc: { participation: 5, kind: "conflict", verified: true, texts: [F, U], path: "ready", gap: open(2, 1500) }, want: "sound" },
    { name: "turns.ts:42 6초 지난 틈은 낡음", tc: { participation: 5, kind: "conflict", verified: true, texts: [F, F], path: "ready", gap: { afterId: 2, ms: 1500, age: 6000 } }, want: "wait" },
    { name: "turns.ts:42 5.999초 된 틈은 아직 살아 있음", tc: { participation: 5, kind: "conflict", verified: true, texts: [F, F], path: "ready", gap: { afterId: 2, ms: 1500, age: 5999 } }, want: "sound" },
    { name: "turns.ts:42 틈 뒤 누가 말을 시작함(lastSpeechAt)", tc: { participation: 5, kind: "conflict", verified: true, texts: [F, F], path: "ready", gap: open(), speechAfterGap: true }, want: "wait" },
    { name: "turns.ts:42 맞장구는 침묵을 안 깬다", tc: { participation: 5, kind: "conflict", verified: true, texts: [F, F, B], path: "ready", gap: open(2) }, want: "sound" },
    { name: "turns.ts:111 쿨다운 안이면 틈에서 손으로", tc: { participation: 5, kind: "owner_gap", verified: true, texts: [F, F], path: "ready", gap: open(), cooldownAgoMs: 5000 }, want: "hand" },
    { name: "turns.ts:111 쿨다운이 지났으면 소리", tc: { participation: 5, kind: "owner_gap", verified: true, texts: [F, F], path: "ready", gap: open(), cooldownAgoMs: 25_000 }, want: "sound" },
    { name: "turns.ts:111 사람이 청한 말(asked)은 쿨다운 안이어도 소리", tc: { participation: 8, kind: "suggest", asked: true, verified: true, texts: [F, F], path: "ready", gap: open(2, 300), cooldownAgoMs: 5000 }, want: "sound" },
    { name: "turns.ts:111, roles.ts:99-104 팀 소리 상한을 다 쓰면 손", tc: { participation: 6, kind: "feedback", verified: true, texts: [F, F], path: "ready", gap: open(), budget: { voicePer10Min: 1, used: 1 } }, want: "hand" },
    { name: "turns.ts:111-112 쿨다운에 걸렸는데 확인 전이면 아무것도 안 함", tc: { participation: 5, kind: "owner_gap", texts: [F, F], path: "ready", gap: open(), cooldownAgoMs: 5000 }, want: "wait" },
    { name: "turns.ts:100-103 어긋남 쿨다운은 어긋남을 말한 때부터", tc: { participation: 5, kind: "conflict", verified: true, texts: [F, F], path: "ready", gap: open(), cooldownAgoMs: 5000 }, want: "hand" },
    { name: "turns.ts:92 틈 뒤에 새 말이 있으면 onGap은 안 말함", tc: { participation: 5, kind: "conflict", verified: true, texts: [F, F], path: "gap", gapEvent: { afterId: 1, ms: 1500 } }, want: "wait" },
    { name: "turns.ts:93, 49 조용히면 onGap은 소리를 안 내고 손은 준비 때 tryDeliver가 든다", tc: { participation: 2, kind: "conflict", verified: true, texts: [F, F], path: "gap", gapEvent: { afterId: 2, ms: 1500 } }, want: "hand" },
    { name: "turns.ts:94-95 다이얼 7(high)은 300ms 틈에 소리", tc: { participation: 7, kind: "conflict", verified: true, texts: [F, F], path: "gap", gapEvent: { afterId: 2, ms: 300 } }, want: "sound" },
    { name: "turns.ts:94 다이얼 5(mid)는 300ms 틈에 안 말함", tc: { participation: 5, kind: "conflict", verified: true, texts: [F, F], path: "gap", gapEvent: { afterId: 2, ms: 300 } }, want: "wait" },
    { name: "speak.ts:183-186 1:1에서는 손 채널도 소리", tc: { participation: 4, solo: true, kind: "owner_gap", verified: true, texts: [F, F], path: "ready", gap: open() }, want: "sound" },
    { name: "speak.ts:188-190 1:1에서 강도 하라도 끼어들지 말라고 안 했으면 조용히가 아니다", tc: { participation: 2, solo: true, kind: "conflict", verified: true, texts: [F, F], path: "ready", gap: open() }, want: "sound" },
    { name: "speak.ts:188-190 1:1에서 끼어들지 말라고 했으면 조용히", tc: { participation: 2, solo: true, quietAsked: true, kind: "conflict", verified: true, texts: [F, F], path: "ready", gap: open() }, want: "hand" },
    { name: "team-roles.ts:144-151 리서치 다이얼 9의 한 문장은 300ms 틈에 소리", tc: { participation: 9, kind: "research", verified: true, texts: [F, F], path: "ready", gap: open(2, 300) }, want: "sound" },
    { name: "roles.ts:35 갈등 구조 다이얼 6은 손 채널, 틈 없이 손", tc: { participation: 6, kind: "structure", verified: true, texts: [F, F], path: "ready", gap: null }, want: "hand" },
    // 다이얼을 낮춰도(turns.ts:219-226 applyDial) 준비된 소리 슬롯 후보는 손 채널이 될 때만 손으로 내린다. 카드나 꺼짐 채널이 되면
    // turns.ts:49와 111이 "hand"만 보므로 그대로 소리 후보로 남아 틈에 소리로 나간다. 문 입력의 꼴은 chan을 그대로 옮기면 안 된다
    { name: "turns.ts:49, 53, 111 다이얼 8→6으로 카드 채널이 된 준비된 제안은 틈에 소리로 나간다", tc: { participation: 8, kind: "suggest", verified: true, texts: [F, F], path: "ready", gap: open(2, 1500), dialAfter: 6 }, want: "sound" },
    { name: "turns.ts:49, 53 카드 채널이 된 준비된 제안도 틈이 없으면 기다린다", tc: { participation: 8, kind: "suggest", verified: true, texts: [F, F], path: "ready", gap: null, dialAfter: 6 }, want: "wait" },
    { name: "turns.ts:49, 53, roles.ts:65-74 다이얼 6→3으로 꺼짐 채널이 된 준비된 피드백도 틈에 소리로 나간다", tc: { participation: 6, kind: "feedback", verified: true, texts: [F, F], path: "ready", gap: open(2, 1500), dialAfter: 3 }, want: "sound" },
    { name: "turns.ts:225 다이얼 6→4로 손 채널이 된 준비된 역할 빈칸은 applyDial이 바로 손을 든다", tc: { participation: 6, kind: "owner_gap", verified: true, texts: [F, F], path: "ready", gap: null, dialAfter: 4 }, want: "hand" },
  ];

  it.each(CASES)("$name", ({ tc, want }) => {
    const { outcome, input } = runToday(tc);
    expect(outcome).toBe(want);
    const d = decideFloor(input, CURRENT);
    expect(d.act).toBe(want);
  });

  it("임의 회의 3000개: 소리 슬롯을 쓰는 여섯 역할에서 진짜 tryDeliver, onGap과 답이 같다", () => {
    const ROLES: RoleKind[] = ["conflict", "owner_gap", "feedback", "structure", "research", "suggest"];
    const r = makeRng(424242);
    const count: Record<string, number> = {};
    const mismatch: string[] = [];
    const offSlot: Record<string, number> = {};
    let compared = 0;
    for (let i = 0; i < 3000; i++) {
      const tc = genTodayCase(r, ROLES);
      // 다이얼을 바꾸면(applyDial, turns.ts:219-226) 소리 슬롯 후보가 준비된 채로 카드나 꺼짐 채널이 될 수 있다. 그것도 견준다
      const { outcome, input, channel } = runToday(tc);
      const d = decideFloor(input, CURRENT);
      compared++;
      if (channel === "card" || channel === "off") offSlot[outcome] = (offSlot[outcome] ?? 0) + 1;
      count[`${tc.kind}:${outcome}`] = (count[`${tc.kind}:${outcome}`] ?? 0) + 1;
      if (d.act !== outcome) mismatch.push(`${JSON.stringify(tc)} → 지금 ${outcome}, 문 ${d.act}/${d.code}`);
    }
    expect(mismatch.slice(0, 5)).toEqual([]);
    expect(compared).toBeGreaterThan(1500);
    for (const k of ROLES) for (const o of ["sound", "hand", "wait"]) expect(count[`${k}:${o}`] ?? 0, `${k}:${o}`).toBeGreaterThan(0);
    // 카드나 꺼짐 채널의 준비된 소리 슬롯 후보도 소리와 기다림 양쪽으로 견줬다
    expect(offSlot.sound ?? 0).toBeGreaterThan(0);
    expect(offSlot.wait ?? 0).toBeGreaterThan(0);
  });

  it("speak.ts:167-172 발언 수 낡음: 진짜 expireStale이 버리는 것과 stale_turns가 같다 (조용한 멤버 사설은 안 버림)", () => {
    const fixed: { tc: TodayCase; cancelled: boolean }[] = [
      { tc: { participation: 5, kind: "owner_gap", staleAfter: 3, texts: [F, F, F, F, F], candAt: 1, path: "ready" }, cancelled: true },
      { tc: { participation: 5, kind: "owner_gap", staleAfter: 3, texts: [F, F, F, F], candAt: 1, path: "ready" }, cancelled: false },
      { tc: { participation: 5, kind: "feedback", staleAfter: 1, texts: [F, F, F], candAt: 1, path: "ready" }, cancelled: true },
      { tc: { participation: 5, kind: "conflict", texts: [F, F, F, B, B], candAt: 2, path: "ready" }, cancelled: false },
      { tc: { participation: 5, kind: "conflict", texts: [F, F, F, F], candAt: 1, path: "ready" }, cancelled: true },
      { tc: { participation: 5, kind: "quiet_member", texts: [F, F, F, F, F, F], candAt: 1, path: "ready" }, cancelled: false },
      // 다이얼을 낮춰 카드 채널이 된 준비된 리서치 한 문장도 지금은 발언 수로 낡아 버려진다 (speak.ts:169는 채널을 안 본다)
      { tc: { participation: 9, kind: "research", texts: [F, F, F, F, F], candAt: 1, path: "ready", dialAfter: 7 }, cancelled: true },
    ];
    for (const { tc, cancelled } of fixed) {
      const got = runExpire(tc);
      expect(got.cancelled).toBe(cancelled);
      expect(decideFloor(got.input, CURRENT).code === "stale_turns").toBe(cancelled);
    }
    const r = makeRng(99);
    for (let i = 0; i < 1000; i++) {
      const n = r.int(1, 7);
      const texts = Array.from({ length: n }, () => (r.chance(0.25) ? B : F));
      const tc: TodayCase = { participation: r.int(5, 10), kind: r.pick(["conflict", "owner_gap", "feedback", "structure", "research", "suggest", "quiet_member"] as const), staleAfter: r.pick([undefined, 1, 2, 3]), texts, candAt: r.int(1, n), path: "ready", dialAfter: r.chance(0.3) ? r.int(0, 10) : undefined };
      const { m, c } = setUp(tc);
      if (!formFor(m, c)) continue; // 꺼진 조용한 멤버만 (소리 슬롯 후보는 꺼짐 채널이어도 소리 후보로 견준다)
      const got = runExpire(tc);
      expect(decideFloor(got.input, CURRENT).code === "stale_turns", JSON.stringify(tc)).toBe(got.cancelled);
    }
  });

  // 진짜 함수로 부르기 어려운 길 (다른 모듈의 상태가 많이 든다): 코드 자리를 적고 문이 같은 답을 내는지만 본다
  it("speak.ts:76-87 sayNow 부름 답, 설정 대답은 문 밖이다", () => {
    const base: FloorInput = { now: 10_000, form: "sound", intensity: "low", participation: 2, quiet: true, gap: null, lastRealId: 3, lastSpeechAt: 9_000, path: "call" };
    expect(decideFloor(base, CURRENT)).toMatchObject({ act: "pass", code: "call_answer" });
    expect(decideFloor(base, TARGET)).toMatchObject({ act: "pass", code: "call_answer" });
  });

  it("turns.ts:210-216, watch.ts:518 화면에서 수락한 손과 '미티 말해 봐'는 사람이 준 차례다", () => {
    const base: FloorInput = { now: 10_000, form: "hand", intensity: "mid", participation: 5, quiet: false, gap: null, lastRealId: 3, lastSpeechAt: 9_000, path: "accepted", raisedAt: 5_000 };
    for (const cfg of CONFIGS) expect(decideFloor(base, cfg)).toMatchObject({ act: "pass", code: "accepted" });
  });

  it("proactive.ts:261-265 1:1과 여는 말은 지금 sayNow로 문을 건너뛴다. TARGET은 문을 지나게 한다", () => {
    const base: FloorInput = { now: T, form: "sound", intensity: "mid", participation: 5, quiet: false, gap: null, lastRealId: 0, lastSpeechAt: 0, path: "direct", verified: true };
    expect(decideFloor(base, CURRENT)).toMatchObject({ act: "pass", code: "direct" });
    expect(decideFloor(base, TARGET)).toMatchObject({ act: "sound", code: "gap_open" }); // 아무도 말하지 않은 첫머리는 틈
    expect(decideFloor({ ...base, partialOpen: true }, TARGET)).toMatchObject({ act: "wait", code: "speaking" });
  });

  it("speak.ts:132-139 '끼어들지 마' 뒤 방금 한 어긋남을 손으로 다시 듦: 조용히에서 손 (CURRENT), 카드 (TARGET)", () => {
    // 그림자가 넣는 꼴 그대로: 이미 낸 것을 손으로 낮춤(lowered). 발언 수가 많이 지나도 낡지 않는다 ((h)에서 진짜 함수와 견준다)
    const base: FloorInput = { now: 10_000, form: "hand", intensity: "low", participation: 2, quiet: true, gap: null, lastRealId: 3, lastSpeechAt: 9_000, verified: true, turnsSince: 4, lowered: { at: 5_000 } };
    expect(decideFloor(base, CURRENT)).toMatchObject({ act: "hand", code: "form" });
    expect(decideFloor(base, TARGET)).toMatchObject({ act: "card", code: "muted" });
  });

  it("team-roles.ts:186 조용한 멤버 사설과 team-roles.ts:142 리서치 카드는 사람이 말하는 중에도 바로 나간다 (CURRENT)", () => {
    const base: FloorInput = { now: 10_000, form: "private", intensity: "mid", participation: 5, quiet: false, gap: null, lastRealId: 30, lastSpeechAt: 9_900, partialOpen: true, verified: true };
    expect(decideFloor(base, CURRENT)).toMatchObject({ act: "private", code: "form" });
    expect(decideFloor({ ...base, form: "card" }, CURRENT)).toMatchObject({ act: "card", code: "form" });
    // TARGET도 사설과 카드를 그대로 낸다. 전에는 TARGET 사설이 틈이나 안건 경계를 기다린다고(wait, speaking) 고정했는데,
    // target.md 15-3이 "안건 경계나 틈"을 뺐다 (사설은 소리가 아니라서 틈을 기다리지 않는다. 틈으로 읽으면 QM1, QM3, QM4가 0이 된다)
    expect(decideFloor(base, TARGET)).toMatchObject({ act: "private", code: "form" });
    expect(decideFloor({ ...base, boundary: true }, TARGET).act).toBe("private");
    expect(decideFloor({ ...base, form: "card" }, TARGET).act).toBe("card");
    // 사설이 틈을 기다리게 하는 스위치(privateNeedsGap)는 남아 있다. 켜면 전처럼 기다리고 안건 경계에서 나간다
    const gapCfg: FloorConfig = { ...TARGET, privateNeedsGap: true };
    expect(decideFloor(base, gapCfg)).toMatchObject({ act: "wait", code: "speaking" });
    expect(decideFloor({ ...base, boundary: true }, gapCfg).act).toBe("private");
  });

  it("turns.ts:46-47, speak.ts:176-180 소리 슬롯 맨 앞이 아니면 기다린다", () => {
    const base: FloorInput = { now: T, form: "sound", intensity: "mid", participation: 5, quiet: false, gap: { afterId: 3, ms: 800, at: T }, lastRealId: 3, lastSpeechAt: 0, verified: true };
    expect(decideFloor(base, CURRENT).act).toBe("sound");
    expect(decideFloor({ ...base, front: false }, CURRENT)).toMatchObject({ act: "wait", code: "slot" });
  });
});

// (g) 임의 회의: 견줄 수 있는 경우만 만든다. 어긋남은 뒤에 진짜 말이 없게(다시 확인 안 감), 다른 역할은 낡기 전까지
function genTodayCase(r: Rng, roles: RoleKind[]): TodayCase {
  const kind = r.pick(roles);
  const nReal = r.int(1, 5);
  const texts: string[] = Array.from({ length: nReal }, (_, i) => (i === nReal - 1 && r.chance(0.3) ? U : F));
  for (let i = r.int(0, 2); i > 0; i--) texts.push(B);
  const staleAfter = r.pick([undefined, 1, 3]);
  const back = kind === "conflict" ? 0 : r.int(0, Math.min(staleAfter ?? STALE_AFTER, nReal - 1));
  const latest = texts.length;
  const ids = [latest, nReal, Math.max(0, nReal - 1)];
  return {
    participation: r.int(0, 10),
    intensity: r.chance(0.2) ? r.pick(["high", "mid", "low"] as const) : undefined,
    solo: r.chance(0.15),
    quietAsked: r.chance(0.3),
    kind,
    verified: r.chance(0.7),
    hold: r.chance(0.2),
    handOnly: r.chance(0.1),
    asked: r.chance(0.15),
    staleAfter,
    texts,
    candAt: nReal - back,
    path: r.pick(["ready", "gap"] as const),
    gap: r.chance(0.8) ? { afterId: r.pick(ids), ms: r.pick([300, 800, 1500]), age: r.pick([0, 100, 3000, 5999, 6000, 9000]) } : null,
    speechAfterGap: r.chance(0.25),
    gapEvent: { afterId: r.pick(ids), ms: r.pick([300, 800, 1500]) },
    cooldownAgoMs: r.pick([null, 1000, 10_000, 19_999, 25_000, 60_000]),
    budget: r.chance(0.25) ? { voicePer10Min: r.pick([0, 1, 2]), used: r.pick([0, 0.5, 1, 2]) } : null,
    dialAfter: r.chance(0.3) ? r.int(0, 10) : undefined,
  };
}

describe("floor: 표 (ticket, 지금은 세기만)", () => {
  it("나가는 결정만 표가 있고, 같은 후보 같은 꼴의 내보냄은 통과한다", () => {
    for (const seed of SEEDS) {
      const r = makeRng(seed + 8);
      for (let i = 0; i < 300; i++) {
        const input = randomInput(r);
        for (const cfg of CONFIGS) {
          const d = decideFloor(input, cfg);
          const t = ticketFor(d, input);
          expect(t !== null).toBe(isOutAct(d.act));
          if (!t) continue;
          const form = d.act === "pass" ? input.form : (d.act as FloorForm);
          expect(checkTicket(t, { candidateId: input.id ?? "", form })).toEqual({ ok: true });
        }
      }
    }
  });

  it("표가 없거나, 다른 후보 것이거나, 꼴이 다르면 no_ticket. 부름 길은 경고만", () => {
    const t = { candidateId: "a", act: "hand" as const, code: "form" as const, at: 1 };
    expect(checkTicket(undefined, { candidateId: "a", form: "sound" })).toEqual({ ok: false, code: "no_ticket", warnOnly: false });
    expect(checkTicket(t, { candidateId: "b", form: "hand" }).ok).toBe(false);
    expect(checkTicket(t, { candidateId: "a", form: "sound" }).ok).toBe(false);
    expect(checkTicket(null, { candidateId: "a", form: "sound", call: true })).toEqual({ ok: false, code: "no_ticket", warnOnly: true });
    let tally = EMPTY_TALLY;
    tally = tallyTicket(tally, checkTicket(t, { candidateId: "a", form: "hand" }));
    tally = tallyTicket(tally, checkTicket(undefined, { candidateId: "a", form: "sound" }));
    tally = tallyTicket(tally, checkTicket(undefined, { candidateId: "a", form: "sound", call: true }));
    expect(tally).toEqual({ checked: 3, noTicket: 2, warned: 1 });
    expect(EMPTY_TALLY).toEqual({ checked: 0, noTicket: 0, warned: 0 });
  });
});

// (h) 이미 나간 것: 끊긴 소리와 낮춰 다시 내는 것. 둘째 물결 그림자에서 floor.ts에 줄이 없어 지금 코드와 갈렸던 두 자리
// (onBarge 59건, keepConflictAsHand 26건, docs/pipeline/cycles/c01/w2-notes.md 1절)를 진짜 함수와 견준다
describe("floor: 이미 나간 것 (h)", () => {
  beforeAll(() => setLlm(async () => Promise.reject(new Error("문 시험은 모델을 부르지 않는다"))));
  afterAll(() => setLlm(null));
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  const cutBase: FloorInput = { now: T, form: "sound", intensity: "mid", participation: 5, quiet: false, gap: null, lastRealId: 6, lastSpeechAt: T, verified: true, turnsSince: 5 };

  it("끊긴 소리는 다시 내지 않는다: 다시 말할 수 있으면 다음 틈까지 기다리고(cut_respeak), 아니면 버린다(cut_drop)", () => {
    const ok = { ...cutBase, cut: { playedMs: 1999, restLeft: true, respoken: false } };
    for (const cfg of CONFIGS) expect(decideFloor(ok, cfg)).toMatchObject({ act: "wait", code: "cut_respeak", retry: { on: "gap" } });
    // 이미 낡은 발언 수(turnsSince 5)도, 손 채널(form hand)도, 조용히도, 묶음에서 나옴도 이 결정을 바꾸지 않는다
    expect(decideFloor({ ...ok, form: "hand" }, CURRENT).act).toBe("wait");
    expect(decideFloor({ ...ok, quiet: true }, CURRENT).act).toBe("wait");
    expect(decideFloor({ ...ok, handOnly: true }, CURRENT).act).toBe("wait");
    // 들린 길이: CURRENT 2초, TARGET 5초 (2~5초는 끊긴 문장부터 한 번)
    expect(decideFloor({ ...ok, cut: { ...ok.cut, playedMs: 2000 } }, CURRENT)).toMatchObject({ act: "drop", code: "cut_drop" });
    expect(decideFloor({ ...ok, cut: { ...ok.cut, playedMs: 4999 } }, TARGET).act).toBe("wait");
    expect(decideFloor({ ...ok, cut: { ...ok.cut, playedMs: 5000 } }, TARGET).act).toBe("drop");
    // 길이를 모름, 남은 문장 없음, 이미 한 번 다시 말함, 소리 슬롯 후보가 아님(사설) → 버림
    for (const cut of [{ restLeft: true, respoken: false }, { playedMs: 0, restLeft: false, respoken: false }, { playedMs: 0, restLeft: true, respoken: true }])
      for (const cfg of CONFIGS) expect(decideFloor({ ...cutBase, cut }, cfg)).toMatchObject({ act: "drop", code: "cut_drop" });
    expect(decideFloor({ ...ok, form: "private" }, CURRENT).act).toBe("drop");
    // 다시 말하지 않는 설정
    expect(decideFloor(ok, { ...CURRENT, respeakUnderMs: null }).act).toBe("drop");
  });

  it("진짜 onBarge와 같은 답: 들린 길이, 남은 문장, 이미 다시 말함, 역할 (조용한 멤버 포함 일곱 역할)", () => {
    const KINDS: RoleKind[] = ["conflict", "owner_gap", "research", "feedback", "structure", "quiet_member", "suggest"];
    const r = makeRng(31337);
    const seen: Record<string, number> = {};
    for (let i = 0; i < 600; i++) {
      const kind = r.pick(KINDS);
      const { m, c } = setUp({ participation: r.int(0, 10), kind, verified: true, texts: [F, F, F], path: "ready" });
      const n = r.int(1, 3);
      c.state = "spoken";
      c.t.delivered = NOW - 1000;
      c.sentences = Array.from({ length: n }, () => F);
      c.respoken = r.chance(0.2) || undefined;
      const playedMs = r.pick([undefined, 0, 500, 1759, 1760, 1999, 2000, 3000, 4999, 5000, 6000, 1760 * n, 1760 * n - 1]);
      // 남은 문장: 들린 글자 수(playedMs / MS_PER_CHAR)보다 문장 글자가 많으면 남는다 (turns.ts와 따로 셈)
      const restLeft = playedMs === undefined || c.sentences.join("").length * MS_PER_CHAR > playedMs;
      // 조용한 멤버는 다이얼이 낮으면 채널이 꺼져 꼴이 없다. 그때는 켜졌을 때의 꼴(사설)로 넣는다
      const over = { cut: { playedMs, restLeft, respoken: !!c.respoken }, lastSpeechAt: NOW };
      const input = floorInputOf(m, c, over) ?? floorInputOf(m, c, { ...over, form: "private" })!;
      onBarge(m, playedMs, undefined, c.actionId);
      const today = m.pendingBarge?.cand === c ? "wait" : "drop";
      clearTimeout(m.pendingBarge?.timer);
      const d = decideFloor(input, CURRENT);
      expect(d.act, JSON.stringify({ kind, playedMs, n, respoken: c.respoken })).toBe(today);
      seen[`${kind}:${today}`] = (seen[`${kind}:${today}`] ?? 0) + 1;
    }
    // 소리 슬롯을 쓰는 여섯 역할은 기다림과 버림 양쪽을, 조용한 멤버는 버림만 (소리 슬롯이 아니라 다시 말하지 않는다)
    for (const k of KINDS) expect(seen[`${k}:drop`] ?? 0, `${k}:drop`).toBeGreaterThan(0);
    for (const k of KINDS.filter((x) => x !== "quiet_member")) expect(seen[`${k}:wait`] ?? 0, `${k}:wait`).toBeGreaterThan(0);
    expect(seen["quiet_member:wait"]).toBeUndefined();
  });

  it("낮춰 다시 내는 것은 발언 수로 낡지 않고 처음 낸 때부터 시간으로 낡는다 (CURRENT 15초)", () => {
    const base: FloorInput = { now: T, form: "hand", intensity: "low", participation: 2, quiet: true, gap: null, lastRealId: 9, lastSpeechAt: T - 100, verified: true, turnsSince: 6 };
    // lowered가 없으면 발언 수로 낡아 버린다 (둘째 물결에서 갈렸던 까닭)
    expect(decideFloor(base, CURRENT)).toMatchObject({ act: "drop", code: "stale_turns" });
    expect(decideFloor({ ...base, lowered: { at: T - 14_999 } }, CURRENT)).toMatchObject({ act: "hand", code: "form" });
    expect(decideFloor({ ...base, lowered: { at: T - 15_000 } }, CURRENT)).toMatchObject({ act: "drop", code: "lowered_stale" });
    // TARGET은 조용히에서 손을 안 들고 카드로 내린다
    expect(decideFloor({ ...base, lowered: { at: T - 1000 } }, TARGET)).toMatchObject({ act: "card", code: "muted" });
    expect(decideFloor({ ...base, lowered: { at: T - 1000 } }, { ...CURRENT, loweredFreshMs: null }).act).toBe("hand");
  });

  it("진짜 keepConflictAsHand와 같은 답: 낸 지 15초 안이면 손을 들고, 그 뒤면 안 든다 (발언이 많이 지나도)", () => {
    const r = makeRng(4711);
    let raised = 0;
    let notRaised = 0;
    let staleByTurns = 0;
    for (let i = 0; i < 200; i++) {
      const ago = r.pick([0, 1000, 7000, 14_999, 15_000, 20_000]);
      const nTexts = r.int(1, 8);
      const { m, c } = setUp({ participation: r.int(1, 4), kind: "conflict", verified: true, texts: Array.from({ length: nTexts }, () => F), candAt: 1, path: "ready" });
      c.state = "spoken";
      c.t.delivered = NOW - ago;
      setIntensity(m, "low", "시험");
      const before = m.cands.length;
      keepConflictAsHand(m);
      const h = m.cands.slice(before).find((x) => x.kind === "conflict");
      // 손을 들기 전 순간의 후보 (손을 안 들었으면 같은 발화로 만든 가상의 후보)
      const probe: Candidate = h ? { ...h, state: "preparing", t: { final: h.t.final } } : { ...c, actionId: "probe", state: "preparing", t: { final: c.t.final } };
      const input = floorInputOf(m, probe, { form: "hand", lowered: { at: c.t.delivered } })!;
      const d = decideFloor(input, CURRENT);
      if ((input.turnsSince ?? 0) > STALE_AFTER) staleByTurns++;
      if (h?.state === "raised") {
        raised++;
        expect(d.act, `ago ${ago}, turns ${input.turnsSince}`).toBe("hand");
      } else {
        notRaised++;
        expect(d, `ago ${ago}`).toMatchObject({ act: "drop", code: "lowered_stale" });
      }
    }
    expect(raised).toBeGreaterThan(20);
    expect(notRaised).toBeGreaterThan(20);
    expect(staleByTurns).toBeGreaterThan(20); // 발언 수로는 낡은 경우가 들어 있다
  });
});

// (i) 15절이 TARGET에 들어갔나 (floor-shadow.ts 입력 옮기기에서 흉내 내던 규칙을 floor.ts로 옮겼다)
describe("floor: TARGET의 15절 (i)", () => {
  const gapOpenBase: FloorInput = { now: T, form: "sound", intensity: "mid", participation: 5, quiet: false, gap: { afterId: 4, ms: 1500, at: T }, lastRealId: 4, lastSpeechAt: 0, verified: true };

  it("15-7 부름에 답한 뒤: 여럿이면 소리와 손을 기다리게 하고, 1:1이면 금지하지 않고 카드로 내리기만 한다", () => {
    const after = { ...gapOpenBase, humanUttsSinceAnswer: 1 };
    expect(decideFloor(after, TARGET)).toMatchObject({ act: "wait", code: "post_answer" });
    expect(decideFloor({ ...after, form: "hand" }, TARGET)).toMatchObject({ act: "wait", code: "post_answer" });
    expect(decideFloor({ ...after, solo: true }, TARGET)).toMatchObject({ act: "card", code: "post_answer", retry: null });
    expect(decideFloor({ ...after, solo: true, form: "hand" }, TARGET)).toMatchObject({ act: "card", code: "post_answer" });
    // 1:1 카드는 사람이 말하는 중에도 나간다 (카드는 틈을 안 기다린다)
    expect(decideFloor({ ...after, solo: true, gap: null, lastSpeechAt: T, partialOpen: true }, TARGET).act).toBe("card");
    // 창이 지나면 1:1도 소리
    expect(decideFloor({ ...after, solo: true, humanUttsSinceAnswer: 3 }, TARGET)).toMatchObject({ act: "sound", code: "gap_open" });
    // 대답한 적 없음(비움)이면 막지 않는다. 설정을 받는 짧은 말(ack)은 이 칸을 채우지 않는다 (floor-shadow.test.ts가 진짜 sayNow로 본다)
    expect(decideFloor({ ...gapOpenBase, solo: true }, TARGET).act).toBe("sound");
    // CURRENT에는 이 규칙이 없다
    expect(decideFloor({ ...after, solo: true }, CURRENT).act).toBe("sound");
  });

  it("15-8 몫 규칙은 참석자 셋 이상일 때만 발표 꼴로 본다 (40초 이어 말함과 상태 단계는 참석자 수와 무관)", () => {
    const share = { ...gapOpenBase, topShare: 0.9 };
    expect(decideFloor({ ...share, participants: 2 }, TARGET).act).toBe("sound");
    expect(decideFloor({ ...share }, TARGET).act).toBe("sound"); // 참석자 수를 모르면 몫 규칙을 안 쓴다
    expect(decideFloor({ ...share, participants: 3 }, TARGET)).toMatchObject({ act: "save", code: "phase_hold" });
    expect(decideFloor({ ...share, participants: 3, topShare: 0.69 }, TARGET).act).toBe("sound");
    expect(decideFloor({ ...gapOpenBase, participants: 2, monologueMs: 40_000 }, TARGET)).toMatchObject({ act: "save", code: "phase_hold" });
    expect(decideFloor({ ...gapOpenBase, participants: 1, phase: "procedure" }, TARGET)).toMatchObject({ act: "save", code: "phase_hold" });
  });
});
