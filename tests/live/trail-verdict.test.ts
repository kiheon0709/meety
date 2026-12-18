// 후보마다 끝 판정 하나 (src/lib/live/trail.ts, target.md 6절 "후보마다 끝 상태 하나와 까닭 코드 하나가 꼭 남는다").
// 모델은 부르지 않는다 (가짜 모델과 가짜 시계). 실제 회의를 잰 것이 아니다.
//
// 속성: 기록을 켜고(MEETY_TRAIL=on과 다른 S0 스위치) 대본 여섯과 씨앗 임의 회의를 돌리면
// - 만든 후보(일곱 역할 종류)마다 끝 판정(kind "verdict", verdict "fire" 또는 "hold")이 정확히 하나다.
//   회의 끝 처리를 지난 회의는 모든 후보가, 안 지난 회의는 끝 상태(spoken, raised, shown, cancelled, dropped)에 이른 후보가 하나다.
//   안 지난 회의에서 아직 기다리는 후보(preparing, ready, delivering)는 끝 판정이 없다.
//   다만 카드를 먼저 보이고 소리 차례를 기다리는 후보(갈등 구조, 제안, 리서치)는 카드 나섬 하나가 이미 끝 판정이다.
// - 어느 후보에도 속하지 않는 판정이 없다: actionId가 붙은 판정은 모두 만든 후보의 것이고, 나섬에는 모두 actionId가 붙는다.
// - 기다림(wait 단계)과 끝 판정 뒤의 일(after 단계)도 만든 후보의 것이고, after는 그 후보의 끝 판정을 parent로 가리킨다.
// 보고 표: TRAIL_VERDICT_REPORT=<파일>이면 역할별 후보 수와 끝 판정 수 분포를 적는다 (지휘 보고용).
import fs from "node:fs";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { completeness, TRAIL, trailOf, type TrailEvent } from "../../src/lib/live/trail";
import { ENTRY } from "../../src/lib/live/entry";
import { FLOOR } from "../../src/lib/live/floor-shadow";
import { GROUND } from "../../src/lib/live/ground-shadow";
import type { Meeting } from "../../src/lib/live/brain/state";
import { goldenPath, runScript, serialize, setupTeam, type Script, type Setup } from "./same-output/harness";
import { scripts } from "./same-output/scripts";
import { makeRng } from "./floor/rng";
import { randomScript } from "./floor/shadow";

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

const SEVEN = ["conflict", "owner_gap", "research", "feedback", "structure", "quiet_member", "suggest"] as const;
const SEVEN_SET = new Set<string>(SEVEN);
const OPEN = new Set(["preparing", "ready", "delivering"]);
const SEED = 20261209;
const RANDOM_MEETINGS = 800;
const REPORT = process.env.TRAIL_VERDICT_REPORT;

let setup: Setup;
let base: Script[];
beforeAll(async () => {
  setup = await setupTeam();
  base = scripts(setup);
});
const was = { trail: TRAIL.on, entry: ENTRY.mode, floor: FLOOR.mode, ground: GROUND.mode };
afterEach(() => {
  TRAIL.on = was.trail;
  ENTRY.mode = was.entry;
  FLOOR.mode = was.floor;
  GROUND.mode = was.ground;
});
const S0_ON = () => {
  TRAIL.on = true;
  ENTRY.mode = "shadow";
  FLOOR.mode = "shadow";
  GROUND.mode = "shadow";
};

const isFinal = (e: TrailEvent) => e.kind === "verdict" && (e.body.verdict === "fire" || e.body.verdict === "hold");

// 역할마다: 후보 수, 끝 판정 수가 0·1·2·3 이상인 후보 수
type Row = { cands: number; n0: number; n1: number; n2: number; n3: number };
type Tally = { meetings: number; ended: number; roles: Record<string, Row>; problems: string[]; orphans: number; waits: number; afters: number; byMeeting: Record<string, Row> };
const emptyTally = (): Tally => ({ meetings: 0, ended: 0, roles: Object.fromEntries(SEVEN.map((r) => [r, { cands: 0, n0: 0, n1: 0, n2: 0, n3: 0 }])), problems: [], orphans: 0, waits: 0, afters: 0, byMeeting: {} });

// 회의 끝 처리(endMeeting)를 지났나. 대본의 끝 걸음 말고 말로 끝내도 지난다 (m.ending).
// 시험 정리(shutdownMeetings)도 m.ended를 켜지만 회의 끝 처리는 안 하므로 m.ended로는 못 본다
function tally(into: Tally, name: string, m: Meeting) {
  const ended = m.ending !== undefined;
  into.meetings++;
  if (ended) into.ended++;
  const events = trailOf(m).events;
  // 완결성 함수도 같은 것을 본다: 같은 후보의 끝 판정이 또 남으면 twice가 오른다
  const cc = completeness(trailOf(m));
  if (cc.candidates?.twice) into.problems.push(`${name}: completeness가 본 겹친 끝 판정 ${cc.candidates.twice}개`);
  const cands = m.cands.filter((c) => SEVEN_SET.has(c.kind));
  const ids = new Set(cands.map((c) => c.actionId));
  const finals = new Map<string, TrailEvent[]>();
  for (const e of events) {
    const id = e.body.actionId;
    if (isFinal(e)) {
      if (typeof id === "string") {
        if (!ids.has(id)) {
          into.orphans++;
          into.problems.push(`${name}: 만든 후보가 없는 판정 ${String(e.body.role)} ${String(e.body.verdict)} (${id})`);
        } else finals.set(id, [...(finals.get(id) ?? []), e]);
      } else if (e.body.verdict === "fire") {
        into.orphans++;
        into.problems.push(`${name}: actionId 없는 나섬 ${String(e.body.role)} ${String(e.body.form)}`);
      }
    } else if (e.kind === "step" && (e.body.step === "wait" || e.body.step === "after")) {
      if (e.body.step === "wait") into.waits++;
      else into.afters++;
      if (typeof id !== "string" || !ids.has(id)) into.problems.push(`${name}: 후보가 없는 ${String(e.body.step)} 단계 (${String(id)})`);
      if (e.body.step === "after") {
        const f = typeof id === "string" ? finals.get(id)?.[0] : undefined;
        if (!f || e.parent !== f.seq) into.problems.push(`${name}: after 단계가 끝 판정을 가리키지 않음 (${String(id)})`);
      }
    }
  }
  const mine: Row = { cands: 0, n0: 0, n1: 0, n2: 0, n3: 0 };
  if (!name.startsWith("rand-")) into.byMeeting[name] = mine; // 대본 여섯만 회의별로 (보고 표)
  for (const c of cands) {
    const n = finals.get(c.actionId)?.length ?? 0;
    for (const row of [into.roles[c.kind], mine]) {
      row.cands++;
      if (n === 0) row.n0++;
      else if (n === 1) row.n1++;
      else if (n === 2) row.n2++;
      else row.n3++;
    }
    const first = finals.get(c.actionId)?.[0];
    const cardFirst = first?.body.verdict === "fire" && first.body.form === "card";
    const want = ended || !OPEN.has(c.state) || cardFirst ? 1 : 0;
    if (n !== want) into.problems.push(`${name}: ${c.kind} 후보(${c.state}, 발화 ${c.uttId})의 끝 판정 ${n}개 (${(finals.get(c.actionId) ?? []).map((e) => `${String(e.body.verdict)}:${String(e.body.code ?? e.body.form)}`).join(", ")})`);
  }
}

const report: Record<string, unknown> = {};

describe("후보마다 끝 판정 하나", () => {
  it("대본 여섯: 모든 후보가 끝 판정 하나, 후보 없는 판정 없음, 출력은 golden과 글자 그대로", async () => {
    const t = emptyTally();
    for (const s of base) {
      S0_ON();
      const run = await runScript(s, setup);
      expect(serialize(run.capture), s.name).toBe(fs.readFileSync(goldenPath(s.name), "utf8"));
      tally(t, s.name, run.meeting);
    }
    report.golden = t;
    expect(t.problems).toEqual([]);
    expect(t.orphans).toBe(0);
  }, 120_000);

  it(`씨앗 임의 회의 ${RANDOM_MEETINGS}개 (씨앗 ${SEED}): 같은 속성`, async () => {
    const r = makeRng(SEED);
    const list = Array.from({ length: RANDOM_MEETINGS }, (_, i) => randomScript(r, base, i));
    const t = emptyTally();
    for (const s of list) {
      S0_ON();
      const run = await runScript(s, setup);
      tally(t, s.name, run.meeting);
    }
    report.random = t;
    report.seed = SEED;
    if (REPORT) fs.writeFileSync(REPORT, JSON.stringify(report, null, 2));
    expect(t.problems.slice(0, 20)).toEqual([]);
    expect(t.orphans).toBe(0);
    // 역할마다 후보가 하나라도 생겼는지 (안 생긴 역할은 이 속성으로 안 쟀다)
    const reached = SEVEN.filter((x) => t.roles[x].cands > 0);
    expect(reached).toEqual([...SEVEN]);
  }, 600_000);
});
