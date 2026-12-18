// 여는 말 규칙 (MEETY_OPENING=rule|rule_voice)의 가장자리. 두뇌를 가짜 시계 위에서 바로 부른다 (대본 재생은 미티가 바쁘면 사람이 기다려 주므로
// 사람이 조용한 틈 안에 끼어드는 때를 만들 수 없다).
// 1. 사람이 아닌 것과 사람인 것: 미티 소리일 수 있는 echo 말 하나는 사람 말로 안 친다. final 없는 중간 글은 사람 말로 친다.
// 2. 기다리는 동안 다이얼을 내리거나 회의가 끝나면 안 연다.
// 3. 여는 판단이 찾아보기(LOOKUP)를 내면 규칙 길은 찾아보기를 부르지 않고 생각으로 보관한다 (race는 찾아보기를 부른다).
// 4. 사건 기록: 규칙 길이 race에 없던 참음 판정을 더 적지 않는다. 회의마다 kind "opening" 한 줄을 적는다 (그림자는 shadow: true).
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { z } from "zod";
import type { ModelRole } from "../../../src/lib/live/contract";
import { setLlm, type CallInput, type LlmFn } from "../../../src/lib/live/llm";
import { ANSWER_SYSTEM, PLAN_SYSTEM } from "../../../src/lib/live/prompts";
import { OPEN_TRIGGER } from "../../../src/lib/live/brain/proactive";
import { WEB } from "../../../src/lib/live/brain/web";
import { endMeeting, onParticipation, onPreAnswer, onSpeechStart, onUtterance, resetTemplateCache, shutdownMeetings, startMeeting, subscribe, TIMING, type Meeting, type OutEvent } from "../../../src/lib/live/meeting";
import { OPENING, OPENING_RULE, openingOf, type OpeningMode } from "../../../src/lib/live/opening";
import { TRAIL, trailOf } from "../../../src/lib/live/trail";
import { BASE_TIMING, EPOCH, setupTeam, type Setup } from "../same-output/harness";
import { OPENING_TEXT, slowModel } from "./drive";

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

let setup: Setup;
beforeAll(async () => {
  setup = await setupTeam();
});
const modeWas = OPENING.mode;
const trailWas = TRAIL.on;
const webWas = WEB.on;
afterEach(() => {
  OPENING.mode = modeWas;
  TRAIL.on = trailWas;
  WEB.on = webWas;
});

// 가짜 모델: drive.ts slowModel에 여는 판단의 답만 바꿔 끼우고, 판단과 찾아보기 호출을 센다
interface Calls {
  plan: number;
  lookup: number;
}
function model(openText: string, planMs: number, calls: Calls): LlmFn {
  const base = slowModel({ templates: 0, state: 50, plan: planMs, other: 20 });
  return (async (role: ModelRole, input: CallInput<z.ZodType>) => {
    if (input.system[0] === ANSWER_SYSTEM) calls.lookup++;
    if (input.system[0] === PLAN_SYSTEM && input.user.includes(OPEN_TRIGGER)) {
      calls.plan++;
      await new Promise((r) => setTimeout(r, planMs));
      input.onText?.(openText);
      return { text: openText, out: openText, stat: { role, model: "fake", ms: planMs, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 } };
    }
    return base(role, input);
  }) as LlmFn;
}

const ASK = `ASK\n${OPENING_TEXT}\n근거:`;
async function live(mode: OpeningMode, o: { openText?: string; planMs?: number; trail?: boolean }, body: (m: Meeting, evs: OutEvent[], calls: Calls) => Promise<void>) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "setImmediate", "clearImmediate", "Date"] });
  vi.setSystemTime(EPOCH);
  const calls: Calls = { plan: 0, lookup: 0 };
  try {
    OPENING.mode = mode;
    TRAIL.on = !!o.trail;
    WEB.on = true;
    setLlm(model(o.openText ?? ASK, o.planMs ?? 50, calls));
    resetTemplateCache();
    Object.assign(TIMING, structuredClone(BASE_TIMING), { agent: true });
    const m = startMeeting({ spaceId: setup.spaceId, meetingId: `mt_opening_edge_${Math.random().toString(36).slice(2)}`, title: "꾸미기", agenda: [], intensity: "mid", participation: 7, docIds: [setup.docId], participants: ["기헌", "준영", "태은"] });
    const evs: OutEvent[] = [];
    subscribe(m, (ev) => evs.push(ev));
    await body(m, evs, calls);
  } finally {
    vi.clearAllTimers();
    shutdownMeetings();
    setLlm(null);
    vi.useRealTimers();
  }
}
const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const openings = (m: Meeting, evs: OutEvent[]) => evs.filter((e) => (e.type === "speak" || e.type === "show") && "actionId" in e && m.openingIds.has(e.actionId));
const speakOrShow = (evs: OutEvent[]) => evs.filter((e) => e.type === "speak" || e.type === "show");

describe("사람인 것과 아닌 것", () => {
  it("준비 전에 들어온 echo 말 하나(미티 소리일 수 있는 짧은 말)는 사람 말로 안 친다: 그대로 조용한 틈 뒤에 연다", async () => {
    await live("rule", {}, async (m, evs) => {
      onUtterance(m, { id: 1, t0: 0, t1: 0.4, text: "네네", echo: true });
      expect(m.utts.find((u) => u.id === 1)?.echo).toBe(true);
      await tick(OPENING_RULE.quietMs + 2000);
      expect(openingOf(m)!.outcome).toMatchObject({ go: true, code: "opened", form: "card" });
      expect(openings(m, evs)).toHaveLength(1);
    });
  });
  it("final 없이 중간 글만 와도 사람 말이다: 처음 볼 때 이미 왔으면 판단 모델도 안 부른다", async () => {
    await live("rule_voice", {}, async (m, evs, calls) => {
      onPreAnswer(m, 1, "그럼 오늘은", 0);
      await tick(OPENING_RULE.quietMs + 2000);
      expect(openingOf(m)!.outcome).toMatchObject({ go: false, code: "human_first" });
      expect(calls.plan).toBe(0);
      expect(speakOrShow(evs)).toHaveLength(0);
    });
  });
  it("줄이 와 있어도 조용한 틈 안에 중간 글이 오면 버린다", async () => {
    await live("rule_voice", {}, async (m, evs, calls) => {
      await tick(2500);
      expect(calls.plan).toBe(1);
      expect(openingOf(m)!.line).toBeTruthy();
      onPreAnswer(m, 1, "그럼 오늘은", 0);
      await tick(5000);
      expect(openingOf(m)!.outcome).toMatchObject({ go: false, code: "human_first" });
      expect(speakOrShow(evs)).toHaveLength(0);
    });
  });
});

describe("기다리는 동안 바뀐 것", () => {
  it("다이얼을 먼저 꺼내기를 안 하는 값으로 내리면 안 연다 (role_off)", async () => {
    await live("rule_voice", {}, async (m, evs) => {
      await tick(2500);
      expect(openingOf(m)!.line).toBeTruthy();
      onParticipation(m, 1, false);
      await tick(5000);
      expect(openingOf(m)!.outcome).toMatchObject({ go: false, code: "role_off" });
      expect(speakOrShow(evs)).toHaveLength(0);
    });
  });
  it("회의가 끝나면 안 연다 (ended)", async () => {
    await live("rule_voice", {}, async (m, evs) => {
      await tick(2500);
      expect(openingOf(m)!.line).toBeTruthy();
      void endMeeting(m);
      await tick(5000);
      expect(openingOf(m)!.outcome).toMatchObject({ go: false, code: "ended" });
      expect(openings(m, evs)).toHaveLength(0);
    });
  });
});

describe("여는 판단이 찾아보기(LOOKUP)를 낼 때", () => {
  const LOOKUP = "LOOKUP\n지난 회의에서 정한 부스 예산\n근거:";
  it("규칙 길은 찾아보기를 부르지 않고 생각으로 보관한다. 여는 말도 안 낸다", async () => {
    for (const mode of ["rule", "rule_voice"] as const)
      await live(mode, { openText: LOOKUP }, async (m, evs, calls) => {
        await tick(OPENING_RULE.quietMs + 5000);
        expect(calls.plan, mode).toBe(1);
        expect(calls.lookup, mode).toBe(0);
        expect(openingOf(m)!.outcome, mode).toMatchObject({ go: false, code: "lookup" });
        expect(m.thoughts.some((t) => t.kind === "LOOKUP" && t.text.includes("부스 예산")), mode).toBe(true);
        expect(evs.some((e) => e.type === "think"), mode).toBe(true);
        expect(speakOrShow(evs), mode).toHaveLength(0);
      });
  });
  it("race는 찾아보기를 부른다 (그 길은 규칙을 거치지 않는다)", async () => {
    await live("race", { openText: LOOKUP }, async (m, _evs, calls) => {
      await tick(OPENING_RULE.quietMs + 5000);
      expect(calls.plan).toBe(1);
      expect(calls.lookup).toBe(1);
    });
  });
});

describe("사건 기록", () => {
  type Ev = { kind: string; body: Record<string, unknown> };
  const evOf = (m: Meeting) => trailOf(m).events as unknown as Ev[];
  const suggestHolds = (m: Meeting) => evOf(m).filter((e) => e.kind === "verdict" && e.body.role === "suggest" && e.body.verdict === "hold");
  const lines = (m: Meeting) => evOf(m).filter((e) => e.kind === "opening");

  it("사람이 먼저 말해 판단을 안 부른 회의: 참음 판정을 적지 않고(race도 안 적는다) 여는 말 한 줄만", async () => {
    await live("rule", { trail: true }, async (m) => {
      onSpeechStart(m);
      await tick(OPENING_RULE.quietMs + 2000);
      expect(suggestHolds(m)).toHaveLength(0);
      expect(lines(m)).toHaveLength(1);
      expect(lines(m)[0].body).toMatchObject({ mode: "rule", shadow: false, go: false, code: "human_first", line: "pending" });
    });
  });
  it("판단이 도는 사이 사람이 말을 시작해 판단이 접었다: 판단이 적은 참음 하나뿐 (규칙이 또 안 적는다)", async () => {
    await live("rule", { trail: true, planMs: 2000 }, async (m) => {
      await tick(2200); // 준비 뒤 처음 보고 판단을 불렀다 (답은 아직)
      onPreAnswer(m, 1, "그럼 오늘은", 0);
      await tick(5000);
      const holds = suggestHolds(m);
      expect(holds).toHaveLength(1);
      expect(holds[0].body.via).toBe("plan");
      expect(openingOf(m)!.outcome).toMatchObject({ go: false, code: "human_first" });
      expect(lines(m)[0].body).toMatchObject({ code: "human_first", line: "none" });
    });
  });
  it("판단이 낸 줄을 규칙이 접었다: 규칙이 참음 하나를 적는다 (race가 판단 자리에서 적던 것과 같은 셈)", async () => {
    await live("rule_voice", { trail: true }, async (m) => {
      await tick(2500);
      onSpeechStart(m);
      await tick(5000);
      const holds = suggestHolds(m);
      expect(holds).toHaveLength(1);
      expect(holds[0].body).toMatchObject({ via: "opening", opening: "human_first", code: "speaking" });
      expect(lines(m)[0].body).toMatchObject({ code: "human_first", line: "ready" });
    });
  });
  it("열면 판정은 나섬 하나와 여는 말 한 줄", async () => {
    await live("rule", { trail: true }, async (m) => {
      await tick(OPENING_RULE.quietMs + 2000);
      expect(suggestHolds(m)).toHaveLength(0);
      expect(lines(m)).toHaveLength(1);
      expect(lines(m)[0].body).toMatchObject({ go: true, code: "opened", form: "card", msFromReady: OPENING_RULE.quietMs });
    });
  });
  it("그림자는 회의마다 한 줄(shadow: true)을 적고 판정은 더하지 않는다. 기록을 끄면 아무것도 안 적는다", async () => {
    await live("shadow", { trail: true }, async (m) => {
      await tick(OPENING_RULE.quietMs + 2000);
      expect(lines(m)).toHaveLength(1);
      expect(lines(m)[0].body).toMatchObject({ mode: "shadow", shadow: true, go: true, code: "opened" });
      expect(evOf(m).some((e) => e.body.via === "opening")).toBe(false);
    });
    await live("shadow", { trail: false }, async (m) => {
      await tick(OPENING_RULE.quietMs + 2000);
      expect(lines(m)).toHaveLength(0);
      expect(openingOf(m)!.would).toMatchObject({ go: true, code: "opened" });
    });
  });
});
