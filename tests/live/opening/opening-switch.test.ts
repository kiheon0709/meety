// 여는 말 스위치 (MEETY_OPENING=race|shadow|rule|rule_voice, 기본 race, src/lib/live/opening.ts).
// 1. 스위치 읽기와 결정 함수(decideOpening)의 표.
// 2. 꺼진 값(race, 비어 있음)과 그림자(shadow)에서는 출력 같음 시험(tests/live/same-output)의 대본 여섯이 골든과 글자 그대로 같다:
//    내보내는 사건, 모델에 보내는 글(system, user, maxTokens, route), 시각까지. 골든은 고치지 않는다.
// 3. 첫머리에 아무도 말하지 않는 대본을 더 돌려 race와 shadow가 글자 그대로 같고, 규칙 길만 여는 때와 꼴이 바뀌는지 본다.
import fs from "node:fs";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { TRAIL } from "../../../src/lib/live/trail";
import { BASE_TIMING, EPOCH, goldenPath, installModel, runScript, serialize, setupTeam, type Script, type Setup } from "../same-output/harness";
import { onSpeechStart, resetTemplateCache, shutdownMeetings, startMeeting, subscribe, TIMING, type OutEvent } from "../../../src/lib/live/meeting";
import { setLlm } from "../../../src/lib/live/llm";
import { scripts } from "../same-output/scripts";
import { OPENING, OPENING_FLOOR, OPENING_RULE, decideOpening, openingModeOf, openingOf, openingShadowRow, type OpeningFacts } from "../../../src/lib/live/opening";
import { CURRENT } from "../../../src/lib/live/floor";

vi.mock("../../../src/server/live-store", async (orig) => {
  const real = await orig<typeof import("../../../src/server/live-store")>();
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

const SCRIPT_NAMES = ["a-conflict-call-end", "b-card-feedback-owner", "c-research-structure", "d-quiet-suggest", "e-agent-plan", "f-low-dial"];
const modeWas = OPENING.mode;
const trailWas = TRAIL.on;
afterEach(() => {
  OPENING.mode = modeWas;
  TRAIL.on = trailWas;
});

describe("스위치 읽기", () => {
  it("비었거나 모르는 값은 race (지금 길)", () => {
    expect(openingModeOf(undefined)).toBe("race");
    expect(openingModeOf("")).toBe("race");
    expect(openingModeOf("on")).toBe("race");
    expect(openingModeOf(" rule ")).toBe("rule");
    expect(openingModeOf("rule_voice")).toBe("rule_voice");
    expect(openingModeOf("shadow")).toBe("shadow");
  });
  it("문은 지금 값 그대로이고 회의 첫머리의 조용함만 틈으로 친다", () => {
    expect({ ...OPENING_FLOOR, name: CURRENT.name, silentStartIsGap: CURRENT.silentStartIsGap }).toEqual(CURRENT);
    expect(OPENING_FLOOR.silentStartIsGap).toBe(true);
  });
});

describe("결정 함수", () => {
  const base: OpeningFacts = { now: 10_000, readyAt: 1000, humanSpoke: false, ended: false, eligible: true, text: "ready" };
  const q = OPENING_RULE.quietMs;
  it("사람이 먼저 말했으면 줄이 있든 없든, 틈이 지났든 아니든 영영 안 연다", () => {
    for (const text of ["pending", "ready", "none"] as const) for (const now of [1000, 1000 + q, 1000 + q + 1]) expect(decideOpening({ ...base, now, text, humanSpoke: true })).toEqual({ act: "drop", code: "human_first" });
  });
  it("준비 전과 조용한 틈 안에서는 기다리고, 틈이 지나야 연다. 줄이 일찍 와도 틈까지 쥔다", () => {
    expect(decideOpening({ ...base, readyAt: null })).toEqual({ act: "wait", until: null });
    expect(decideOpening({ ...base, now: 1000 + q - 1 })).toEqual({ act: "wait", until: 1000 + q });
    expect(decideOpening({ ...base, now: 1000 + q })).toEqual({ act: "go" });
    expect(decideOpening({ ...base, now: 1000 + q, text: "pending" })).toEqual({ act: "wait", until: null });
  });
  it("줄이 없거나 너무 늦거나 끝났거나 먼저 꺼내기를 안 하는 다이얼이면 버린다", () => {
    expect(decideOpening({ ...base, text: "none" })).toEqual({ act: "drop", code: "no_text" });
    expect(decideOpening({ ...base, now: 1000 + OPENING_RULE.maxMs })).toEqual({ act: "drop", code: "late" });
    expect(decideOpening({ ...base, ended: true })).toEqual({ act: "drop", code: "ended" });
    expect(decideOpening({ ...base, eligible: false })).toEqual({ act: "drop", code: "role_off" });
  });
  it("결정에 응답 속도는 들어가지 않는다: 같은 사실이면 언제 물어도 (틈이 지난 뒤) 같은 답", () => {
    for (const now of [1000 + q, 1000 + q + 5000, 1000 + OPENING_RULE.maxMs - 1]) expect(decideOpening({ ...base, now })).toEqual({ act: "go" });
  });
});

describe("꺼진 값과 그림자: 골든 그대로", () => {
  let setup: Setup;
  beforeAll(async () => {
    setup = await setupTeam();
  });
  for (const name of SCRIPT_NAMES)
    it(name, async () => {
      const script = scripts(setup).find((x) => x.name === name)!;
      const golden = fs.readFileSync(goldenPath(name), "utf8");
      TRAIL.on = false;
      for (const mode of ["race", "shadow"] as const) {
        OPENING.mode = mode;
        expect(serialize((await runScript(script, setup)).capture), `${name} ${mode}`).toBe(golden);
      }
      // 사건 기록을 켜도 같다
      TRAIL.on = true;
      OPENING.mode = "shadow";
      expect(serialize((await runScript(script, setup)).capture)).toBe(golden);
      // 여섯 대본은 모두 사람이 곧바로 말을 시작한다. 그래서 규칙 길도 여는 말을 안 내고 판단 모델도 안 불러 골든과 같다
      TRAIL.on = false;
      for (const mode of ["rule", "rule_voice"] as const) {
        OPENING.mode = mode;
        expect(serialize((await runScript(script, setup)).capture), `${name} ${mode}`).toBe(golden);
      }
    }, 120_000);
});

describe("첫머리가 조용한 회의", () => {
  let setup: Setup;
  beforeAll(async () => {
    setup = await setupTeam();
  });
  const silent = (): Script => ({
    name: "opening-silent",
    title: "축제 부스 꾸미기 회의",
    participation: 7,
    participants: ["기헌", "준영", "태은"],
    agenda: [{ title: "꾸미기", expected: ["꾸미기 방향"] }],
    agent: true,
    model: { plan: [{ when: "회의 시작", text: "ASK\n오늘 꾸미기 방향부터 정해 볼까요?\n근거:" }] },
    steps: [{ wait: 6000 }, { say: "부스 꾸미기 이야기를 해요.", who: "기헌" }, { gap: 1600, after: 3000 }, { end: true }],
  });
  type Log = { log: ({ t: number; ev?: { type: string; kind?: string; actionId?: string; canvas?: { title: string } } } & Record<string, unknown>)[] };
  const opened = (s: string) => (JSON.parse(s) as Log).log.filter((e) => e.ev && (e.ev.type === "speak" || e.ev.type === "show") && (e.ev.kind === "suggest" || e.ev.canvas?.title === "회의 시작"));

  it("race와 shadow는 글자 그대로 같고, 그림자는 규칙이라면 열었을 것이라고 적는다", async () => {
    TRAIL.on = false;
    OPENING.mode = "race";
    const race = serialize((await runScript(silent(), setup)).capture);
    OPENING.mode = "shadow";
    const run = await runScript(silent(), setup);
    expect(serialize(run.capture)).toBe(race);
    expect(openingShadowRow(run.meeting)).toEqual({ would: true, code: "opened", raceOpened: true });
    // race는 화면이 붙고 1.5초 뒤 판단 답이 오자마자 소리로 연다
    const o = opened(race);
    expect(o).toHaveLength(1);
    expect(o[0].ev!.type).toBe("speak");
    expect(o[0].t).toBeLessThan(OPENING_RULE.quietMs);
  }, 60_000);

  it("rule은 준비된 뒤 조용한 틈이 지난 때에 화면 카드로, rule_voice는 같은 때에 문을 지나 소리로 연다", async () => {
    TRAIL.on = false;
    for (const mode of ["rule", "rule_voice"] as const) {
      OPENING.mode = mode;
      const run = await runScript(silent(), setup);
      const o = opened(serialize(run.capture));
      expect(o, mode).toHaveLength(1);
      expect(o[0].ev!.type).toBe(mode === "rule" ? "show" : "speak");
      const rec = openingOf(run.meeting)!;
      expect(rec.outcome).toMatchObject({ go: true, code: "opened", form: mode === "rule" ? "card" : "sound" });
      expect(rec.outcome!.at - rec.readyAt!).toBe(OPENING_RULE.quietMs);
      expect(run.meeting.openingIds.has(o[0].ev!.actionId!)).toBe(true);
    }
  }, 60_000);

  // 시험 틀(runScript)과 대본 재생은 미티가 바쁘면 사람이 기다려 주므로, 사람이 조용한 틈 안에 끼어드는 때는 두뇌를 바로 불러 만든다
  it("규칙 길에서 사람이 조용한 틈 안에 말을 시작하면 줄이 와 있어도 버린다", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "setImmediate", "clearImmediate", "Date"] });
    vi.setSystemTime(EPOCH);
    try {
      OPENING.mode = "rule_voice";
      TRAIL.on = false;
      installModel(silent().model);
      resetTemplateCache();
      Object.assign(TIMING, structuredClone(BASE_TIMING), { agent: true });
      const m = startMeeting({ spaceId: setup.spaceId, meetingId: "mt_opening_barge", title: "꾸미기", agenda: [], intensity: "mid", participation: 7, docIds: [setup.docId], participants: ["기헌", "준영", "태은"] });
      const evs: OutEvent[] = [];
      subscribe(m, (ev) => evs.push(ev));
      await vi.advanceTimersByTimeAsync(2500); // 준비, 상태 메모, 판단까지 끝나 줄은 와 있다 (조용한 틈은 아직)
      expect(openingOf(m)!.line).toBeTruthy();
      onSpeechStart(m); // 사람이 말을 시작한다 (final은 아직)
      await vi.advanceTimersByTimeAsync(5000);
      expect(evs.filter((e) => e.type === "speak" || e.type === "show")).toHaveLength(0);
      expect(openingOf(m)!.outcome).toMatchObject({ go: false, code: "human_first" });
    } finally {
      vi.clearAllTimers();
      shutdownMeetings();
      setLlm(null);
      vi.useRealTimers();
    }
  });
});
