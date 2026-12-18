// 발언권 문 그림자 (src/lib/live/floor-shadow.ts, MEETY_FLOOR=shadow, docs/pipeline/target.md 5절, 9절, 10절 S0, 15절) 시험.
// 모델은 부르지 않는다 (가짜 모델과 가짜 시계).
// (가) 출력 같음: 대본 여섯을 MEETY_FLOOR off와 shadow, MEETY_TRAIL off와 on 네 판으로 돌려 golden과 글자 그대로 같은지
// (나) 대본 여섯과 씨앗 임의 회의 3000개를 진짜 두뇌로 돌려, 자리마다 CURRENT 답이 지금 코드의 결정과 같은지.
//      다른 갈래는 아래 KNOWN에 까닭과 어느 쪽이 맞는지를 적었다. 적지 않은 갈래가 나와도, 적은 갈래가 안 나와도 실패한다.
//      자리마다 갈래(지금 결정)를 모두 지났는지도 본다
// (다) 그림자 오류는 삼키고 센다 (라) 표의 크기가 정해져 있다
// (마) 스위치가 꺼지면 씨앗 임의 회의에서도 그림자 함수를 하나도 안 부르고 출력이 켰을 때와 같다
// (바) 손으로 만든 작은 회의에서 표 세기 수 (사) 견주기 함수를 같음과 다름의 표로 고정한다
// 이 회의들은 대본으로 짠 가짜 모델 회의다. 실제 회의를 잰 것이 아니다.
import fs from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { TRAIL, trailOf } from "../../src/lib/live/trail";
import { FLOOR, FLOOR_BRANCHES, FLOOR_CLASSES_MAX, FLOOR_LAST_MAX, FLOOR_SITES, agrees, floorInputOf, floorModeOf, floorShadow, floorShadowOf, targetDir, type FloorBranch, type FloorSite, type TodayAct } from "../../src/lib/live/floor-shadow";
import { setLlm, type LlmFn } from "../../src/lib/live/llm";
import { CURRENT, TARGET, decideFloor, type FloorAct, type FloorDecision } from "../../src/lib/live/floor";
import { onGap, setIntensity, speakFront, tryDeliver } from "../../src/lib/live/brain/turns";
import { keepConflictAsHand, sayNow } from "../../src/lib/live/brain/speak";
import { goldenPath, runScript, serialize, setupTeam, type Script, type Setup } from "./same-output/harness";
import { scripts } from "./same-output/scripts";
import { FINISHED_TEXT, NOW, runToday, setUp, type TodayCase } from "./floor/today";
import { makeRng } from "./floor/rng";
import { emptyMerged, mergeTable, randomScript, type Merged } from "./floor/shadow";

// 회의 끝 저장은 회의 id를 새로 뽑는다. same-output.test.ts와 같게 저장소를 바꿔 끼운다 (아무것도 저장하지 않는다)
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

const SCRIPT_NAMES = ["a-conflict-call-end", "b-card-feedback-owner", "c-research-structure", "d-quiet-suggest", "e-agent-plan", "f-low-dial"];
const SEVEN = ["conflict", "owner_gap", "research", "feedback", "structure", "quiet_member", "suggest"] as const;

let setup: Setup;
let base: Script[];
beforeAll(async () => {
  setup = await setupTeam();
  base = scripts(setup);
});
const trailWas = TRAIL.on;
const floorWas = FLOOR.mode;
afterEach(() => {
  TRAIL.on = trailWas;
  FLOOR.mode = floorWas;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const byName = (name: string) => base.find((x) => x.name === name)!;

describe("(가) 출력 같음: MEETY_FLOOR off와 shadow, MEETY_TRAIL off와 on에서 golden과 글자 그대로 같다", () => {
  for (const name of SCRIPT_NAMES) {
    it(name, async () => {
      const golden = fs.readFileSync(goldenPath(name), "utf8");
      for (const floor of ["off", "shadow"] as const) {
        for (const trail of [false, true]) {
          FLOOR.mode = floor;
          TRAIL.on = trail;
          const run = await runScript(byName(name), setup);
          expect(serialize(run.capture), `floor=${floor} trail=${trail}`).toBe(golden);
          const t = floorShadowOf(run.meeting);
          const floorEvents = trailOf(run.meeting).events.filter((e) => e.kind === "floor");
          if (floor === "off") {
            expect(t).toBeUndefined();
            expect(floorEvents).toEqual([]);
          } else {
            expect(t?.errors).toBe(0);
            // 기록이 켜져 있으면 그림자 결정마다 사건 하나
            expect(floorEvents.length).toBe(trail ? t!.decisions : 0);
          }
        }
      }
    }, 60_000);
  }
});

// ── (나) CURRENT 대 지금 코드 ──
// 다른 갈래마다: 왜 다른지, 어느 쪽이 맞는지. floor.ts나 견주기를 이 표에 맞춰 고치지 않았다.
// 열쇠는 "자리|역할|지금>문 act/code"이다. 역할은 갈래가 나온 역할만 적고, 같은 까닭이면 역할을 *로 묶는다.
// 둘째 물결에 있던 두 갈래는 floor.ts에 줄을 더해 닫았다 (적어 두지 않았으니 다시 나오면 실패한다):
//   onBarge의 "지금은 기다림이나 버림, 문은 손"(59건): 나가던 소리가 끊김(cut) 입력과 respeakUnderMs
//   keepConflictAsHand의 "지금은 손, 문은 발언 수로 낡아 버림"(26건): 이미 낸 것을 낮춤(lowered) 입력과 loweredFreshMs
// 남은 갈래는 floor.ts가 맞고 지금 코드가 다른 둘(낡은 채 태어난 다시 말하기, onGap이 손 채널을 보기 전에 돌아감)과
// 때만 다른 applyDial 하나다. 세 가지 모두 S0라 지금 코드를 고치지 않는다
interface Known {
  why: string;
  right: "today" | "floor" | "both" | "neither";
}
const STALE_RESPEAK: Known = {
  why: "끊겨서 다시 말하는 후보(respeak)는 옛 발화 번호에 낡음 문턱 +2를 얹어 태어난다. 대본 진행자는 미티가 말하는 동안에도 사람 말을 보내므로 끊긴 때 이미 그 문턱을 넘은 채로 태어날 수 있다. 지금 코드는 낡음을 발화가 올 때(utterance.ts → expireStale)만 보므로, 다음 사건이 발화면 버리고 틈이면 낡은 말을 소리로 낸다(순서에 따라 갈림). floor.ts는 결정마다 낡음을 본다",
  right: "floor",
};
const KNOWN: Record<string, Known> = {
  "tryDeliver|*|wait>drop/stale_turns|respoken": STALE_RESPEAK,
  "tryDeliver|*|hand>drop/stale_turns|respoken": STALE_RESPEAK,
  "speakFront|*|sound>drop/stale_turns|respoken": STALE_RESPEAK,
  "speakFront|*|reverify>drop/stale_turns|respoken": STALE_RESPEAK,
  "afterVerify|*|sound>drop/stale_turns|respoken": STALE_RESPEAK,
  "applyDial|*|keep>hand/cooldown": {
    why: "미티가 방금 같은 틈에 앞 후보를 소리로 냈고(쿨다운이 그때부터) 그 뒤 다이얼이 바뀌었다. 미티 자신의 소리는 lastSpeechAt을 안 바꾸므로 틈은 여전히 열린 것으로 읽힌다. CURRENT는 그 틈에서 쿨다운으로 손을 내린다고 답한다. 지금 applyDial은 조용히나 손 채널로 바뀐 것만 손으로 내리고 소리 판단을 하지 않는다. 다음 tryDeliver나 틈에서 지금 코드도 같은 손을 든다. 때만 다르다",
    right: "today",
  },
  "onGap|*|wait>hand/form": {
    why: "손 채널 후보가 앞 후보 뒤에 줄 서 있다가 맨 앞이 됐다. 지금 onGap은 틈이 짧거나 뒤에 새 말이 있으면 손 채널인지 보기 전에 돌아간다. 같은 지금 코드의 tryDeliver는 손이면 틈을 안 기다리고 든다. floor.ts(handWhileSpeaking)는 tryDeliver 쪽 규칙을 따른다. 다음 충분한 틈의 speakFront가 결국 손을 들므로 때만 늦다",
    right: "floor",
  },
};
const knownOf = (key: string): Known | undefined => {
  const [site, , ...rest] = key.split("|");
  return KNOWN[key] ?? KNOWN[`${site}|*|${rest.join("|")}`];
};

const HAND_BRANCHES: readonly FloorBranch[] = ["speakFront:wait", "afterVerify:wait"];
const SPY_MEETINGS = 800; // (마)의 씨앗 임의 회의 수. 이 씨앗에서 열 자리를 모두 지난다
const REPORT = process.env.FLOOR_SHADOW_REPORT; // 보고 표를 받을 파일 (지휘 보고용, 없으면 안 씀)
const report: Record<string, unknown> = {};

async function runAll(list: Script[]): Promise<Merged> {
  const merged = emptyMerged();
  for (const s of list) {
    FLOOR.mode = "shadow";
    const run = await runScript(s, setup);
    mergeTable(merged, floorShadowOf(run.meeting));
  }
  return merged;
}

function checkMerged(m: Merged, label: string) {
  expect(m.errors, `${label} 그림자 오류`).toBe(0);
  expect(m.classOverflow, `${label} 갈래 넘침`).toBe(0);
  const unknown = Object.entries(m.classes)
    .filter(([k]) => !knownOf(k))
    .map(([k, v]) => `${k} ×${v.n} ${JSON.stringify(v.example)}`);
  expect(unknown, `${label}: 적지 않은 다른 갈래`).toEqual([]);
}
// 적어 둔 갈래 가운데 실제로 나온 것 (열쇠의 역할을 *로 바꿔 묶음)
function knownSeen(m: Merged): Set<string> {
  const out = new Set<string>();
  for (const k of Object.keys(m.classes)) {
    if (KNOWN[k]) out.add(k);
    const [site, , ...rest] = k.split("|");
    if (KNOWN[`${site}|*|${rest.join("|")}`]) out.add(`${site}|*|${rest.join("|")}`);
  }
  return out;
}

describe("(나) CURRENT 답과 지금 코드의 결정 (대본으로 짠 가짜 모델 회의. 실제 회의를 잰 것이 아니다)", () => {
  it("대본 여섯", async () => {
    const merged = emptyMerged();
    const per: Record<string, Merged> = {};
    for (const name of SCRIPT_NAMES) {
      FLOOR.mode = "shadow";
      const run = await runScript(byName(name), setup);
      const t = floorShadowOf(run.meeting);
      per[name] = mergeTable(emptyMerged(), t);
      mergeTable(merged, t);
    }
    report.golden = merged;
    report.goldenPer = per;
    checkMerged(merged, "대본 여섯");
    expect(merged.decisions).toBeGreaterThan(10);
    // 대본 여섯에서는 다른 갈래가 하나도 없다
    expect(Object.values(merged.sites).reduce((a, x) => a + x.disagree, 0)).toBe(0);
    // 표: 부름 답은 통과로 센다
    expect(merged.tickets.callPass).toBeGreaterThan(0);
  }, 120_000);

  it("씨앗 임의 회의 3000개", async () => {
    const r = makeRng(20261208);
    const list = Array.from({ length: 3000 }, (_, i) => randomScript(r, base, i));
    const merged = await runAll(list);
    report.random = merged;
    checkMerged(merged, "임의 회의");
    // 남은 다른 갈래는 적어 둔 것과 정확히 같다 (적어 두고 안 나오는 갈래가 있으면 표가 낡은 것)
    expect([...knownSeen(merged)].sort()).toEqual(Object.keys(KNOWN).sort());
    // 닫은 두 갈래: 끊김과 낮춤 자리는 이제 모두 같다
    expect(merged.sites.onBarge?.disagree).toBe(0);
    expect(merged.sites.keepConflictAsHand?.disagree).toBe(0);
    // 자리마다 갈래(지금 결정)를 지났다. 끊김은 기다림과 버림 둘 다, sayNow는 부름 답과 바로 말하기 둘 다.
    // 대본 회의가 못 닿는 갈래(HAND_BRANCHES)는 아래 손으로 만든 회의 시험이 닿는다
    report.branches = merged.branches;
    for (const b of FLOOR_BRANCHES.filter((x) => !HAND_BRANCHES.includes(x))) expect(merged.branches[b] ?? 0, `갈래 ${b}`).toBeGreaterThan(0);
    expect(Object.values(merged.branches).reduce((a, x) => a + x, 0)).toBe(merged.decisions);
    // 자리마다 한 번은 돌았다 (안 돈 자리는 보고에 "안 옴"으로 적는다)
    report.sitesSeen = FLOOR_SITES.filter((s) => merged.sites[s]);
    for (const s of FLOOR_SITES) expect(merged.sites[s], `자리 ${s}`).toBeDefined();
    // 소리 슬롯을 쓰는 여섯 역할은 모두 이 자리들을 지났다. 조용한 멤버는 사설이 team-roles.ts에서 바로 나가 이 파일의 자리에 안 온다 (안 쟀다)
    for (const r of SEVEN.filter((x) => x !== "quiet_member")) expect(merged.target[r], `역할 ${r}`).toBeDefined();
    expect(merged.target.quiet_member).toBeUndefined();
    expect(merged.decisions).toBeGreaterThan(3000);
  }, 600_000);

  // 대본 회의의 가짜 모델은 약속 한 번에 답하고 사람 말은 대본 걸음 사이에만 온다. 그래서 두 갈래에는 안 닿는다:
  //   speakFront:wait   틈에서 맨 앞 후보가 아직 확인 전 (확인 기다림, 또는 쿨다운에 걸렸는데 확인 전)
  //   afterVerify:wait  어긋남을 다시 확인하는 사이 또 누가 말함
  // 진짜 onGap과 speakFront를 손으로 만든 회의에서 불러 닿게 한다
  it("임의 회의가 못 닿는 갈래는 손으로 만든 회의에서 진짜 함수로 닿는다", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    FLOOR.mode = "shadow";
    const merged = emptyMerged();
    // 확인 기다림: 틈이 열려 speakFront까지 갔는데 확인 전
    const a = setUp({ participation: 5, kind: "owner_gap", hold: true, verified: false, texts: [FINISHED_TEXT, FINISHED_TEXT], path: "ready" });
    onGap(a.m, 2, 1500);
    mergeTable(merged, floorShadowOf(a.m));
    // 쿨다운에 걸렸는데 확인 전
    const b = setUp({ participation: 5, kind: "owner_gap", verified: false, texts: [FINISHED_TEXT, FINISHED_TEXT], path: "ready", cooldownAgoMs: 5000 });
    onGap(b.m, 2, 1500);
    mergeTable(merged, floorShadowOf(b.m));
    // 다시 확인하는 사이 또 누가 말함: 확인 모델이 답하기 전에 새 발화가 들어온다
    const c = setUp({ participation: 5, kind: "conflict", verified: true, texts: [FINISHED_TEXT, FINISHED_TEXT, FINISHED_TEXT], candAt: 2, path: "ready" });
    c.m.lastGap = { afterId: 3, ms: 1500, at: NOW };
    c.m.decideStats = []; // 손으로 만든 회의에 없는 칸 (모델 호출 기록)
    setLlm((async () => {
      c.m.utts.push({ id: 4, t0: 4, t1: 5, text: FINISHED_TEXT, speaker: "준영", receivedAt: NOW });
      return { text: "OK\n정한 것과 반대", out: "OK\n정한 것과 반대", stat: { role: "verify", model: "fake", ms: 1, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 } };
    }) as unknown as LlmFn);
    try {
      await speakFront(c.m, "gap");
    } finally {
      setLlm(null);
    }
    expect(c.m.errors, JSON.stringify(c.m.errors)).toEqual([]);
    expect(c.c.state).toBe("ready");
    mergeTable(merged, floorShadowOf(c.m));
    expect(merged.errors).toBe(0);
    for (const br of HAND_BRANCHES) expect(merged.branches[br] ?? 0, `갈래 ${br}`).toBeGreaterThan(0);
    expect(merged.branches["speakFront:wait"]).toBe(2);
    expect(merged.branches["afterVerify:wait"]).toBe(1);
    expect(Object.values(merged.sites).reduce((x, s) => x + s.disagree, 0)).toBe(0);
    report.handBranches = merged.branches;
  });

  afterAll(() => {
    if (REPORT) fs.writeFileSync(REPORT, JSON.stringify(report, null, 1));
  });
});

// ── (다) 오류 ──
describe("(다) 그림자 오류는 삼키고 센다", () => {
  it("깨진 회의 객체로 불러도 던지지 않고 errors가 오른다", () => {
    const evil = new Proxy({} as object, {
      get() {
        throw new Error("깨짐");
      },
    }) as never;
    const c = { actionId: "x", kind: "conflict", uttId: 1, state: "ready", t: { final: 0 } } as never;
    for (const f of [floorShadow.tryDeliver, floorShadow.speakFront, floorShadow.afterVerify, floorShadow.expireStale, floorShadow.applyDial, floorShadow.onBarge] as ((m: never, c: never, t: never) => void)[]) expect(() => f(evil, c, "wait" as never)).not.toThrow();
    expect(() => floorShadow.onGap(evil, c)).not.toThrow();
    expect(() => floorShadow.keepConflictAsHand(evil, c)).not.toThrow();
    expect(() => floorShadow.onRespond(evil, c)).not.toThrow();
    expect(() => floorShadow.sayNow(evil, c)).not.toThrow();
    expect(floorShadowOf(evil)!.errors).toBe(10);
    // 표 세기는 회의 칸을 안 읽는다. 후보 칸이 던져도 삼킨다
    const evilCand = new Proxy({} as object, {
      get() {
        throw new Error("깨짐");
      },
    }) as never;
    const { m } = setUp({ participation: 5, kind: "conflict", texts: [FINISHED_TEXT], path: "ready" });
    expect(() => floorShadow.emitted(m, evilCand, "sound")).not.toThrow();
    expect(() => floorShadow.tryDeliver(m, evilCand, "wait")).not.toThrow();
    expect(floorShadowOf(m)!.errors).toBe(2);
  });

  it("진짜 tryDeliver 안에서 그림자만 읽는 칸이 던져도 지금 코드의 결정은 그대로다", () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const tc: TodayCase = { participation: 5, kind: "owner_gap", verified: true, texts: [FINISHED_TEXT, FINISHED_TEXT], path: "ready", gap: { afterId: 2, ms: 900, age: 100 } };
    FLOOR.mode = "off";
    const off = runToday(tc).outcome;
    FLOOR.mode = "shadow";
    const { m, c } = setUp(tc);
    Object.defineProperty(m, "lastAnsweredUtt", {
      get() {
        throw new Error("깨짐");
      },
    });
    m.lastGap = { afterId: 2, ms: 900, at: NOW - 100 };
    expect(() => tryDeliver(m)).not.toThrow();
    const out = m.events.some((e) => e.ev.type === "speak") ? "sound" : m.events.some((e) => e.ev.type === "hand_raise") ? "hand" : "wait";
    expect(out).toBe(off);
    expect(c.state === "spoken" || c.state === "raised" || c.state === "ready").toBe(true);
    expect(floorShadowOf(m)!.errors).toBeGreaterThan(0);
  });
});

// ── (라) 표의 크기 ──
describe("(라) 표는 크기가 정해져 있고 글을 담지 않는다", () => {
  it("후보 수천, 갈래 수백을 넣어도 상한을 넘지 않는다", () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    FLOOR.mode = "shadow";
    const { m } = setUp({ participation: 5, kind: "conflict", texts: [FINISHED_TEXT, FINISHED_TEXT, FINISHED_TEXT], path: "ready" });
    const SECRET = "그림자 표에 들어가면 안 되는 문장";
    const kinds = [...SEVEN, "answer"] as const;
    let n = 0;
    for (let i = 0; i < 3000; i++) {
      const kind = kinds[i % kinds.length];
      const c = { actionId: `c-${i}`, kind, uttId: (i % 3) + 1, state: i % 5 ? "ready" : "preparing", said: SECRET, against: SECRET, nodeIds: [], factIds: [], sentences: [SECRET], evidence: [], verified: i % 2 === 0, hold: i % 7 === 0, handOnly: i % 11 === 0, queued: false, staleAfter: i % 4, t: { final: NOW - 1000, ready: NOW - 500 } } as never;
      // 일부러 엇갈린 "지금 결정"을 넣어 갈래를 많이 만든다
      floorShadow.tryDeliver(m, c, i % 2 ? "hand" : "wait");
      floorShadow.speakFront(m, c, (["sound", "hand", "wait", "reverify"] as const)[i % 4]);
      floorShadow.afterVerify(m, c, (["sound", "wait", "drop"] as const)[i % 3]);
      floorShadow.onGap(m, c);
      floorShadow.expireStale(m, c, i % 3 ? "keep" : "drop");
      floorShadow.applyDial(m, c, i % 2 ? "hand" : "keep");
      floorShadow.keepConflictAsHand(m, c);
      floorShadow.onBarge(m, c, i % 2 ? "wait" : "drop");
      floorShadow.onRespond(m, c);
      floorShadow.sayNow(m, c);
      floorShadow.emitted(m, c, i % 2 ? "sound" : "hand");
      n += 10;
    }
    const t = floorShadowOf(m)!;
    expect(t.errors).toBe(0);
    expect(t.decisions + t.skipped).toBe(n);
    expect(t.last.size).toBeLessThanOrEqual(FLOOR_LAST_MAX);
    expect(Object.keys(t.classes).length).toBeLessThanOrEqual(FLOOR_CLASSES_MAX);
    expect(t.classOverflow).toBeGreaterThan(0);
    for (const k of Object.keys(t.sites)) expect(FLOOR_SITES).toContain(k);
    for (const k of Object.keys(t.target)) expect([...SEVEN, "call"]).toContain(k);
    expect(Object.keys(t.tickets.noTicketBy).length).toBeLessThanOrEqual(2 * (FLOOR_SITES.length + 1) * 2);
    const dump = JSON.stringify({ ...t, last: [...t.last.entries()] });
    expect(dump).not.toContain(SECRET);
  });
});

// ── (마) 스위치 ──
describe("(마) 스위치", () => {
  it("값: shadow만 그림자, on을 포함한 나머지는 모두 꺼짐", () => {
    expect(floorModeOf("shadow")).toBe("shadow");
    expect(floorModeOf(" shadow ")).toBe("shadow");
    for (const v of [undefined, "", "off", "on", "1", "SHADOW"]) expect(floorModeOf(v)).toBe("off");
  });

  it("꺼지면 그림자 함수를 하나도 안 부르고, 켜면 부른다 (대본 여섯)", async () => {
    const spies = Object.keys(floorShadow).map((k) => vi.spyOn(floorShadow, k as keyof typeof floorShadow));
    FLOOR.mode = "off";
    for (const name of SCRIPT_NAMES) await runScript(byName(name), setup);
    for (const s of spies) expect(s).not.toHaveBeenCalled();
    FLOOR.mode = "shadow";
    for (const name of SCRIPT_NAMES) await runScript(byName(name), setup);
    expect(spies.reduce((a, s) => a + s.mock.calls.length, 0)).toBeGreaterThan(0);
  }, 120_000);

  // 대본 여섯은 열 자리 가운데 넷만 지난다. 씨앗 임의 회의로 열 자리를 모두 지나게 해서, 꺼졌을 때 어느 자리도 그림자를 안 부르는지 본다.
  // 같은 회의를 켜고 돌려 열 자리가 모두 불렸는지(그래서 꺼진 판의 '안 부름'이 빈말이 아닌지)와 출력이 글자 그대로 같은지도 본다
  it("꺼지면 씨앗 임의 회의에서도 열 자리 어디서도 그림자를 안 부르고, 켜면 열 자리를 모두 부르며 출력은 같다", async () => {
    const r = makeRng(20261208);
    const list = Array.from({ length: SPY_MEETINGS }, (_, i) => randomScript(r, base, i));
    const spies = Object.fromEntries(Object.keys(floorShadow).map((k) => [k, vi.spyOn(floorShadow, k as keyof typeof floorShadow)]));
    const off: string[] = [];
    FLOOR.mode = "off";
    TRAIL.on = false;
    for (const s of list) {
      const run = await runScript(s, setup);
      off.push(serialize(run.capture));
      expect(floorShadowOf(run.meeting)).toBeUndefined();
    }
    for (const [k, sp] of Object.entries(spies)) expect(sp, `꺼진 판에서 ${k}`).not.toHaveBeenCalled();
    FLOOR.mode = "shadow";
    TRAIL.on = true;
    for (let i = 0; i < list.length; i++) {
      const run = await runScript(list[i], setup);
      expect(serialize(run.capture), list[i].name).toBe(off[i]);
    }
    for (const site of FLOOR_SITES) expect(spies[site].mock.calls.length, `켠 판에서 ${site}`).toBeGreaterThan(0);
    expect(spies.emitted.mock.calls.length).toBeGreaterThan(0);
  }, 300_000);
});

// ── 사건 기록 (MEETY_TRAIL과 같이 켰을 때) ──
describe("사건 기록", () => {
  it("확인을 기다려 안 낸 말은 참음(verify_pending)으로 남는다 (MEETY_TRAIL=on, 그림자와 상관없이)", () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    TRAIL.on = true;
    FLOOR.mode = "off";
    const { m } = setUp({ participation: 5, kind: "conflict", hold: true, verified: false, texts: [FINISHED_TEXT], path: "ready" });
    tryDeliver(m);
    // 기다림은 판정이 아닌 단계 wait로 남는다 (trail.ts: 후보마다 끝 판정 하나)
    const v = trailOf(m).events.filter((e) => e.kind === "step").map((e) => e.body);
    expect(v).toContainEqual(expect.objectContaining({ role: "conflict", step: "wait", code: "verify_pending", at: "tryDeliver" }));
    TRAIL.on = false;
    const { m: m2 } = setUp({ participation: 5, kind: "conflict", hold: true, verified: false, texts: [FINISHED_TEXT], path: "ready" });
    tryDeliver(m2);
    expect(trailOf(m2).events).toEqual([]);
  });

  it("그림자 결정마다 floor 사건 하나: 자리, 역할, 지금 결정, CURRENT와 TARGET의 act와 code, 표", () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    TRAIL.on = true;
    FLOOR.mode = "shadow";
    const { m } = setUp({ participation: 2, kind: "conflict", verified: true, texts: [FINISHED_TEXT], path: "ready" });
    tryDeliver(m);
    const ev = trailOf(m).events.find((e) => e.kind === "floor");
    expect(ev?.body).toMatchObject({ site: "tryDeliver", role: "conflict", today: "hand", current: { act: "hand", code: "form" }, ticket: "hand" });
    expect(ev?.body.target).toBeDefined();
  });
});

// ── 15-8: 그림자가 문에 넘기는 참석자 수 ──
// 몫 규칙(한 사람 몫이 share 이상이면 발표 꼴)은 참석자가 셋 이상일 때만 쓴다. 그 판정은 floor.ts가 하고, 그림자는 회의의 참석자 수를
// 그대로 넘기기만 한다. 넘기는 값을 진짜 그림자 자리(turns.ts tryDeliver)로 박아 둔다: 같은 회의 상태에서 참석자 둘, 셋, 목록 없음만 바꾼다.
// 문은 floor 사건의 target으로 본다 (그림자는 지금 결정을 바꾸지 않으니 CURRENT 쪽과 실제로 나간 것은 셋 모두 같아야 한다)
describe("15-8: 그림자는 참석자 수를 그대로 문에 넘긴다 (진짜 tryDeliver 자리)", () => {
  function runWith(participants: string[] | undefined) {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    TRAIL.on = true;
    FLOOR.mode = "shadow";
    // 다이얼 2의 어긋남: 지금 코드는 손을 든다. 진짜 말 열 개를 한 사람이 다 말해 몫 창이 차고 몫은 1이다 (이어 말한 시간은 10초라 독백 규칙은 안 걸린다)
    const { m, c } = setUp({ participation: 2, kind: "conflict", verified: true, texts: Array.from({ length: 10 }, () => FINISHED_TEXT), path: "ready" });
    for (const u of m.utts) u.speaker = "기헌";
    (m as { participants?: string[] }).participants = participants;
    const fed = floorInputOf(m, c)!;
    tryDeliver(m);
    const ev = trailOf(m).events.filter((e) => e.kind === "floor");
    const out = m.events.some((e) => e.ev.type === "hand_raise") ? "hand" : m.events.some((e) => e.ev.type === "speak") ? "sound" : "none";
    return { fed, ev, out, table: floorShadowOf(m)! };
  }

  it("참석자 둘이면 몫 규칙을 안 쓰고, 셋이면 발표 꼴로 저장 칸, 목록이 없으면 0으로 넘겨 안 쓴다", () => {
    const two = runWith(["기헌", "준영"]);
    const three = runWith(["기헌", "준영", "민지"]);
    const none = runWith(undefined);
    for (const r of [two, three, none]) {
      expect(r.table.errors).toBe(0);
      expect(r.ev).toHaveLength(1);
      expect(r.ev[0].body).toMatchObject({ site: "tryDeliver", role: "conflict", today: "hand", current: { act: "hand", code: "form" } });
      expect(r.out).toBe("hand");
    }
    // 문(TARGET)이 받은 것: 셋이면 발표 꼴(phase_hold, 저장 칸), 둘과 목록 없음은 발표 꼴이 아니다
    expect(three.ev[0].body.target).toEqual({ act: "save", code: "phase_hold" });
    expect(three.table.target.conflict).toMatchObject({ wait: 1 });
    for (const r of [two, none]) {
      expect(r.ev[0].body.target).not.toEqual({ act: "save", code: "phase_hold" });
      expect((r.ev[0].body.target as { code: string }).code).not.toBe("phase_hold");
    }
    // 그림자가 넘긴 값 (같은 옮김 함수를 같은 순간에 부른 것)
    expect([two.fed.participants, three.fed.participants, none.fed.participants]).toEqual([2, 3, 0]);
    expect(two.fed.topShare).toBe(1);
    expect(two.fed.monologueMs).toBeLessThan(TARGET.presentation!.monologueMs);
    // 같은 입력에 참석자 수만 바꿔 floor.ts에 넣으면 같은 갈림이 나온다 (그림자가 값을 옮기기만 한다는 것의 확인)
    expect(decideFloor({ ...two.fed, participants: 3 }, TARGET)).toMatchObject({ act: "save", code: "phase_hold" });
    expect(decideFloor(three.fed, TARGET)).toMatchObject({ act: "save", code: "phase_hold" });
    expect(decideFloor(two.fed, TARGET).code).not.toBe("phase_hold");
  });
});

// ── (바) 표 세기 수 (손으로 만든 작은 회의) ──
describe("(바) 표 세기", () => {
  it("소리 하나, 부름 답 하나, 낮춰 다시 든 손 하나, 결정 없는 내보냄 하나: checked, noTicket, noDecision, callPass", () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    FLOOR.mode = "shadow";
    // 다이얼 4: 어긋남은 소리 채널이고 urgent가 아니다 (그래서 "끼어들지 마" 뒤 손으로 다시 든다)
    const { m, c } = setUp({ participation: 4, kind: "conflict", verified: true, texts: [FINISHED_TEXT, FINISHED_TEXT], path: "ready" });
    m.lastGap = { afterId: 2, ms: 900, at: NOW };
    tryDeliver(m); // 틈 0.9초: CURRENT 소리(0.8초면 됨), TARGET 기다림(1.5초)
    expect(c.state).toBe("spoken");
    sayNow(m, "answer", [FINISHED_TEXT], []); // 부름 답: 통과로 센다
    setIntensity(m, "low", "시험");
    keepConflictAsHand(m); // 방금 낸 어긋남을 손으로 다시 듦: CURRENT 손, TARGET 카드
    expect(m.cands.filter((x) => x.kind === "conflict" && x.state === "raised").length).toBe(1);
    floorShadow.emitted(m, { ...c, actionId: "결정-없는-후보" }, "sound"); // 그림자 결정이 없던 후보
    const t = floorShadowOf(m)!;
    expect(t.errors).toBe(0);
    expect(t.decisions).toBe(3);
    expect(t.branches).toEqual({ "speakFront:sound": 1, "sayNow:sound:call": 1, "keepConflictAsHand:hand": 1 });
    expect(t.tickets.current).toEqual({ checked: 3, noTicket: 1, warned: 0 });
    expect(t.tickets.target).toEqual({ checked: 3, noTicket: 3, warned: 0 });
    expect(t.tickets.callPass).toBe(1);
    expect(t.tickets.noDecision).toBe(1);
    expect(t.tickets.noTicketBy).toEqual({ "current:none:sound": 1, "target:speakFront:sound": 1, "target:keepConflictAsHand:hand": 1, "target:none:sound": 1 });
    expect(Object.values(t.sites).reduce((a, x) => a + x!.disagree, 0)).toBe(0);
  });

  it("15-7: 설정을 받는 짧은 말(ack)은 부름 답 뒤 수를 열지 않는다 (lastAnsweredUtt를 안 올린다)", () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const { m, c } = setUp({ participation: 5, kind: "conflict", verified: true, texts: [FINISHED_TEXT, FINISHED_TEXT], path: "ready" });
    m.lastAnsweredUtt = 0;
    sayNow(m, "ack", [FINISHED_TEXT], []);
    expect(m.lastAnsweredUtt).toBe(0);
    const at = { gap: { afterId: 2, ms: 1500, at: NOW }, lastSpeechAt: 0 };
    const input = floorInputOf(m, c, at)!;
    expect(input.humanUttsSinceAnswer).toBeUndefined();
    expect(decideFloor(input, TARGET).code).not.toBe("post_answer");
    // 부름 답(answer.ts가 lastAnsweredUtt를 올림) 뒤라면 TARGET은 기다리고, 1:1이면 카드로 내린다. 둘 다 floor.ts가 정한다
    m.lastAnsweredUtt = 2;
    const after = floorInputOf(m, c, at)!;
    expect(after.humanUttsSinceAnswer).toBe(0);
    expect(decideFloor(after, TARGET)).toMatchObject({ act: "wait", code: "post_answer" });
    m.solo = true;
    const solo = floorInputOf(m, c, at)!;
    expect(solo.solo).toBe(true);
    expect(solo.humanUttsSinceAnswer).toBe(0); // 전에는 1:1이면 이 칸을 비워서 흉내 냈다. 이제 칸은 그대로 두고 floor.ts가 solo를 본다
    expect(decideFloor(solo, TARGET)).toMatchObject({ act: "card", code: "post_answer" });
  });
});

// ── (사) 견주기 함수 ──
describe("(사) 견주기", () => {
  const d = (act: FloorAct): FloorDecision => ({ act, form: act === "pass" || act === "wait" ? "sound" : (act as never), code: "form", retry: null, state: "gap" });
  // [자리, 지금 결정, CURRENT act, 같은가]. 자리마다 그 자리가 정하는 것만 견준다.
  // 끊김(onBarge)은 전에 "문이 지금 내지 않으면 같음"으로 봤다(그래서 버림과 기다림이 서로 같았다). floor.ts에 끊김 줄이 생겨 이제
  // 기다림은 wait, 버림은 drop과만 같다
  const PAIRS: [FloorSite, TodayAct, FloorAct, boolean][] = [
    ["tryDeliver", "hand", "hand", true],
    ["tryDeliver", "hand", "sound", false],
    ["tryDeliver", "hand", "card", false],
    ["tryDeliver", "hand", "wait", false],
    ["tryDeliver", "wait", "wait", true],
    ["tryDeliver", "wait", "hand", false],
    ["tryDeliver", "wait", "drop", false],
    ["tryDeliver", "wait", "save", false],
    ["speakFront", "sound", "sound", true],
    ["speakFront", "sound", "pass", true],
    ["speakFront", "sound", "hand", false],
    ["speakFront", "sound", "card", false],
    ["speakFront", "sound", "wait", false],
    ["speakFront", "sound", "drop", false],
    ["speakFront", "reverify", "sound", true],
    ["speakFront", "reverify", "hand", false],
    ["speakFront", "hand", "hand", true],
    ["speakFront", "hand", "sound", false],
    ["speakFront", "wait", "wait", true],
    ["speakFront", "wait", "sound", false],
    ["afterVerify", "sound", "sound", true],
    ["afterVerify", "sound", "drop", false],
    ["afterVerify", "wait", "wait", true],
    ["afterVerify", "drop", "drop", true],
    ["afterVerify", "drop", "wait", false],
    ["afterVerify", "drop", "sound", false],
    ["onGap", "wait", "wait", true],
    ["onGap", "wait", "hand", false],
    ["onGap", "wait", "sound", false],
    ["expireStale", "keep", "sound", true],
    ["expireStale", "keep", "wait", true],
    ["expireStale", "keep", "hand", true],
    ["expireStale", "keep", "drop", false],
    ["expireStale", "drop", "drop", true],
    ["expireStale", "drop", "wait", false],
    ["expireStale", "drop", "sound", false],
    ["applyDial", "keep", "wait", true],
    ["applyDial", "keep", "hand", false],
    ["applyDial", "keep", "sound", false],
    ["applyDial", "hand", "hand", true],
    ["applyDial", "hand", "wait", false],
    ["keepConflictAsHand", "hand", "hand", true],
    ["keepConflictAsHand", "hand", "card", false],
    ["keepConflictAsHand", "hand", "drop", false],
    ["onBarge", "wait", "wait", true],
    ["onBarge", "wait", "drop", false],
    ["onBarge", "wait", "hand", false],
    ["onBarge", "drop", "drop", true],
    ["onBarge", "drop", "wait", false],
    ["onBarge", "drop", "hand", false],
    ["onBarge", "drop", "sound", false],
    ["onRespond", "sound", "pass", true],
    ["onRespond", "sound", "sound", true],
    ["onRespond", "sound", "wait", false],
    ["sayNow", "sound", "pass", true],
    ["sayNow", "sound", "hand", false],
    ["sayNow", "sound", "wait", false],
  ];
  it.each(PAIRS)("%s: 지금 %s, 문 %s → 같음 %s", (site, today, act, same) => {
    expect(agrees(site, today, d(act))).toBe(same);
  });
  it("표가 같음과 다름을 모두 담고, 열 자리를 모두 덮는다", () => {
    expect(PAIRS.filter((p) => p[3]).length).toBeGreaterThan(10);
    expect(PAIRS.filter((p) => !p[3]).length).toBeGreaterThan(10);
    for (const s of FLOOR_SITES) {
      expect(PAIRS.some((p) => p[0] === s && p[3]), `${s} 같음`).toBe(true);
      expect(PAIRS.some((p) => p[0] === s && !p[3]), `${s} 다름`).toBe(true);
    }
  });
  it("TARGET 방향: 기다림, 낮춤, 버림, 냄, 안 버림", () => {
    expect(targetDir("speakFront", "sound", d("wait"), "sound")).toBe("wait");
    expect(targetDir("speakFront", "sound", d("hand"), "sound")).toBe("lower");
    expect(targetDir("tryDeliver", "hand", d("card"), "hand")).toBe("lower");
    expect(targetDir("tryDeliver", "wait", d("sound"), "sound")).toBe("allow");
    expect(targetDir("tryDeliver", "wait", d("drop"), "sound")).toBe("drop");
    expect(targetDir("expireStale", "drop", d("wait"), "sound")).toBe("keep");
    expect(targetDir("expireStale", "keep", d("drop"), "sound")).toBe("drop");
    expect(targetDir("sayNow", "sound", d("pass"), "sound")).toBe("same");
    expect(targetDir("speakFront", "sound", d("save"), "sound")).toBe("wait");
    expect(targetDir("keepConflictAsHand", "hand", d("card"), "hand")).toBe("lower");
    // 끊김: 지금 다시 말하려고 기다림인데 TARGET이 버리면 drop, 지금 버림인데 TARGET이 기다리면 keep, 같으면 same
    expect(targetDir("onBarge", "wait", d("drop"), "sound")).toBe("drop");
    expect(targetDir("onBarge", "drop", d("wait"), "sound")).toBe("keep");
    expect(targetDir("onBarge", "drop", d("drop"), "sound")).toBe("same");
    expect(targetDir("onBarge", "wait", d("wait"), "sound")).toBe("same");
  });
  it("그림자는 floor.ts의 TARGET 하나를 쓴다 (15-3이 floor.ts에 들어가 그림자의 덮어쓰기를 뺐다)", async () => {
    const mod = await import("../../src/lib/live/floor-shadow");
    expect("SHADOW_TARGET" in mod).toBe(false);
    expect(TARGET.privateNeedsGap).toBe(false);
    expect(decideFloor({ now: 1, form: "private", intensity: "mid", participation: 5, quiet: false, gap: null, lastRealId: 3, lastSpeechAt: 1, partialOpen: true, verified: true }, TARGET).act).toBe("private");
    expect(CURRENT.name).toBe("current");
    expect(TARGET.name).toBe("target");
  });
});
