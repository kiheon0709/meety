// 근거 검사 그림자 (src/lib/live/ground-shadow.ts, MEETY_GROUND=shadow, docs/pipeline/target.md 9절, 10절 S2 첫 갈래, 11절 T3-ground-0) 시험.
// 모델은 부르지 않는다 (가짜 모델과 가짜 시계). 이 회의들은 대본으로 짠 가짜 모델 회의다. 실제 회의를 잰 것이 아니고,
// 가짜 모델이 낸 말이라 통과와 실패의 비율은 품질 숫자가 아니다. 표가 보여 주는 것은 지금 후보에 어느 칸이 없는가다.
// (가) 출력 같음: 대본 여섯을 MEETY_GROUND off와 shadow, 그리고 다른 S0 스위치(MEETY_TRAIL=on, MEETY_ENTRY=shadow, MEETY_FLOOR=shadow)와 섞어 golden과 글자 그대로 같은지
// (나) 스위치가 꺼지면 그림자 함수를 하나도 안 부른다 (대본 여섯과 씨앗 임의 회의). 부르는 자리마다 스위치를 먼저 보고 인자를 만든다 (소스 훑기)
// (다) 후보를 검사 입력으로 옮기는 것 (손으로 만든 회의) (라) 오류는 삼키고 센다, 표에 글이 없다, 표 크기가 정해져 있다
// (마) 사건 기록: MEETY_TRAIL=on이면 판정마다 "ground" 사건 하나, 몸통에 글이 없다
//
// 돌연변이 목록 (어떤 시험이 어떤 고장을 잡나)
//   S1  부르는 자리 하나에서 스위치 확인을 뺌               → "(나) 부르는 자리마다 스위치를 먼저 본다", "(나) 꺼지면 안 부른다"
//   S2  그림자가 후보나 회의를 고침 (c.sentences를 바꿈 등) → "(가) 출력 같음"
//   S3  그림자 오류를 두뇌로 던짐                           → "(라) 깨진 회의에서도 던지지 않고 errors로 센다"
//   S4  표나 사건 몸통에 말 글을 담음                       → "(라) 표에 글이 없다", "(마) 사건 몸통"
//   S5  부름 답과 설정 대답을 역할로 셈                     → "(다) 역할이 아닌 말은 skipped"
//   S6  웹 근거를 자료(material)로 셈 / 원문 없는 근거를 원문 있는 것처럼 봄 → "(다) 웹과 노션 근거"
//   S7  인용 칸을 들고 오지 않는 것을 빠뜨림(실패)으로 셈    → "(다) 어긋남: 인용은 못 본 칸"
//   S8  자리를 하나 빼먹음 (어느 역할의 말이 검사를 안 지남) → "(나) 부르는 자리마다 ..." (자리 수), "임의 회의: 일곱 역할 모두 검사를 지난다"
//   S9  사설 자리의 ground 사건을 team 범위로 적음 (사설 누출) → "(마) 사설 자리의 ground 사건은 그 사설 나섬과 같은 범위"
//   S10 후보 안 칸(c.ground)을 세는 칸으로 둠 (펼침, JSON에 실림) → "(사) 세지 않는 칸", "(사) 출력, 모델에 보낸 글, snapshot ... 글자 그대로 같다"
//   S11 스위치를 안 보고 후보 안 칸을 실음                       → "(나) 싣는 자리마다 스위치를 먼저 본다", "(사) ... 끄면 후보 안 칸이 하나도 없다"
//   S12 후보 안 칸이 있어도 라벨로 등급을 짐작함 / 노션 원문을 안 실음 → "(사) 자리마다 싣는 것", "(사) 노션 원문이 실리면", "찾기 회의"
//   S13 찾기 결과가 있는데 "없다"를 구조화된 칸으로 안 넘김       → "(아) 찾기 결과가 실린 리서치"
//   S14 찾기 길의 결과 없는 "없다"를 실패로 셈 / 찾기 없는 길도 못 본 칸으로 셈 → "(아) 결과를 안 든 리서치의 없다는 못 본 칸"
//   S15 발언의 수를 판정마다 다시 뽑음 / 글이 바뀌어도 옛 수를 씀 / 발언에 칸을 더함 → "(자) 발언의 수는 발언마다 한 번"
//   S16 웹이나 노션 자리를 못 지남 (자리 하나가 안 쟀다로 남음)  → "아홉 자리 모두 지난다 (정확히)", "찾기 회의"
//   S17 들고 있다 나중에 말하는 결과에 근거를 안 옮김            → "(사) 들고 있다 나중에 말하는 결과"
//   S18 소리로 들고 있다가 나중에 말하는 길(webGapTick)에서 옮김을 빈 줄로 둠 (web.ts copy, held, team-roles.ts held) → "(바) 들고 있다 나중에 말하는 웹 결과", "(바) 들고 있다 나중에 말하는 기록 리서치 결과"
//   S19 웹 인용 글을 돌려주는 결과 객체에 실음 / 끈 판에서도 옆 표에 적음 → "(차) 돌려주는 것은 끔과 그림자에서 같다", "(차) 그림자일 때만", "(카) 끄면 싣는 함수를 하나도 안 부르고 옆 표도 비었다"
//   S20 웹 인용 글을 후보 안 칸으로 안 옮김 / 상한 없이 옮김 → "(차) 후보 안 칸으로", "(차) 크기 상한", "찾기 회의" (source_text 0, 숫자 실패 하나)
//   S21 찾아보기(LOOKUP)의 찾기 결과를 카드와 손 길, 1:1 바로 말하기 길에서 안 옮김 / 맡긴 것을 안 비움 / 리서치 아닌 후보가 가져감 → "(카) 찾아보기", "(카) 맡긴 찾기 결과", "찾기 회의"
//   S22 끊겨 다시 말하는 후보(turns.ts respeak)에 칸을 안 옮김 → "(카) 끊겨 다시 말하는 후보", "찾기 회의"
//   S23 groundInputOf의 실은 근거 돌기에서 겹침 확인(memIds.includes)을 뺌 → "(카) 찾아보기: 후보의 기록 id와 실은 근거가 겹쳐도 한 번만"
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { TRAIL, trailOf } from "../../src/lib/live/trail";
import { ENTRY } from "../../src/lib/live/entry";
import { FLOOR } from "../../src/lib/live/floor-shadow";
import { FORM_OF, GROUND, GROUND_QUERY_MAX, GROUND_SITES, GROUND_SOURCES_MAX, GROUND_TEXT_MAX, UTT_WINDOW, carryGround, groundCarryOf, groundInputOf, groundModeOf, groundShadow, groundShadowOf, type GroundShadowTable } from "../../src/lib/live/ground-shadow";
import { GROUND_FIELDS, GROUND_REASONS, ground, koreanNumbers, type GroundInput } from "../../src/lib/live/grounding";
import type { Candidate, Meeting } from "../../src/lib/live/brain/state";
import type { Utt } from "../../src/lib/live/context";
import { setLlm, type LlmFn } from "../../src/lib/live/llm";
import type { ModelRole } from "../../src/lib/live/contract";
import { durableState, shutdownMeetings, snapshot, startMeeting, subscribe } from "../../src/lib/live/meeting";
import { WEB, webGapTick, webResearch } from "../../src/lib/live/brain/web";
import { research } from "../../src/lib/live/brain/team-roles";
import { lookupAnswer } from "../../src/lib/live/brain/lookup";
import { setTeamLookups, type LookupSource } from "../../src/lib/live/team-lookup";
import { EPOCH, goldenPath, runScript, serialize, setupTeam, type Run, type Script, type Setup } from "./same-output/harness";
import { scripts } from "./same-output/scripts";
import { makeRng } from "./floor/rng";
import { randomScript } from "./floor/shadow";
import { emptyGround, mergeGround, type GroundMerged } from "./ground/tally";
import { SEARCH_SCRIPTS, runSearch } from "./ground/search-meetings";
import { benchEmissions, benchMeeting, summary } from "./ground/bench";
import { WEB_CITED_MAX, keepWebCitedTextWhen, webCitedTextOf, webResultOf, type WebResult } from "../../src/lib/ai/anthropic";
import { fakeWebMessage } from "./ground/web-message";

// 회의가 저장소로 넘기는 것을 모두 받아 적는다 (끔과 그림자에서 글자 그대로 같은지 보려고)
const stored = vi.hoisted(() => ({ list: [] as string[] }));
vi.mock("../../src/server/live-store", async (orig) => {
  const real = await orig<typeof import("../../src/server/live-store")>();
  const note = (name: string, args: unknown[]) => {
    try {
      stored.list.push(JSON.stringify([name, args]));
    } catch (e) {
      stored.list.push(JSON.stringify([name, String(e)]));
    }
  };
  const fake = {
    createMeeting: async (m: { meetingId: string }) => (note("createMeeting", [m]), { id: `se_${m.meetingId}` }),
    saveLiveRecord: async (...a: unknown[]) => void note("saveLiveRecord", a),
    process: async (...a: unknown[]) => void note("process", a),
    getTopics: async (...a: unknown[]) => (note("getTopics", a), null),
    setTopics: async (...a: unknown[]) => void note("setTopics", a),
    endEmpty: async (...a: unknown[]) => void note("endEmpty", a),
  };
  return { ...real, liveStore: () => fake };
});

const SCRIPT_NAMES = ["a-conflict-call-end", "b-card-feedback-owner", "c-research-structure", "d-quiet-suggest", "e-agent-plan", "f-low-dial"];
const SEVEN = ["conflict", "owner_gap", "research", "feedback", "structure", "quiet_member", "suggest"] as const;
const RANDOM_MEETINGS = 400; // 씨앗 임의 회의 수
const REPORT = process.env.GROUND_SHADOW_REPORT; // 보고 표를 받을 파일 (지휘 보고용, 없으면 안 씀)

let setup: Setup;
let base: Script[];
beforeAll(async () => {
  setup = await setupTeam();
  base = scripts(setup);
});
const was = { trail: TRAIL.on, entry: ENTRY.mode, floor: FLOOR.mode, ground: GROUND.mode, web: WEB.on };
afterEach(() => {
  TRAIL.on = was.trail;
  ENTRY.mode = was.entry;
  FLOOR.mode = was.floor;
  GROUND.mode = was.ground;
  WEB.on = was.web;
  vi.useRealTimers();
  vi.restoreAllMocks();
});
const byName = (name: string) => base.find((x) => x.name === name)!;
const S0_ON = () => {
  TRAIL.on = true;
  ENTRY.mode = "shadow";
  FLOOR.mode = "shadow";
};
const S0_OFF = () => {
  TRAIL.on = false;
  ENTRY.mode = "off";
  FLOOR.mode = "off";
};
const report: Record<string, unknown> = {};

describe("스위치 값", () => {
  it("shadow만 그림자, on을 포함한 나머지는 모두 꺼짐", () => {
    expect(groundModeOf("shadow")).toBe("shadow");
    expect(groundModeOf(" shadow ")).toBe("shadow");
    for (const v of [undefined, "", "off", "on", "1", "SHADOW"]) expect(groundModeOf(v)).toBe("off");
  });
});

describe("(가) 출력 같음: MEETY_GROUND off와 shadow, 다른 S0 스위치 끔과 켬에서 golden과 글자 그대로 같다", () => {
  for (const name of SCRIPT_NAMES) {
    it(name, async () => {
      const golden = fs.readFileSync(goldenPath(name), "utf8");
      for (const g of ["off", "shadow"] as const) {
        for (const s0 of [false, true]) {
          if (s0) S0_ON();
          else S0_OFF();
          GROUND.mode = g;
          const run = await runScript(byName(name), setup);
          expect(serialize(run.capture), `ground=${g} s0=${s0}`).toBe(golden);
          const t = groundShadowOf(run.meeting);
          const events = trailOf(run.meeting).events.filter((e) => e.kind === "ground");
          if (g === "off") {
            expect(t).toBeUndefined();
            expect(events).toEqual([]);
          } else {
            expect(t?.errors).toBe(0);
            expect(events.length).toBe(s0 ? t!.checked : 0);
          }
        }
      }
    }, 120_000);
  }
});

describe("(나) 스위치가 꺼지면 그림자를 안 부른다", () => {
  // 부르는 자리는 두뇌 파일에 한 줄씩이고, 그 줄은 스위치를 먼저 본 뒤에야 인자를 만든다 (꺼진 판에서는 인자 식이 하나도 안 돈다)
  it("부르는 자리마다 스위치를 먼저 본다 (소스 훑기), 자리 이름마다 한 곳", () => {
    const dir = path.join(__dirname, "../../src/lib/live/brain");
    const seen: string[] = [];
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".ts"))) {
      const lines = fs.readFileSync(path.join(dir, f), "utf8").split("\n");
      lines.forEach((line, i) => {
        if (!line.includes("groundShadow.")) return;
        expect(line, `${f}:${i + 1}`).toMatch(/^\s*if \(GROUND\.mode === "shadow"\) groundShadow\.out\(m, c, "([a-z]+)"/);
        seen.push(/groundShadow\.out\(m, c, "([a-z]+)"/.exec(line)![1]);
      });
    }
    expect(seen.sort()).toEqual([...GROUND_SITES].sort());
  });

  // 후보 안 칸을 싣는 자리도 같다: 스위치를 먼저 보고, 그 뒤에야 인자를 만든다. 자리마다 몇 곳인지 정확히 본다
  it("싣는 자리마다 스위치를 먼저 본다 (소스 훑기), 자리 수가 정확하다", () => {
    const dir = path.join(__dirname, "../../src/lib/live/brain");
    const seen: string[] = [];
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".ts"))) {
      const lines = fs.readFileSync(path.join(dir, f), "utf8").split("\n");
      lines.forEach((line, i) => {
        if (!line.includes("carryGround.")) return;
        expect(line, `${f}:${i + 1}`).toMatch(/^\s*if \(GROUND\.mode === "shadow"\) carryGround\.(records|web|notion|held|copy|lookup|lookupEnd|plan)\(/);
        seen.push(`${f}:${/carryGround\.([A-Za-z]+)\(/.exec(line)![1]}`);
      });
    }
    // T3-ground-1c에서 다섯 줄을 더했다: 먼저 꺼내기의 찾아보기가 맡기고(web.ts lookup) 비우는 줄(web.ts lookupEnd), 그 찾기 뒤에 생기는 리서치 후보가 가져가는 두 자리
    // (proactive.ts sayProactive의 카드와 손 길, speak.ts sayNow의 1:1 바로 말하기 길), 끊긴 말을 다시 말하는 복사본(turns.ts respeak)
    expect(seen.sort()).toEqual(["lookup.ts:notion", "proactive.ts:plan", "speak.ts:plan", "team-roles.ts:held", "team-roles.ts:records", "turns.ts:copy", "web.ts:copy", "web.ts:held", "web.ts:lookup", "web.ts:lookupEnd", "web.ts:web"]);
  });

  it("꺼지면 대본 여섯과 씨앗 임의 회의에서 한 번도 안 부르고, 켜면 부르며 출력은 같다", async () => {
    const r = makeRng(20261209);
    const list = [...SCRIPT_NAMES.map(byName), ...Array.from({ length: 120 }, (_, i) => randomScript(r, base, i))];
    const spy = vi.spyOn(groundShadow, "out");
    S0_OFF();
    GROUND.mode = "off";
    const off: string[] = [];
    for (const s of list) off.push(serialize((await runScript(s, setup)).capture));
    expect(spy).not.toHaveBeenCalled();
    GROUND.mode = "shadow";
    for (let i = 0; i < list.length; i++) expect(serialize((await runScript(list[i], setup)).capture), list[i].name).toBe(off[i]);
    expect(spy.mock.calls.length).toBeGreaterThan(0);
  }, 300_000);
});

// ── (다) 후보를 검사 입력으로 ──
function fakeMeeting(): Meeting {
  return {
    id: "mt_ground",
    utts: [
      { id: 1, t0: 0, t1: 1, text: "예산은 60만원으로 하죠.", receivedAt: 0 },
      { id: 2, t0: 2, t1: 3, text: "참가자는 12명이에요.", receivedAt: 0, echo: true },
      { id: 3, t0: 4, t1: 5, text: "좋아요.", receivedAt: 0 },
    ],
    ctx: {
      nodes: new Map([
        ["n1", { id: "n1", type: "decision", status: "agreed", topic: "예산", title: "공용 예산", body: "40만원으로 한다", quote: "기헌: 40만원으로 해요" }],
        ["n2", { id: "n2", type: "claim", status: "proposed", topic: "장소", title: "장소", body: "학교 근처 의견" }],
      ]),
      facts: new Map([["f1", { id: "f1", docId: "d1", text: "대관료는 하루 15만원", kind: "number", loc: "기본", quote: "대관료: 하루 15만원" }]]),
    },
  } as unknown as Meeting;
}
function cand(over: Partial<Candidate>): Candidate {
  return { actionId: "a1", kind: "conflict", uttId: 1, state: "ready", said: "", against: "", nodeIds: [], factIds: [], sentences: [], evidence: [], verified: true, hold: false, queued: false, t: { final: 0 }, ...over } as Candidate;
}

describe("(다) 후보를 검사 입력으로", () => {
  it("어긋남: 기록 id와 닻 발언을 근거로, 인용은 후보에 없어 못 본 칸", () => {
    const m = fakeMeeting();
    const c = cand({ nodeIds: ["n1"], sentences: ["지난번에 40만원으로 정했어요."] });
    const input = groundInputOf(m, c);
    expect(input.evidence).toEqual({ utterances: ["1"], memory: ["n1"] });
    expect(input.memory).toEqual([{ id: "n1", text: "공용 예산 40만원으로 한다 기헌: 40만원으로 해요", grade: "material", confirmed: true }]);
    expect(input.notCarried).toEqual(["quote"]);
    const v = ground(input);
    expect(v.ok).toBe(true);
    expect(v.status).toBe("not_checkable");
    expect(v.notCheckable).toEqual(["quote"]);
  });
  it("합의 전 제안만 근거인 어긋남은 proposal_only, 자료 사실은 확정으로 본다", () => {
    const m = fakeMeeting();
    expect(ground(groundInputOf(m, cand({ nodeIds: ["n2"], sentences: ["장소 의견이 있었어요."] }))).reasons.map((r) => r.code)).toEqual(["proposal_only"]);
    expect(ground(groundInputOf(m, cand({ factIds: ["f1"], sentences: ["대관료는 15만원이에요."] }))).reasons).toEqual([]);
  });
  it("후보 안 칸이 없는 후보의 웹과 노션 근거: 제목과 주소만 있어 원문 없음, 등급은 라벨로 짐작 (웹은 바깥 글)", () => {
    const m = fakeMeeting();
    const web = cand({ kind: "research", evidence: [{ label: "웹 · 어떤 글", loc: "https://example.com/a" }], sentences: ["평균은 20만원이래요."] });
    const input = groundInputOf(m, web);
    expect(input.memory).toEqual([{ id: "ext:0", grade: "outside" }]);
    const v = ground(input);
    expect(v.outsideOnly).toBe(true);
    expect(v.ok).toBe(true);
    expect(v.notCheckable).toEqual(["quote", "source_text"]);
    const notion = cand({ kind: "research", evidence: [{ label: "노션 · 회의록", loc: "https://notion.so/x" }], sentences: ["회의록에 있어요."] });
    expect(groundInputOf(m, notion).memory).toEqual([{ id: "ext:0", grade: "material" }]);
    // 갈등 구조 근거처럼 주소가 없는 발언 인용은 근거 칸으로 옮기지 않는다
    expect(groundInputOf(m, cand({ kind: "structure", evidence: [{ label: "지금 회의 — 기헌", quote: "좋아요." }] })).memory).toEqual([]);
  });
  it("미티가 말하던 동안 들어온 말은 입구 등급이 없으면 self (근거가 못 됨), 있으면 그 등급", () => {
    const m = fakeMeeting();
    const c = cand({ kind: "owner_gap", uttId: 2, sentences: ["12명 기준으로 누가 맡을까요?"] });
    const v = ground(groundInputOf(m, c));
    expect(v.reasons.map((r) => r.code)).toEqual(["self_source", "no_utterance", "number_not_in_evidence"]);
    Object.defineProperty(m.utts[1], "entry", { value: { grade: "meeting_talk" }, enumerable: false });
    expect(ground(groundInputOf(m, c)).reasons).toEqual([]);
  });
  it("카드처럼 다른 글이 나가는 자리는 그 글을 본다", () => {
    const m = fakeMeeting();
    const c = cand({ kind: "structure", sentences: ["두 입장을 정리해 볼까요?"] });
    expect(ground(groundInputOf(m, c, ["A안은 99만원"])).reasons.map((r) => r.code)).toEqual(["number_not_in_evidence"]);
    expect(ground(groundInputOf(m, c)).reasons).toEqual([]);
  });
  it("회의 말은 최근 창까지, 닻 발언은 창 밖이어도 넣는다", () => {
    const m = fakeMeeting();
    const many = Array.from({ length: UTT_WINDOW + 50 }, (_, i) => ({ id: i + 10, t0: 0, t1: 0, text: "좋아요.", receivedAt: 0 }));
    (m as { utts: unknown[] }).utts = [...m.utts, ...many];
    const input = groundInputOf(m, cand({ kind: "owner_gap", uttId: 1 }));
    expect(input.utterances.length).toBe(UTT_WINDOW + 1);
    expect(input.utterances.at(-1)?.id).toBe("1");
  });
  it("역할이 아닌 말(부름 답, 설정 대답)은 skipped", () => {
    const m = fakeMeeting();
    groundShadow.out(m, cand({ kind: "answer", sentences: ["네."] }), "deliver");
    groundShadow.out(m, cand({ kind: "ack", sentences: ["네."] }), "deliver");
    groundShadow.out(m, cand({ kind: "suggest", sentences: ["이렇게 해 봐요."] }), "suggest");
    const t = groundShadowOf(m)!;
    expect(t.skipped).toBe(2);
    expect(t.checked).toBe(1);
    expect(t.roles.suggest).toMatchObject({ checked: 1, pass: 1, sites: { suggest: 1 } });
  });
});

describe("(라) 오류, 글, 크기", () => {
  it("깨진 회의에서도 던지지 않고 errors로 센다", () => {
    const m = { id: "x" } as unknown as Meeting;
    Object.defineProperty(m, "utts", {
      get() {
        throw new Error("깨짐");
      },
    });
    expect(() => groundShadow.out(m, cand({ kind: "suggest" }), "suggest")).not.toThrow();
    expect(groundShadowOf(m)?.errors).toBe(1);
  });
  it("표에 글이 없고, 열쇠는 닫힌 목록 안에서만 생긴다", () => {
    const m = fakeMeeting();
    for (const site of GROUND_SITES) for (const kind of SEVEN) groundShadow.out(m, cand({ kind, nodeIds: ["n1", "n9"], sentences: ["기록에는 없어요. 777만원"] }), site);
    const t = groundShadowOf(m)!;
    const json = JSON.stringify(t);
    for (const u of m.utts) expect(json).not.toContain(u.text);
    expect(json).not.toContain("777");
    expect(json).not.toContain("기록에는");
    for (const r of Object.values(t.roles)) {
      for (const k of Object.keys(r!.reasons)) expect(GROUND_REASONS).toContain(k);
      for (const k of Object.keys(r!.missing)) expect(GROUND_FIELDS).toContain(k);
      for (const k of Object.keys(r!.sites)) expect(GROUND_SITES).toContain(k);
    }
    expect(Object.keys(t.roles).sort()).toEqual([...SEVEN].sort());
  });
});

describe("(마) 사건 기록", () => {
  it("MEETY_TRAIL=on이면 판정마다 ground 사건 하나, 몸통은 코드뿐", () => {
    TRAIL.on = true;
    const m = fakeMeeting();
    groundShadow.out(m, cand({ kind: "conflict", nodeIds: ["n1"], sentences: ["지난번에 40만원으로 정했어요. 777"] }), "deliver");
    const evs = trailOf(m).events.filter((e) => e.kind === "ground");
    expect(evs.length).toBe(1);
    expect(evs[0].body).toEqual({ role: "conflict", site: "deliver", form: "voice", status: "fail", reasons: ["number_not_in_evidence"], missing: ["quote"], grades: ["meeting_talk", "material"], outsideOnly: false, actionId: "a1", uttId: 1 });
    expect(evs[0].meetingId).toBe("mt_ground");
    TRAIL.on = false;
    const m2 = fakeMeeting();
    groundShadow.out(m2, cand({ kind: "suggest" }), "suggest");
    expect(trailOf(m2).events).toEqual([]);
  });
  // 사설 누출 0 (target.md 9절): 사설로 나간 말의 검사 사건은 그 사설의 나섬 사건과 같은 범위에 산다. team 범위로 적으면 trail-store가 team.jsonl에 쓴다
  it("사설 자리의 ground 사건은 그 사설 나섬과 같은 범위 (team이 아니다)", async () => {
    S0_ON();
    GROUND.mode = "shadow";
    const run = await runScript(byName("d-quiet-suggest"), setup);
    const evs = trailOf(run.meeting).events;
    const quiet = evs.filter((e) => e.kind === "ground" && e.body.site === "quiet");
    expect(quiet.length).toBeGreaterThan(0);
    for (const g of quiet) {
      const fire = evs.find((e) => e.kind === "verdict" && e.body.verdict === "fire" && e.body.actionId === g.body.actionId);
      expect(fire?.scope).toMatch(/^private:/);
      expect(g.scope).toBe(fire!.scope);
    }
    // 받는 사람을 모르는 사설 자리는 가장 좁은 범위로
    TRAIL.on = true;
    const m = fakeMeeting();
    groundShadow.out(m, cand({ kind: "quiet_member", sentences: ["의견 있으세요?"] }), "quiet");
    expect(trailOf(m).events.filter((e) => e.kind === "ground").map((e) => e.scope)).toEqual(["private:"]);
  }, 120_000);
  it("자리마다 꼴", () => {
    expect(FORM_OF).toEqual({ deliver: "voice", raise: "hand", research: "card", web: "card", lookup: "card", plan: "card", structure: "card", suggest: "card", quiet: "private" });
  });
});

// ── (바) 웹과 노션 리서치 카드 자리 (대본 여섯과 임의 회의의 가짜 모델은 웹 결과를 안 내서 이 두 자리를 안 지난다) ──
describe("(바) 웹과 노션 카드 자리", () => {
  const SAY = "다른 학교 부스는 하루 평균 30만원 정도 팔았다고 해요.";
  const fake: LlmFn = (async (role: ModelRole) => ({
    text: SAY,
    out: undefined,
    stat: { role, model: "fake", ms: 1, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 },
    web: { searches: 1, sources: [{ title: "어떤 기사", url: "https://example.com/a" }] },
  })) as unknown as LlmFn;
  function meetingOf(): { m: Meeting; u: Utt; events: string[] } {
    setLlm(fake);
    const m = startMeeting({ spaceId: setup.spaceId, title: "찾기 그림자", agenda: [], intensity: "mid", participation: 5, participants: ["기헌", "준영", "태은"] });
    const u: Utt = { id: 3, t0: 0, t1: 2, text: "다른 학교 부스 하루 매출은 얼마였지?", speaker: "준영", receivedAt: Date.now() };
    m.utts.push(u);
    const events: string[] = [];
    // 회의 시작 때 도는 일(어긋날 때 할 말 미리 만들기와 그 지연 표시)은 실제 시계를 타서 판마다 갈린다. 찾기에서 나온 사건만 견준다
    const KEEP = new Set(["draft", "show", "queued", "speak", "hand_raise", "private", "cancel"]);
    subscribe(m, (ev) => void (KEEP.has(ev.type) && events.push(JSON.stringify({ ...ev, actionId: undefined }))));
    return { m, u, events };
  }
  afterEach(() => {
    shutdownMeetings();
    setLlm(null);
    setTeamLookups(setup.spaceId, []);
  });
  it("웹 카드: 바깥 글에만 선 리서치, 인용과 원문은 못 본 칸. 끈 판과 같은 사건", async () => {
    WEB.on = true;
    const runs: string[][] = [];
    for (const g of ["off", "shadow"] as const) {
      GROUND.mode = g;
      const { m, u, events } = meetingOf();
      await webResearch(m, u, "부스 하루 매출 평균", "research");
      runs.push(events);
      const t = groundShadowOf(m);
      if (g === "off") expect(t).toBeUndefined();
      else expect(t?.roles.research).toMatchObject({ checked: 1, pass: 0, fail: 0, notCheckable: 1, outsideOnly: 1, missing: { quote: 1, source_text: 1 }, sites: { web: 1 } });
    }
    expect(runs[1]).toEqual(runs[0]);
  });
  it("노션 카드: 자료 등급, 인용과 원문은 못 본 칸. 끈 판과 같은 사건", async () => {
    const src: LookupSource = { id: "notion", name: "노션", search: async () => ({ found: [{ title: "부스 정리", url: "https://notion.so/p", path: "", text: "부스 하루 평균 30만원" }], calls: 1, ms: 1 }) };
    const runs: string[][] = [];
    for (const g of ["off", "shadow"] as const) {
      GROUND.mode = g;
      const { m, u, events } = meetingOf();
      await lookupAnswer(m, u, "부스 하루 매출", "research", src);
      runs.push(events);
      const t = groundShadowOf(m);
      if (g === "off") expect(t).toBeUndefined();
      // 노션 페이지 글을 후보 안 칸에 실어서 원문은 본다 (말의 30만원이 원문에 있다). 인용은 아직 못 본 칸
      else expect(t?.roles.research).toMatchObject({ checked: 1, notCheckable: 1, outsideOnly: 0, missing: { quote: 1 }, sites: { lookup: 1 } });
    }
    expect(runs[1]).toEqual(runs[0]);
  });
  // 들고 있다 나중에 말하는 길(webGapTick): 찾는 사이 대화가 넘어가 소리 한 문장을 들고 있다가 다음 긴 침묵에 새 후보로 낸다.
  // 처음 후보에 실은 칸이 들고 있는 결과(held)를 거쳐 새 후보로 옮겨지는지 회의 안에서 본다 (싣는 줄의 꼴만 보는 소스 훑기로는 옮김이 빈 줄이어도 못 잡는다)
  // 찾는 사이 같은 주제로 세 마디 더 (답은 아님): 그 결과 지금 말할 차례가 아니어서 들고 있고, 다음 긴 침묵에 주제가 이어져 말한다
  const movedOf = (topic: string) => [`${topic} 이야기를 좀 더 해 봐요`, `${topic}이 궁금하긴 하네요`, `${topic} 말고 재료 이야기도 해요`].map((text, i) => ({ id: 4 + i, text }));
  function heldMeeting(llm: LlmFn, q: string, topic: string): { m: Meeting; u: Utt; events: string[] } {
    const moved = movedOf(topic);
    setLlm(llm);
    const m = startMeeting({ spaceId: setup.spaceId, title: "찾기 그림자", agenda: [], intensity: "mid", participation: 9, participants: ["기헌", "준영", "태은"] });
    const u: Utt = { id: 3, t0: 0, t1: 2, text: q, speaker: "준영", receivedAt: Date.now() };
    m.utts.push(u);
    for (const x of moved) m.utts.push({ id: x.id, t0: x.id * 2, t1: x.id * 2 + 1, text: x.text, speaker: "태은", receivedAt: Date.now() });
    const events: string[] = [];
    const KEEP = new Set(["draft", "show", "queued", "speak", "hand_raise", "private", "cancel"]);
    subscribe(m, (ev) => void (KEEP.has(ev.type) && events.push(JSON.stringify({ ...ev, actionId: undefined }))));
    return { m, u, events };
  }
  const laterOf = (m: Meeting) => m.cands.find((c) => /^아까 그거 찾아봤는데요/.test(c.sentences[0] ?? ""));
  it("들고 있다 나중에 말하는 웹 결과: 바깥 글 등급과 찾기 결과가 새 후보로 옮겨진다 (끄면 칸 없음), 사건은 끈 판과 같다", async () => {
    WEB.on = true;
    const runs: string[][] = [];
    for (const g of ["off", "shadow"] as const) {
      GROUND.mode = g;
      const { m, u, events } = heldMeeting(fake, "다른 학교 부스 하루 매출은 얼마였지?", "부스 매출");
      await webResearch(m, u, "부스 하루 매출 평균", "research");
      expect(m.webHeld).toHaveLength(1);
      webGapTick(m, 6, 2000);
      const later = laterOf(m);
      expect(later, g).toBeDefined();
      if (g === "off") expect(groundCarryOf(later)).toBeUndefined();
      else expect(groundCarryOf(later)).toEqual({ sources: [{ id: "web:0", grade: "outside" }], search: { query: "부스 하루 매출 평균", hits: 1 } });
      runs.push(events);
    }
    expect(runs[1]).toEqual(runs[0]);
  });
  it("들고 있다 나중에 말하는 기록 리서치 결과: 기록 근거 id(자료 등급)와 찾기 결과가 새 후보로 옮겨진다 (끄면 칸 없음), 사건은 끈 판과 같다", async () => {
    const records: LlmFn = (async (role: ModelRole) => ({
      text: "주문은 현장 줄서기로 받기로 했어요.\n근거: n1",
      out: undefined,
      stat: { role, model: "fake", ms: 1, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 },
    })) as unknown as LlmFn;
    const runs: string[][] = [];
    for (const g of ["off", "shadow"] as const) {
      GROUND.mode = g;
      const { m, u, events } = heldMeeting(records, "주문은 어떻게 받기로 했었지?", "주문 어떻게 받기로 한 건지");
      await research(m, u, u.text);
      expect(m.webHeld).toHaveLength(1);
      webGapTick(m, 6, 2000);
      const later = laterOf(m);
      expect(later, g).toBeDefined();
      if (g === "off") expect(groundCarryOf(later)).toBeUndefined();
      else {
        expect(groundCarryOf(later)).toEqual({ sources: [{ id: "n1", grade: "material" }], search: { query: u.text, hits: 1 } });
        // 새 후보에는 nodeIds가 없어도 옮긴 근거로 기록을 찾아 판정한다
        expect(groundInputOf(m, later!).evidence.memory).toEqual(["n1"]);
      }
      runs.push(events);
    }
    expect(runs[1]).toEqual(runs[0]);
  });
});

// ── (사) 후보 안 칸 (c.ground): 코드가 이미 쥔 것만, 그림자에서만, 어디에도 안 실린다 ──
// 회의 하나에서 밖으로 나가는 것 전부: 내보낸 사건(화면과 목소리)과 모델에 보낸 글, snapshot, 되살리기 상태, 저장소로 넘긴 것, ground가 아닌 사건 기록
interface Outside {
  events: string;
  calls: string;
  snapshot: string;
  durable: string;
  stored: string;
  trail: string;
}
function frozen<T>(f: () => T): T {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(EPOCH);
  try {
    return f();
  } finally {
    vi.useRealTimers();
  }
}
async function outsideOf(go: () => Promise<Run & { calls?: unknown[] }>): Promise<{ run: Run; out: Outside }> {
  stored.list = [];
  const run = await go();
  const m = run.meeting;
  const out: Outside = {
    events: serialize(run.capture),
    calls: JSON.stringify((run as { calls?: unknown[] }).calls ?? []),
    snapshot: frozen(() => JSON.stringify(snapshot(m))),
    durable: frozen(() => JSON.stringify(durableState(m))),
    stored: JSON.stringify(stored.list),
    // ground 사건은 그림자에서만 생기는 사건 기록이라 뺀다. 그 사건이 차례 번호를 가져가므로 seq와 parent도 뺀다
    trail: JSON.stringify(trailOf(m).events.filter((e) => e.kind !== "ground").map((e) => {
      const rest: Record<string, unknown> = { ...e };
      delete rest.seq;
      delete rest.parent;
      return rest;
    })),
  };
  return { run, out };
}
// 후보 안 칸을 가진 후보마다: 펼침, JSON, 열쇠 목록, 구조 복사 어디에도 없다
function expectHidden(m: Meeting): number {
  let n = 0;
  for (const c of m.cands) {
    if (!groundCarryOf(c)) continue;
    n++;
    expect(Object.keys(c)).not.toContain("ground");
    expect(JSON.stringify(c)).not.toContain('"ground"');
    expect("ground" in { ...c }).toBe(false);
    expect("ground" in structuredClone(c)).toBe(false);
    expect(Object.getOwnPropertyDescriptor(c, "ground")?.enumerable).toBe(false);
  }
  return n;
}

describe("(사) 후보 안 칸", () => {
  it("자리마다 싣는 것: 기록은 찾기 결과, 웹은 바깥 글 등급과 찾기 결과(원문 없음), 노션은 자료 등급과 정해진 길이의 원문", () => {
    const m = fakeMeeting();
    const rec = cand({ kind: "research", nodeIds: ["n1"], factIds: ["f1"] });
    carryGround.records(rec, "예산 얼마였지?", rec.nodeIds, rec.factIds);
    expect(groundCarryOf(rec)).toEqual({ search: { query: "예산 얼마였지?", hits: 2 } });
    const web = cand({ kind: "research", evidence: [{ label: "노션 · 이름만 노션", loc: "https://example.com/a" }] });
    carryGround.web(web, "부스 평균 매출", [{ title: "노션 · 이름만 노션", url: "https://example.com/a" }]);
    expect(groundCarryOf(web)).toEqual({ sources: [{ id: "web:0", grade: "outside" }], search: { query: "부스 평균 매출", hits: 1 } });
    // 라벨이 "노션"으로 시작해도 코드가 붙인 등급(웹이라 바깥 글)을 쓴다. 라벨 짐작(ext:0)은 안 한다
    expect(groundInputOf(m, web).memory).toEqual([{ id: "web:0", grade: "outside" }]);
    const long = "가".repeat(GROUND_TEXT_MAX + 500);
    const hit = { title: "부스 정리", url: "https://notion.so/p", path: "", text: long };
    const notion = cand({ kind: "research", evidence: [{ label: "노션 · 부스 정리", loc: "https://notion.so/p" }] });
    carryGround.notion(notion, "q".repeat(GROUND_QUERY_MAX + 50), [hit, hit, hit], [hit]);
    const g = groundCarryOf(notion)!;
    expect(g.search).toEqual({ query: "q".repeat(GROUND_QUERY_MAX), hits: 3 });
    expect(g.sources).toHaveLength(1);
    expect(g.sources![0]).toMatchObject({ id: "notion:0", grade: "material" });
    expect(g.sources![0].text!.length).toBe("부스 정리 ".length + GROUND_TEXT_MAX);
    // 근거 수도 정해져 있다
    const many = cand({ kind: "research" });
    carryGround.web(many, "x", Array.from({ length: 20 }, (_, i) => ({ title: `t${i}`, url: `https://e.com/${i}` })));
    expect(groundCarryOf(many)!.sources).toHaveLength(GROUND_SOURCES_MAX);
    expect(groundCarryOf(many)!.search!.hits).toBe(20);
  });
  it("노션 원문이 실리면 숫자 검사가 실제로 돈다: 원문에 있으면 통과, 없으면 실패 (못 본 칸이 아니다)", () => {
    const m = fakeMeeting();
    const hit = { title: "부스 정리", url: "https://notion.so/p", path: "", text: "부스 예산은 하루 30만원" };
    for (const [say, want] of [
      ["노션에 하루 30만원이래요.", []],
      ["노션에 하루 45만원이래요.", ["number_not_in_evidence"]],
    ] as const) {
      const c = cand({ kind: "research", uttId: 1, evidence: [{ label: "노션 · 부스 정리", loc: hit.url }], sentences: [say] });
      carryGround.notion(c, "부스 예산", [hit], [hit]);
      const v = ground(groundInputOf(m, c));
      expect(v.reasons.map((r) => r.code)).toEqual(want);
      expect(v.notCheckable).toEqual(["quote"]);
    }
  });
  it("들고 있다 나중에 말하는 결과: 기록 근거 id와 찾기 결과가 새 후보로 옮겨진다", () => {
    const m = fakeMeeting();
    const c = cand({ kind: "research", nodeIds: ["n1"], factIds: ["f1"], sentences: ["40만원으로 정했어요."] });
    carryGround.records(c, "예산?", c.nodeIds, c.factIds);
    const held = { line: "x" };
    carryGround.held(c, held);
    const later = cand({ kind: "research", actionId: "a2", uttId: 3, sentences: ["아까 그거 찾아봤는데요, 40만원으로 정했어요."] });
    carryGround.copy(held, later);
    expect(Object.keys(held)).toEqual(["line"]);
    const input = groundInputOf(m, later);
    expect(input.evidence.memory).toEqual(["n1", "f1"]);
    expect(input.memory.map((x) => [x.id, x.grade, x.confirmed])).toEqual([
      ["n1", "material", true],
      ["f1", "material", true],
    ]);
    expect(ground(input).reasons).toEqual([]);
    expect(groundCarryOf(later)?.search).toEqual({ query: "예산?", hits: 2 });
    // 안 옮기면 기억 근거가 없어 실패한다 (옮김이 빈말이 아님)
    expect(ground(groundInputOf(m, cand({ kind: "research", actionId: "a3", uttId: 3, sentences: ["40만원으로 정했어요."] }))).reasons.map((r) => r.code)).toContain("no_memory");
  });
  it("세지 않는 칸이고, 싣다가 깨져도 던지지 않는다", () => {
    const c = cand({ kind: "research" });
    carryGround.records(c, "q", [], []);
    expect(expectHidden({ cands: [c] } as unknown as Meeting)).toBe(1);
    const stiff = Object.freeze(cand({ kind: "research" }));
    expect(() => carryGround.records(stiff, "q", [], [])).not.toThrow();
    expect(groundCarryOf(stiff)).toBeUndefined();
    expect(() => carryGround.web(cand({}), "q", null as unknown as [])).not.toThrow();
    expect(() => carryGround.notion(cand({}), "q", [], [{ title: 1, text: null } as unknown as never])).not.toThrow();
    expect(() => carryGround.held(null as unknown as Candidate, {})).not.toThrow();
    expect(() => carryGround.copy(null as unknown as object, {})).not.toThrow();
  });
  it("출력, 모델에 보낸 글, snapshot, 되살리기, 저장, 사건 기록이 끔과 그림자에서 글자 그대로 같다 (대본 여섯, 찾기 회의, 씨앗 임의 회의 400개), 끄면 후보 안 칸이 하나도 없다", async () => {
    const r = makeRng(20261210);
    const scripted: { name: string; go: () => Promise<Run> }[] = [
      ...SCRIPT_NAMES.map((n) => ({ name: n, go: () => runScript(byName(n), setup) })),
      ...SEARCH_SCRIPTS.map((s) => ({ name: s.name, go: () => runSearch(s, setup) })),
      ...Array.from({ length: RANDOM_MEETINGS }, (_, i) => randomScript(r, base, i)).map((s) => ({ name: s.name, go: () => runScript(s, setup) })),
    ];
    let carried = 0;
    for (const s0 of [true, false]) {
      for (const sc of scripted) {
        if (s0) S0_ON();
        else S0_OFF();
        GROUND.mode = "off";
        const off = await outsideOf(sc.go);
        expect(off.run.meeting.cands.filter((c) => groundCarryOf(c)).length, sc.name).toBe(0);
        GROUND.mode = "shadow";
        const sh = await outsideOf(sc.go);
        for (const k of Object.keys(off.out) as (keyof Outside)[]) expect(sh.out[k], `${sc.name} ${k} s0=${s0}`).toBe(off.out[k]);
        carried += expectHidden(sh.run.meeting);
      }
    }
    // 후보 안 칸이 실제로 실렸다 (위 비교가 빈말이 아님)
    expect(carried).toBeGreaterThan(0);
    report.carried = carried;
  }, 600_000);
});

// ── (아) "없다": 찾기를 도는 길은 그 찾기의 결과로 판정, 결과를 안 든 찾기 길은 못 본 칸, 찾기가 없는 길은 실패 ──
describe("(아) 없다", () => {
  const NONE_SAY = "찾아봤는데 기록에는 없어요.";
  it("찾기 결과가 실린 리서치: 빈 찾기 뒤의 없다는 통과, 비지 않은 찾기 뒤의 없다는 none_but_found", () => {
    const m = fakeMeeting();
    for (const hits of [0, 2]) {
      const c = cand({ kind: "research", uttId: 1, nodeIds: ["n1"], sentences: [NONE_SAY] });
      carryGround.web(c, "부스 매출", Array.from({ length: hits }, (_, i) => ({ title: `t${i}`, url: `https://e.com/${i}` })));
      const input = groundInputOf(m, c);
      expect(input.none).toEqual({ query: "부스 매출", hits });
      const v = ground(input);
      expect(v.reasons.map((x) => x.code)).toEqual(hits ? ["none_but_found"] : []);
      expect(v.rules.none).toBe(hits ? "fail" : "pass");
    }
  });
  it("없다고 하지 않는 말에는 찾기 결과를 넘기지 않는다 (찾은 게 있다고 실패하지 않게)", () => {
    const c = cand({ kind: "research", uttId: 1, sentences: ["평균 30만원이래요."] });
    carryGround.web(c, "부스 매출", [{ title: "t", url: "https://e.com" }]);
    expect(groundInputOf(fakeMeeting(), c).none).toBeUndefined();
  });
  it("결과를 안 든 리서치의 없다는 못 본 칸 search, 찾기가 없는 역할의 없다는 그대로 unstructured_none", () => {
    const m = fakeMeeting();
    const research = ground(groundInputOf(m, cand({ kind: "research", uttId: 1, sentences: [NONE_SAY] })));
    expect(research.reasons.map((x) => x.code)).not.toContain("unstructured_none");
    expect(research.notCheckable).toContain("search");
    expect(research.rules.none).toBe("not_checkable");
    for (const kind of ["conflict", "owner_gap", "feedback", "structure", "quiet_member", "suggest"] as const) {
      const v = ground(groundInputOf(m, cand({ kind, uttId: 1, nodeIds: ["n1"], sentences: [NONE_SAY] })));
      expect(v.reasons.map((x) => x.code), kind).toContain("unstructured_none");
      expect(v.notCheckable, kind).not.toContain("search");
    }
    // 없다고 하지 않으면 search는 못 본 칸이 아니다
    expect(ground(groundInputOf(m, cand({ kind: "research", uttId: 1, nodeIds: ["n1"], sentences: ["40만원이에요."] }))).notCheckable).not.toContain("search");
  });
});

// ── (자) 발언의 수는 발언 객체마다 한 번 뽑는다 (판정 하나가 400발언을 다시 뽑지 않게) ──
describe("(자) 발언의 수는 발언마다 한 번", () => {
  it("같은 발언은 두 번째 판정에서 다시 뽑지 않고, 글이 바뀌면 다시 뽑는다. 발언은 고치지 않는다", () => {
    const m = fakeMeeting();
    const keys = m.utts.map((u) => Object.getOwnPropertyNames(u).join(","));
    const a = groundInputOf(m, cand({ kind: "owner_gap" }));
    const b = groundInputOf(m, cand({ kind: "owner_gap", actionId: "a2" }));
    const first = a.utterances[0].numbers;
    expect(first).toBe(b.utterances[0].numbers);
    expect(first).toEqual(koreanNumbers(m.utts[0].text));
    expect(m.utts.map((u) => Object.getOwnPropertyNames(u).join(","))).toEqual(keys);
    (m.utts[0] as { text: string }).text = "예산은 70만원으로 하죠.";
    const c = groundInputOf(m, cand({ kind: "owner_gap", actionId: "a3" }));
    expect(c.utterances[0].numbers).not.toBe(first);
    expect(c.utterances[0].numbers!.map((n) => n.value)).toEqual([700000]);
  });
  it("미리 뽑은 수로 낸 판정과 글에서 바로 뽑은 판정이 같다 (지어낸 회의 말 600개와 후보 2000개)", () => {
    const r = makeRng(20261211);
    const m = benchMeeting(600);
    for (let i = 0; i < 2000; i++) {
      const c = cand({ kind: r.pick(SEVEN), uttId: r.int(1, 600), actionId: `x${i}`, sentences: [r.pick(["30만원이면 돼요", "열두 명이 와요", "13명이요", "3/22까지", "두 배로", "45만원이요", "반으로 줄여요"])] });
      const input = groundInputOf(m, c);
      const plain: GroundInput = { ...input, utterances: input.utterances.map((u) => ({ id: u.id, text: u.text, ...(u.grade ? { grade: u.grade } : {}) })) };
      expect(ground(input)).toEqual(ground(plain));
    }
  }, 120_000);
  it("판정 하나에 드는 시간 (발언 2000개 회의, 숫자가 든 말 50번. 동기, 약속을 안 돌려준다)", () => {
    GROUND.mode = "shadow";
    const ret: unknown = groundShadow.out(benchMeeting(10), cand({ kind: "owner_gap", uttId: 10, sentences: ["30만원이요"] }), "deliver");
    expect(ret).toBeUndefined();
    const times = benchEmissions(benchMeeting(2000), 50);
    expect(times).toHaveLength(50);
    report.bench = summary(times);
  });
});

// ── (차) 웹 근거의 원문: 검색 결과를 두뇌가 받는 꼴로 바꾸는 진짜 함수(src/lib/ai/anthropic.ts webResultOf)에 손으로 쓴 응답 꼴을 넣는다 ──
// 웹 결과는 Anthropic 길만 낸다 (src/lib/live/llm.ts가 webSearch 호출의 사슬을 anthropic 모델로만 거른다. OpenRouter 길의 openai-compat.ts는 웹 결과를 안 만든다)
describe("(차) 웹 근거의 원문", () => {
  const PAGES = [
    { title: "가 기사", url: "https://example.com/a" },
    { title: "나 기사", url: "https://example.org/b" },
    { title: "다 기사", url: "https://example.net/c" },
    { title: "라 기사", url: "https://example.net/d" },
  ];
  const msg = () =>
    fakeWebMessage({
      pages: PAGES,
      lead: "찾아볼게요.",
      say: [
        { text: "하루 평균 30만원이래요.", cites: [{ url: PAGES[1].url, text: "하루 평균 30만원" }, { url: PAGES[1].url, text: "하루 평균 30만원" }, { url: PAGES[1].url, text: "주말엔 더 많이 팔았다" }] },
        { text: " 음료가 잘 팔렸대요.", cites: [{ url: PAGES[0].url, text: "음료 부스가 1위" }] },
      ],
    });
  // 밖에서 볼 수 있는 모든 꼴: JSON, 열쇠 목록(세지 않는 칸까지), 펼침, 구조 복사
  const views = (r: WebResult) => ({
    json: JSON.stringify(r),
    keys: Object.keys(r).join(","),
    own: r.sources.map((x) => Object.getOwnPropertyNames(x).join(",")).join("|"),
    syms: r.sources.map((x) => Object.getOwnPropertySymbols(x).length).join(","),
    spread: JSON.stringify({ ...r, sources: r.sources.map((x) => ({ ...x })) }),
    clone: JSON.stringify(structuredClone(r)),
  });
  it("돌려주는 것은 끔과 그림자에서 JSON, 열쇠, 펼침, 구조 복사까지 같고, 바꾸기 전 꼴 그대로다", () => {
    GROUND.mode = "off";
    const off = webResultOf(msg());
    GROUND.mode = "shadow";
    const sh = webResultOf(msg());
    expect(views(sh)).toEqual(views(off));
    expect(sh).toStrictEqual(off);
    // 인용된 곳이 먼저, 나머지는 결과 차례, 셋까지 (바꾸기 전 코드와 같은 규칙)
    expect(off).toStrictEqual({ searches: 1, sources: [{ title: "나 기사", url: PAGES[1].url }, { title: "가 기사", url: PAGES[0].url }, { title: "다 기사", url: PAGES[2].url }] });
    expect(JSON.stringify(off)).not.toContain("30만원");
  });
  it("그림자일 때만 인용 글을 옆 표에 남긴다: 주소마다 나온 차례, 같은 글은 한 번, 인용이 없는 찾은 곳은 글이 없다", () => {
    GROUND.mode = "off";
    const off = webResultOf(msg());
    expect(off.sources.map(webCitedTextOf)).toEqual([undefined, undefined, undefined]);
    GROUND.mode = "shadow";
    const sh = webResultOf(msg());
    expect(sh.sources.map(webCitedTextOf)).toEqual(["하루 평균 30만원 주말엔 더 많이 팔았다", "음료 부스가 1위", undefined]);
    // 끈 판에서 만든 결과는 뒤에 켜도 글이 없다 (만들 때만 적는다). 같은 제목과 주소의 새 객체로는 못 꺼낸다 (객체가 열쇠)
    expect(off.sources.map(webCitedTextOf)).toEqual([undefined, undefined, undefined]);
    expect(webCitedTextOf({ ...sh.sources[0] })).toBeUndefined();
    expect(webCitedTextOf(null)).toBeUndefined();
    expect(webCitedTextOf("x")).toBeUndefined();
  });
  it("크기 상한, 오류 결과, 깨진 인용, 묻는 함수가 던져도 던지지 않고 결과는 같다", () => {
    GROUND.mode = "shadow";
    const long = fakeWebMessage({ pages: PAGES.slice(0, 1), say: Array.from({ length: 40 }, (_, i) => ({ text: `${i}`, cites: [{ url: PAGES[0].url, text: `${i}번 인용 `.repeat(30) }] })) });
    const r = webResultOf(long);
    expect(webCitedTextOf(r.sources[0])!.length).toBe(WEB_CITED_MAX);
    // 검색 도구 오류: 찾은 곳이 없고 오류 코드만
    const err = webResultOf(fakeWebMessage({ pages: [], error: "max_uses_exceeded", say: [{ text: "NONE" }] }));
    expect(err).toStrictEqual({ searches: 1, sources: [], error: "max_uses_exceeded" });
    // 인용 글이 비었거나 글이 아니면 건너뛴다
    const odd = fakeWebMessage({ pages: PAGES.slice(0, 2), say: [{ text: "x", cites: [{ url: PAGES[0].url, text: "  " }] }] });
    (odd.content.at(-1) as unknown as { citations: unknown[] }).citations.push({ type: "web_search_result_location", url: PAGES[1].url, title: null, cited_text: 7, encrypted_index: "x" });
    expect(webResultOf(odd).sources.map(webCitedTextOf)).toEqual([undefined, undefined]);
    // 묻는 함수가 던지면 꺼짐으로 본다
    keepWebCitedTextWhen(() => {
      throw new Error("깨짐");
    });
    try {
      const a = webResultOf(msg());
      expect(a.sources.map(webCitedTextOf)).toEqual([undefined, undefined, undefined]);
      GROUND.mode = "off";
      expect(views(a)).toEqual(views(webResultOf(msg())));
    } finally {
      keepWebCitedTextWhen(() => GROUND.mode === "shadow");
    }
  });
  it("후보 안 칸으로: 인용 글이 웹 근거의 원문으로 실려 숫자 검사가 실제로 돈다 (인용 없는 찾은 곳이 끼면 못 본 칸 그대로)", () => {
    GROUND.mode = "shadow";
    const r = webResultOf(msg());
    const m = fakeMeeting();
    for (const [say, sources, reasons, missing] of [
      ["하루 평균 30만원이래요.", r.sources.slice(0, 2), [], ["quote"]],
      ["하루 평균 80만원이래요.", r.sources.slice(0, 2), ["number_not_in_evidence"], ["quote"]],
      ["하루 평균 80만원이래요.", r.sources, [], ["quote", "source_text"]],
    ] as const) {
      const c = cand({ kind: "research", uttId: 1, sentences: [say] });
      carryGround.web(c, "부스 매출", sources);
      expect(groundCarryOf(c)!.sources!.map((x) => x.text)).toEqual(sources.map(webCitedTextOf));
      const v = ground(groundInputOf(m, c));
      expect(v.reasons.map((x) => x.code), say).toEqual(reasons);
      expect(v.notCheckable, say).toEqual(missing);
      expect(v.outsideOnly).toBe(true);
    }
    // 원문은 후보 안 칸의 상한까지만
    const c = cand({ kind: "research" });
    const big = { title: "t", url: "u" };
    carryGround.web(c, "q", [big]);
    expect(groundCarryOf(c)!.sources![0].text).toBeUndefined();
    expect(GROUND_TEXT_MAX).toBeGreaterThanOrEqual(WEB_CITED_MAX);
  });
});

// ── (카) 남은 리서치 길의 찾기 결과와 다시 말하는 복사본 (찾기 회의 안에서) ──
describe("(카) 찾아보기와 다시 말하기", () => {
  const research = (m: Meeting) => m.cands.filter((c) => c.kind === "research");
  const byS = (name: string) => SEARCH_SCRIPTS.find((s) => s.name === name)!;
  async function shadowRun(name: string): Promise<Meeting> {
    S0_ON();
    GROUND.mode = "shadow";
    return (await runSearch(byS(name), setup)).meeting;
  }
  it("찾아보기: 카드와 소리 길의 후보에 찾기 결과와 근거 id, 후보의 기록 id와 실은 근거가 겹쳐도 한 번만", async () => {
    for (const name of ["s-plan-lookup-card", "s-plan-lookup-voice"]) {
      const m = await shadowRun(name);
      const cs = research(m);
      expect(cs, name).toHaveLength(1);
      const c = cs[0];
      expect(c.nodeIds).toEqual(["n1"]);
      expect(groundCarryOf(c)).toEqual({ sources: [{ id: "n1", grade: "material" }], search: { query: "주문을 어떻게 받기로 했는지", hits: 1 } });
      // 후보의 nodeIds와 실은 근거가 같은 기록을 가리킨다. 겹침 확인이 없으면 기록 하나가 근거에 두 번 들어간다
      const input = groundInputOf(m, c);
      expect(input.evidence.memory).toEqual(["n1"]);
      expect(input.memory.map((x) => x.id)).toEqual(["n1"]);
      expect(input.memory[0]).toMatchObject({ grade: "material", confirmed: true });
    }
  }, 120_000);
  it("찾아보기: 1:1 바로 말하기(sayNow) 후보는 기록 id 칸이 비어도 실은 근거로 기록을 찾는다", async () => {
    const m = await shadowRun("s-plan-lookup-solo");
    expect(m.solo).toBe(true);
    const [c] = research(m);
    expect(c.state).toBe("spoken");
    expect(c.nodeIds).toEqual([]);
    expect(groundCarryOf(c)).toEqual({ sources: [{ id: "n1", grade: "material" }], search: { query: "주문을 어떻게 받기로 했는지", hits: 1 } });
    const v = ground(groundInputOf(m, c));
    expect(v.reasons).toEqual([]);
    expect(v.notCheckable).toEqual(["quote"]);
    // 칸을 안 실은 같은 후보는 기억 근거가 없어 실패한다 (실음이 빈말이 아님)
    const bare = { ...c } as Candidate;
    expect(ground(groundInputOf(m, bare)).reasons.map((x) => x.code)).toContain("no_memory");
  }, 120_000);
  it("찾아보기의 \"없다\": 찾기 결과가 실려 못 본 칸(search)이 아니라 판정이 난다 (근거 id가 있으니 none_but_found)", async () => {
    const m = await shadowRun("s-plan-lookup-none");
    const [c] = research(m);
    const input = groundInputOf(m, c);
    expect(input.none).toEqual({ query: "주문을 어떻게 받기로 했는지", hits: 1 });
    expect(ground(input).reasons.map((x) => x.code)).toEqual(["none_but_found"]);
    const bare = { ...c } as Candidate;
    expect(ground(groundInputOf(m, bare)).notCheckable).toContain("search");
  }, 120_000);
  it("맡긴 찾기 결과: 리서치 후보 하나만 가져가고, 리서치 아닌 후보는 안 가져가며, 끝나면 비운다", () => {
    const m = fakeMeeting();
    carryGround.lookup(m, "예산?", ["n1", "n9", "f1"]);
    const s = cand({ kind: "suggest" });
    carryGround.plan(m, s);
    expect(groundCarryOf(s)).toBeUndefined();
    const a = cand({ kind: "research" });
    carryGround.plan(m, a);
    expect(groundCarryOf(a)).toEqual({ sources: [{ id: "n1", grade: "material" }, { id: "f1", grade: "material" }], search: { query: "예산?", hits: 2 } });
    const b = cand({ kind: "research", actionId: "a2" });
    carryGround.plan(m, b);
    expect(groundCarryOf(b)).toBeUndefined();
    carryGround.lookup(m, "또?", ["n1"]);
    carryGround.lookupEnd(m);
    carryGround.plan(m, b);
    expect(groundCarryOf(b)).toBeUndefined();
    // 다른 회의의 것은 못 가져간다
    const other = fakeMeeting();
    carryGround.lookup(other, "다른 회의", ["n1"]);
    carryGround.plan(m, b);
    expect(groundCarryOf(b)).toBeUndefined();
    expect(() => carryGround.lookup(null as unknown as Meeting, "q", [])).not.toThrow();
    expect(() => carryGround.plan(m, null as unknown as Candidate)).not.toThrow();
    expect(() => carryGround.lookupEnd(null as unknown as Meeting)).not.toThrow();
  });
  it("끊겨 다시 말하는 후보(turns.ts respeak): 처음 후보의 근거, 원문, 찾기 결과가 옮겨진다", async () => {
    const m = await shadowRun("s-web-respeak");
    const cs = research(m);
    const first = cs.find((c) => !c.respoken)!;
    const again = cs.find((c) => c.respoken)!;
    expect(first.state).toBe("cancelled");
    expect(again.state).toBe("spoken");
    expect(groundCarryOf(again)).toEqual(groundCarryOf(first));
    expect(groundCarryOf(again)!.sources![0].text).toBe("부스 하루 평균 매출은 30만원 안팎이었다.");
    expect(groundCarryOf(again)!.search).toEqual({ query: "대학 축제 부스 하루 평균 매출", hits: 2 });
    expect(Object.keys(again)).not.toContain("ground");
  }, 120_000);
  it("끄면 싣는 함수를 하나도 안 부르고 웹 인용 글 옆 표도 비었다. 켜면 웹 로그의 찾은 곳에서 글을 꺼낼 수 있다", async () => {
    const spies = (["records", "web", "notion", "copy", "held", "lookup", "plan", "lookupEnd"] as const).map((k) => vi.spyOn(carryGround, k));
    const webSources = (m: Meeting) => m.webLog.flatMap((x) => x.sources);
    S0_OFF();
    GROUND.mode = "off";
    let n = 0;
    for (const s of SEARCH_SCRIPTS) {
      const m = (await runSearch(s, setup)).meeting;
      for (const x of webSources(m)) {
        n++;
        expect(webCitedTextOf(x), s.name).toBeUndefined();
      }
    }
    expect(n).toBeGreaterThan(0);
    for (const sp of spies) expect(sp).not.toHaveBeenCalled();
    GROUND.mode = "shadow";
    const m = (await runSearch(byS("s-web-number"), setup)).meeting;
    expect(webSources(m).map(webCitedTextOf)).toEqual(["부스 하루 평균 매출은 30만원 안팎이었다.", "음료 부스가 가장 많이 팔았다."]);
    expect(vi.mocked(carryGround.web)).toHaveBeenCalled();
  }, 300_000);
});

// ── 보고 표: 대본 여섯과 씨앗 임의 회의 (가짜 모델 말이라 비율은 품질 숫자가 아니다) ──
async function runAll(list: Script[], s0: boolean): Promise<GroundMerged> {
  const merged = emptyGround();
  for (const s of list) {
    if (s0) S0_ON();
    else S0_OFF();
    GROUND.mode = "shadow";
    const run = await runScript(s, setup);
    mergeGround(merged, groundShadowOf(run.meeting) as GroundShadowTable | undefined);
  }
  return merged;
}
async function runSearchAll(): Promise<GroundMerged> {
  const merged = emptyGround();
  for (const s of SEARCH_SCRIPTS) {
    S0_ON();
    GROUND.mode = "shadow";
    mergeGround(merged, groundShadowOf((await runSearch(s, setup)).meeting) as GroundShadowTable | undefined);
  }
  return merged;
}

describe("표 세기 (가짜 모델 회의)", () => {
  it("대본 여섯: 그림자 오류 0, 역할 말이 검사를 지난다", async () => {
    const merged = await runAll(SCRIPT_NAMES.map(byName), true);
    expect(merged.errors).toBe(0);
    expect(merged.checked).toBeGreaterThan(0);
    report.golden = merged;
  }, 120_000);

  it("임의 회의: 그림자 오류 0, 일곱 역할 모두 검사를 지난다", async () => {
    const r = makeRng(20261208);
    const list = Array.from({ length: RANDOM_MEETINGS }, (_, i) => randomScript(r, base, i));
    const merged = await runAll(list, true);
    expect(merged.errors).toBe(0);
    report.random = merged;
    report.randomMeetings = RANDOM_MEETINGS;
    const seen = Object.keys(merged.roles).sort();
    report.rolesSeen = seen;
    // 일곱 역할이 모두 검사 자리를 지나야 한다 (자리 하나를 빼먹으면 그 역할이 여기서 빠진다)
    expect(seen).toEqual(["conflict", "feedback", "owner_gap", "quiet_member", "research", "structure", "suggest"]);
  }, 600_000);

  // 웹과 노션 자리는 위 회의들의 가짜 모델이 안 지나서 찾기 회의(ground/search-meetings.ts)를 따로 돌린다
  it("찾기 회의: 웹과 노션 자리를 지나고 자리마다 수가 정확하다", async () => {
    const merged = await runSearchAll();
    expect(merged.errors).toBe(0);
    expect(Object.keys(merged.roles)).toEqual(["research"]);
    const r = merged.roles.research!;
    // 웹 다섯(카드 셋, 소리 하나, 끊겨 다시 말함 하나), 노션 셋, 먼저 꺼내기의 찾아보기 넷(카드 둘, 소리 하나, 1:1 바로 말하기 하나)
    expect(r.sites).toEqual({ web: 5, lookup: 3, plan: 2, deliver: 6 });
    expect({ checked: r.checked, pass: r.pass, fail: r.fail, notCheckable: r.notCheckable, outsideOnly: r.outsideOnly }).toEqual({ checked: 16, pass: 0, fail: 4, notCheckable: 12, outsideOnly: 8 });
    // 찾은 것이 있는데 없다고 함: 웹 하나, 찾아보기 하나. 근거에 없는 숫자: 웹 하나(인용 글에 없는 수), 노션 하나
    expect(r.reasons).toEqual({ none_but_found: 2, number_not_in_evidence: 2 });
    // 웹 근거는 답에 붙은 인용 글을 원문으로 실어서 숫자를 본다 (T3-ground-1c 전에는 source_text 3). 찾아보기의 "없다"도 찾기 결과로 판정한다 (전에는 search).
    // 남은 못 본 칸은 인용(quote) 하나뿐이다. 모델 출력에 그 칸이 없다 (T3-ground-1b)
    expect(r.missing).toEqual({ quote: 16 });
    report.search = merged;
    report.searchMeetings = SEARCH_SCRIPTS.length;
  }, 120_000);

  it("아홉 자리 모두 지난다 (정확히): 대본 여섯, 씨앗 임의 회의, 찾기 회의를 합쳐서", async () => {
    const sites = new Set<string>();
    const add = (m: GroundMerged) => {
      for (const r of Object.values(m.roles)) for (const k of Object.keys(r!.sites)) sites.add(k);
    };
    add(await runAll(SCRIPT_NAMES.map(byName), true));
    const r = makeRng(20261208);
    add(await runAll(Array.from({ length: RANDOM_MEETINGS }, (_, i) => randomScript(r, base, i)), true));
    add(await runSearchAll());
    expect([...sites].sort()).toEqual([...GROUND_SITES].sort());
    report.sitesSeen = [...sites].sort();
    if (REPORT) fs.writeFileSync(REPORT, JSON.stringify(report, null, 2));
  }, 600_000);
});
