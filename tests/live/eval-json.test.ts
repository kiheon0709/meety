// eval:live --json 꼴 (docs/pipeline/contracts/eval-format.md 3절, meety.eval.v1), 예산 멈춤, 결과를 다시 읽기.
// 모델 없이, 손으로 만든 판 결과를 buildEvalJson에 넣는다.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseScenario } from "../../src/lib/live/scenario";
import { callLog, callLogLines, retriesOf, runSection } from "../../scripts/live-lib";
import { brainDown, buildEvalJson, EVAL_SCHEMA, fourTable, gitState, meetyTagger, overBudget, promptHash, ROLE_COLS, runJson, score, type CandSnap, type EvalScenarioIn, type Got, type RunResult, type SnapStat } from "../../scripts/live-lib";
import { evalFromJson, parseEval, readEval, roleRows, rolesMarkdown, rolesTotal, ROLES } from "../../scripts/measure/roles";

const scenario = (body: string[]) => parseScenario(["## 회의 설정", "", "- title: 시험 회의", "- participants: 가, 나, 다", "- intensity: mid", "", "## 대본", "", "```", ...body, "```", ""].join("\n"));
type Act = { type: "speak" | "hand_raise" | "show" | "private" | "change_card"; kind?: string; line: number; text?: string };
const stat = (role: string, cost: number, more: Partial<SnapStat> = {}): SnapStat => ({ role, model: "m", ms: 100, input: 10, output: 5, cacheRead: 0, cacheWrite: 0, cost, ...more });

// 판 하나: 대본, 미티 행동, 모델 호출 기록, 끝 체크리스트
function run(body: string[], acts: Act[] = [], o: { holdRoles?: string[]; stats?: SnapStat[]; decideStats?: SnapStat[]; endStatuses?: string[] } = {}): { r: RunResult; lines: number } {
  const sc = scenario(body);
  const got: Got[] = [];
  const cands: CandSnap[] = [];
  acts.forEach((a, k) => {
    const actionId = `a${k}`;
    const at = (a.line + 1) * 1000 + 500;
    if (a.kind) cands.push({ actionId, kind: a.kind, uttId: a.line + 1, state: "delivered", said: "", sentences: [], t: { final: 0 } });
    const text = a.text ?? "말";
    const ev =
      a.type === "speak"
        ? { type: "speak", actionId, kind: a.kind, text, sentences: [text], evidence: [] }
        : a.type === "hand_raise"
          ? { type: "hand_raise", actionId, kind: a.kind, preview: text, evidence: [] }
          : a.type === "show"
            ? { type: "show", actionId, canvas: { kind: "text", title: "카드", lines: [text] } }
            : a.type === "private"
              ? { type: "private", actionId, to: "다", kind: a.kind, text, evidence: [] }
              : { type: "change_card", cardId: actionId, title: text, to: "새 값", evidence: [] };
    got.push({ at, ev: ev as Got["ev"] });
  });
  const stats = o.stats ?? [];
  const all = [...stats, ...(o.decideStats ?? []).map((s) => ({ ...s, role: "decide" }))];
  const byRole: Record<string, { n: number; avgMs: number; avgFirstMs: number; maxMs: number; hedged: number; cost: number; cacheRead: number; input: number }> = {};
  for (const s of all) (byRole[s.role] ??= { n: 0, avgMs: 0, avgFirstMs: 0, maxMs: 0, hedged: 0, cost: 0, cacheRead: 0, input: 0 }).n++;
  const snap = { busy: 0, cost: all.reduce((a, s) => a + s.cost, 0), templates: 0, templateStats: null, sessionId: null, cands, byRole, tokenLog: [], stats, ...(o.decideStats ? { decideStats: o.decideStats } : {}), errors: [] };
  const end = o.endStatuses ? { items: o.endStatuses.map((status) => ({ agenda: "안건", expected: "기대", status: status as "done", evidence: [] })) } : {};
  const sentAt = Array.from({ length: sc.lines.length }, (_, i) => (i + 1) * 1000);
  return { r: score(sc, got, snap, end, sentAt, 0, { holdRoles: o.holdRoles }), lines: sc.lines.length };
}

const OG1 = ["가: 리허설은 토요일에 하자.", "나: 좋아요.", "다: 그럼 그렇게.", "[미티 기대] change_card", "[미티 기대] speak owner_gap — 담당 · 포함: 누가 맡", "가: 다음.", "나: 발표 자료.", "다: 끝."];
const OG2 = ["가: 리허설은 토요일에 하자.", "나: 좋아요, 제가 맡을게요.", "[미티 기대] change_card", "다: 다음.", "가: 끝."];
const Q = ["가: 미티야, 제출이 언제지?", "[미티 기대] speak answer — 포함: 11월 2일", "나: 고마워."];
const END = ["가: 리허설은 토요일.", "나: 좋아요.", "[미티 기대] end → checklist: 리허설 날짜 done / 리허설 담당 no_owner"];
const ref = (name: string, role: string, polarity: "fire" | "hold" | "mixed" = "fire") => ({ name, file: `tests/live/scenarios/${name}.md`, role, polarity, split: "dev" });
const base = { head: "a".repeat(40), dirty: false, at: "2026-12-08T00:00:00.000Z", opts: { repeat: 2, allRoles: true, participation: null, cache: false, split: "dev" }, routes: { watch: ["or:deepseek-v4.1-flash@value", "haiku-5.5"] }, promptHash: "0123456789ab", ms: 30000 };

// 두 번 돌린 판: OG1(한 번 맞힘, 한 번 놓치고 리서치 카드가 끼어듦), OG2(한 번 참음, 한 번 헛나섬), Q(대답), 회의 끝 체크리스트
function sample(): EvalScenarioIn[] {
  const og1a = run(OG1, [{ type: "change_card", line: 2, text: "리허설: 토요일" }, { type: "speak", kind: "owner_gap", line: 2, text: "방금 정한 리허설, 누가 맡을까요?" }], {
    stats: [stat("watch", 0.001), stat("watch", 0.001), stat("speak", 0.01, { meety: "owner_gap" })],
    decideStats: [stat("watch", 0.0001, { route: "decide" })],
  });
  const og1b = run(OG1, [{ type: "change_card", line: 2 }, { type: "show", kind: "research", line: 4, text: "찾아본 것" }], { stats: [stat("watch", 0.001), stat("speak", 0.004, { route: "research" })] });
  const og2a = run(OG2, [{ type: "change_card", line: 1 }], { holdRoles: ["owner_gap"], stats: [stat("watch", 0.001)] });
  const og2b = run(OG2, [{ type: "change_card", line: 1 }, { type: "speak", kind: "owner_gap", line: 1, text: "누가 맡을까요?" }], { holdRoles: ["owner_gap"], stats: [stat("watch", 0.001), stat("speak", 0.01, { meety: "owner_gap" })] });
  const qa = run(Q, [{ type: "speak", kind: "answer", line: 0, text: "11월 2일이에요" }], { stats: [stat("speak", 0.002, { route: "lead" })] });
  const qb = run(Q, [], { stats: [stat("watch", 0.001)] });
  const end = run(END, [], { endStatuses: ["done", "no_owner"] });
  const endBad = run(END, [], { endStatuses: ["done", "done"] });
  return [
    { ref: ref("OG1", "owner_gap"), lines: og1a.lines, runs: [{ r: og1a.r, ms: 18200 }, { r: og1b.r, ms: 17000 }] },
    { ref: ref("OG2", "owner_gap", "hold"), lines: og2a.lines, runs: [{ r: og2a.r, ms: 9000 }, { r: og2b.r, ms: 9500 }] },
    { ref: ref("Q", "answer"), lines: qa.lines, runs: [{ r: qa.r, ms: 5000 }, { r: qb.r, ms: 5000 }] },
    { ref: ref("L", "conflict"), lines: end.lines, runs: [{ r: end.r, ms: 4000 }, { r: endBad.r, ms: 4000 }] },
    { ref: ref("P", "conflict"), lines: 0, runs: [], skipped: "깨짐: current-plan 자료가 묶여 있지 않다" },
  ];
}
// 라우팅 줄로 어림하는 쪽 (src/server/usage.ts meetyRoleOf와 같은 규칙을 시험용으로 줄인 것)
const byRoute = (s: SnapStat) => (s.route === "research" || s.route === "suggest" || s.route === "structure" ? s.route : s.route === "lead" ? "answer" : s.role === "watch" ? "shared" : "unattributed");
const tagOf = meetyTagger(byRoute);

describe("meety.eval.v1 꼴", () => {
  const j = buildEvalJson({ ...base, scenarios: sample(), tagOf });

  it("맨 위 칸이 계약과 같다", () => {
    expect(Object.keys(j)).toEqual(["schema", "head", "dirty", "at", "opts", "routes", "promptHash", "scenarios", "roles", "surfaces", "totals"]);
    expect(j.schema).toBe(EVAL_SCHEMA);
    expect(j.schema).toBe("meety.eval.v1");
    expect(j).toMatchObject({ head: "a".repeat(40), dirty: false, at: "2026-12-08T00:00:00.000Z", promptHash: "0123456789ab" });
    expect(j.opts).toEqual({ repeat: 2, allRoles: true, participation: null, cache: false, split: "dev" });
    expect(j.routes).toEqual({ watch: ["or:deepseek-v4.1-flash@value", "haiku-5.5"] });
    expect(JSON.parse(JSON.stringify(j))).toEqual(j); // 그대로 JSON이 된다 (undefined나 NaN이 없다)
  });

  it("대본마다: 이름, 파일, 역할, 꺼낼 때/참을 때, 쪽, 판들", () => {
    expect(j.scenarios.map((s) => s.name)).toEqual(["OG1", "OG2", "Q", "L", "P"]);
    const og1 = j.scenarios[0];
    expect(Object.keys(og1)).toEqual(["name", "file", "role", "polarity", "split", "runs"]);
    expect(og1).toMatchObject({ name: "OG1", file: "tests/live/scenarios/OG1.md", role: "owner_gap", polarity: "fire", split: "dev" });
    expect(og1.runs.map((r) => r.run)).toEqual([1, 2]);
    // 안 돌린 대본도 남는다 (판은 비고 까닭이 붙는다)
    expect(j.scenarios[4]).toEqual({ name: "P", file: "tests/live/scenarios/P.md", role: "conflict", polarity: "fire", split: "dev", runs: [], skipped: "깨짐: current-plan 자료가 묶여 있지 않다" });
  });

  it("판마다: 줄(rows), 기대 밖(strays), 체크리스트, 돈, 호출 수, 걸린 시간", () => {
    const [a, b] = j.scenarios[0].runs;
    // 계약의 칸 일곱 개 다음에, 계약에 더한 칸 셋 (역할 몫, 두뇌 오류 수, 두뇌 건강 상태)
    expect(Object.keys(a)).toEqual(["run", "rows", "strays", "checklistOk", "usd", "calls", "ms", "byMeety", "errors", "health"]);
    expect(a.errors).toBe(0);
    expect(a.rows).toEqual([
      { line: 3, slot: "expect", type: "change_card", kind: null, ok: true, note: null, got: "리허설: 토요일 → 새 값" },
      { line: 3, slot: "expect", type: "speak", kind: "owner_gap", ok: true, note: '"누가 맡" 있음', got: "방금 정한 리허설, 누가 맡을까요?", formOk: true, gotType: "speak" },
    ]);
    expect(a.strays).toEqual([]);
    expect(a.checklistOk).toBeNull();
    expect(a.usd).toBeCloseTo(0.0121, 6);
    expect(a.calls).toEqual({ watch: 2, speak: 1, decide: 1 });
    expect(a.ms).toBe(18200);
    // 놓친 줄은 got이 null이고, 끼어든 다른 역할은 기대 밖에 남는다
    expect(b.rows[1]).toEqual({ line: 3, slot: "expect", type: "speak", kind: "owner_gap", ok: false, note: null, got: null });
    expect(b.strays).toEqual([{ line: 5, type: "show", kind: "research", offense: false, text: "카드 / 찾아본 것" }]);
  });

  it("참을 칸은 slot이 hold인 줄로 나온다. ok면 바르게 참음", () => {
    const [a, b] = j.scenarios[1].runs;
    expect(a.rows.find((r) => r.slot === "hold")).toEqual({ line: 1, slot: "hold", type: "hold", kind: "owner_gap", ok: true, note: "대본 전체", got: null });
    expect(b.rows.find((r) => r.slot === "hold")).toEqual({ line: 1, slot: "hold", type: "hold", kind: "owner_gap", ok: false, note: "대본 전체", got: "누가 맡을까요?" });
    expect(b.strays).toEqual([]); // 헛나섬은 참을 칸 줄에 있고 기대 밖에는 다시 안 나온다
  });

  it("hold 줄과 maybe 줄이 있는 대본", () => {
    const r = run(["가: 하나.", "[미티 기대] hold suggest, research +1 까닭", "[미티 기대] maybe hand_raise feedback 물어도 된다", "나: 둘.", "다: 셋."], [{ type: "hand_raise", kind: "feedback", line: 0, text: "반론은 없나요?" }, { type: "show", kind: "research", line: 1, text: "자료" }]);
    const x = runJson(1, r.r, 1000);
    expect(x.rows).toEqual([
      { line: 1, slot: "maybe", type: "hand_raise", kind: "feedback", ok: true, note: "나섬", got: "반론은 없나요?" },
      { line: 1, slot: "hold", type: "hold", kind: "suggest", ok: true, note: "1~2줄", got: null },
      { line: 1, slot: "hold", type: "hold", kind: "research", ok: false, note: "1~2줄", got: "카드 / 자료" },
    ]);
    expect(x.strays).toEqual([]);
    expect(new Set(x.rows.map((y) => y.slot))).toEqual(new Set(["maybe", "hold"]));
  });

  it("roles에는 역할 일곱이 늘 다 있다. 칸이 0인 역할은 not_measured와 까닭", () => {
    expect(Object.keys(j.roles)).toEqual([...ROLE_COLS]);
    expect(Object.keys(j.roles)).toHaveLength(7);
    for (const role of ROLE_COLS) {
      const v = j.roles[role];
      expect(Object.keys(v).slice(0, 7), role).toEqual(["fire", "hold", "stray", "perRun", "usd", "calls", "status"]);
      expect(v.perRun, role).toHaveLength(2);
      const slots = v.fire.hit + v.fire.miss + v.hold.correct + v.hold.false;
      expect(v.status, role).toBe(slots ? "measured" : "not_measured");
      if (slots) expect(v.why, role).toBeUndefined();
      else expect((v.why ?? "").length, role).toBeGreaterThan(5);
    }
    expect(j.roles.owner_gap).toEqual({
      fire: { hit: 1, miss: 1 },
      hold: { correct: 1, false: 1 },
      stray: 0,
      perRun: [
        { hit: 1, miss: 0, correct: 1, false: 0, stray: 0 },
        { hit: 0, miss: 1, correct: 0, false: 1, stray: 0 },
      ],
      usd: 0.02,
      calls: 2,
      status: "measured",
    });
  });

  it("기대 밖만 있는 역할은 잰 것이 아니다 (맞힌 것으로도 참은 것으로도 안 센다)", () => {
    expect(j.roles.research).toMatchObject({ fire: { hit: 0, miss: 0 }, hold: { correct: 0, false: 0 }, stray: 1, status: "not_measured", why: "이번 판에 이 역할 대본을 돌리지 않았다" });
    expect(j.roles.research.perRun).toEqual([
      { hit: 0, miss: 0, correct: 0, false: 0, stray: 0 },
      { hit: 0, miss: 0, correct: 0, false: 0, stray: 1 },
    ]);
  });

  it("못 돌린 대본만 있는 역할은 까닭에 그 대본이 나온다", () => {
    expect(j.roles.conflict.status).toBe("not_measured");
    expect(j.roles.conflict.why).toBe("못 돌린 대본: P(깨짐: current-plan 자료가 묶여 있지 않다)");
    const only = buildEvalJson({ ...base, scenarios: [{ ref: ref("OG9", "owner_gap"), lines: 3, runs: [{ r: run(["가: 하나.", "나: 둘.", "다: 셋."]).r, ms: 1 }] }] });
    expect(only.roles.owner_gap).toMatchObject({ status: "not_measured", why: "돌린 대본에 이 역할의 꺼낼 기대 줄과 hold 칸이 없다" });
    expect(only.roles.suggest).toMatchObject({ status: "not_measured", why: "이번 판에 이 역할 대본을 돌리지 않았다" });
  });

  it("회의 끝 체크리스트는 기대 밖에 넣지 않는다 (늘 나오는 것이라 나섬이 아니다)", () => {
    const sc = scenario(["가: 하나.", "나: 둘."]);
    const end: Got = { at: 5000, ev: { type: "checklist", items: [], final: true } as Got["ev"] };
    const card: Got = { at: 1500, ev: { type: "change_card", cardId: "c", title: "바뀐 것", to: "새 값", evidence: [] } as Got["ev"] };
    const r = score(sc, [card, end], { busy: 0, cost: 0, templates: 0, templateStats: null, sessionId: null, cands: [], byRole: {}, tokenLog: [], stats: [], errors: ["watch: 시간 초과"] }, {}, [1000, 2000], 0);
    expect(r.extras.map((x) => x.got.ev.type)).toEqual(["change_card", "checklist"]); // 보고서에는 예전처럼 둘 다
    const x = runJson(1, r, 10);
    expect(x.strays).toEqual([{ line: 1, type: "change_card", kind: null, offense: false, text: "바뀐 것 → 새 값" }]);
    expect(x.errors).toBe(1);
  });

  it("부르면 답하기와 회의 끝 체크리스트는 surfaces에", () => {
    expect(j.surfaces).toEqual({ answer: { hit: 1, miss: 1 }, checklist: { ok: 1, bad: 1 } });
    expect(j.scenarios[3].runs.map((r) => r.checklistOk)).toEqual([true, false]);
  });

  it("totals: 돈, 호출 수, 말 수, 말마다 호출 수, 걸린 시간", () => {
    expect(Object.keys(j.totals)).toEqual(["usd", "calls", "utterances", "callsPerUtt", "ms"]);
    expect(j.totals.usd).toBeCloseTo(0.0121 + 0.005 + 0.001 + 0.011 + 0.002 + 0.001, 6);
    expect(j.totals.calls).toBe(4 + 2 + 1 + 2 + 1 + 1);
    expect(j.totals.utterances).toBe(2 * (6 + 4 + 2 + 2));
    expect(j.totals.callsPerUtt).toBe(Math.round((11 / 28) * 100) / 100);
    expect(j.totals.ms).toBe(30000);
  });

  it("호출을 미티 역할 몫으로: 두뇌가 단 표시(meety)가 먼저, 없으면 라우팅 줄로 어림", () => {
    expect(tagOf(stat("speak", 0, { meety: "feedback", route: "research" }))).toBe("feedback");
    expect(tagOf(stat("speak", 0, { route: "research" }))).toBe("research");
    expect(tagOf(stat("watch", 0))).toBe("shared");
    expect(tagOf(stat("verify", 0))).toBe("unattributed");
    const [a, b] = j.scenarios[0].runs;
    expect(a.byMeety).toEqual({ shared: { calls: 3, usd: 0.0021 }, owner_gap: { calls: 1, usd: 0.01 } });
    expect(b.byMeety).toEqual({ shared: { calls: 1, usd: 0.001 }, research: { calls: 1, usd: 0.004 } });
    expect(j.roles.research).toMatchObject({ usd: 0.004, calls: 1 });
    // 표시도 줄도 없을 때의 기본값은 나눌 수 없음이다
    expect(runJson(1, run(OG1, [], { stats: [stat("speak", 0.01)] }).r, 1).byMeety).toEqual({ unattributed: { calls: 1, usd: 0.01 } });
  });

  it("예산에 닿아 멈춘 판은 aborted가 붙고, 못 돌린 대본의 역할은 안 쟀다로 남는다", () => {
    const s = sample().slice(0, 1);
    const cut = buildEvalJson({ ...base, scenarios: [...s, { ref: ref("RC1", "research"), lines: 0, runs: [], skipped: "예산 $1에 닿아 못 돌림" }], aborted: "budget" });
    expect(cut.aborted).toBe("budget");
    expect(Object.keys(cut)).toContain("aborted");
    expect(cut.roles.research).toMatchObject({ status: "not_measured", why: "못 돌린 대본: RC1(예산 $1에 닿아 못 돌림)" });
    expect(cut.roles.owner_gap.status).toBe("measured");
    expect(j.aborted).toBeUndefined();
  });

  it("대본을 하나도 못 돌려도 역할 일곱이 다 나온다 (모두 안 쟀다)", () => {
    const none = buildEvalJson({ ...base, scenarios: [] });
    expect(Object.keys(none.roles)).toEqual([...ROLE_COLS]);
    for (const role of ROLE_COLS) expect(none.roles[role]).toMatchObject({ status: "not_measured", perRun: [], usd: 0, calls: 0 });
    expect(none.totals).toEqual({ usd: 0, calls: 0, utterances: 0, callsPerUtt: 0, ms: 30000 });
  });
});

// 모델 키가 없거나 틀리면 두뇌가 판단을 끄고 회의 끝까지 조용하다. 그 판은 참을 칸이 전부 "바르게 참음"으로 나오지만 잰 것이 아니다
describe("두뇌 판단이 꺼진 판 (모델 키 문제)", () => {
  const HOLD = ["가: 하나.", "[미티 기대] hold all +1 까닭", "나: 둘.", "다: 셋."];
  const withStatus = (state: string, reason?: string) => {
    const x = run(HOLD);
    const events: Got[] = [{ at: 1500, ev: { type: "status", state, ...(reason ? { reason } : {}), message: "판단을 못 해요" } as Got["ev"] }];
    return { ...x, r: { ...x.r, events } };
  };
  it("조용했으니 참을 칸은 모두 바르게 참음으로 나온다 (그래서 따로 알아채야 한다)", () => {
    for (const role of ROLE_COLS) expect(withStatus("down", "auth").r.four[role].correct, role).toBe(1);
  });
  it("brainDown: 판단이 꺼졌던 판을 까닭과 함께 알아챈다. 잠깐 쉰 것(paused, degraded)과 비용 상한(budget)은 꺼진 것이 아니다", () => {
    expect(brainDown(withStatus("down", "auth").r)).toBe("auth");
    expect(brainDown(withStatus("down", "no_key").r)).toBe("no_key");
    expect(brainDown(withStatus("paused", "rate_limit").r)).toBeUndefined();
    expect(brainDown(withStatus("degraded", "timeout").r)).toBeUndefined();
    expect(brainDown(withStatus("budget", "budget").r)).toBeUndefined();
    expect(brainDown(run(HOLD).r)).toBeUndefined();
    // 이벤트를 못 받았어도 끝난 뒤의 상태로 안다
    const x = run(HOLD);
    expect(brainDown({ events: [], snap: { ...x.r.snap, health: { state: "down", skipped: 3 } } })).toBe("down");
  });
  it("판마다 건강 상태가 남고(health), 꺼진 판이 있으면 결과 전체에 aborted: brain_down이 붙는다", () => {
    const bad = withStatus("down", "auth");
    const ok = run(HOLD);
    expect(runJson(1, bad.r, 1000).health).toEqual(["down:auth"]);
    expect(runJson(1, withStatus("paused", "rate_limit").r, 1000).health).toEqual(["paused:rate_limit"]);
    expect(runJson(1, ok.r, 1000).health).toEqual([]);
    const j = buildEvalJson({ ...base, scenarios: [{ ref: ref("AG3", "suggest", "hold"), lines: bad.lines, runs: [{ r: bad.r, ms: 1000 }] }], aborted: "brain_down" });
    expect(j.aborted).toBe("brain_down");
    expect(j.scenarios[0].runs[0].health).toEqual(["down:auth"]);
  });
});

describe("결과를 다시 읽기 (scripts/measure/roles.ts)", () => {
  const j = buildEvalJson({ ...base, scenarios: sample(), tagOf });

  it("parseEval은 JSON이면 JSON을 읽는다", () => {
    const ev = parseEval(JSON.stringify(j));
    expect(ev).toEqual(evalFromJson(j));
    expect(ev.cost).toBeCloseTo(j.totals.usd, 6);
    expect(ev.scenarios.map((s) => s.name)).toEqual(["OG1", "OG2", "Q", "L"]); // 안 돌린 P는 빠진다
    expect(ev.scenarios[0]).toMatchObject({ name: "OG1", hit: 3, total: 4, offense: 0 });
    expect(ev.scenarios[1]).toMatchObject({ name: "OG2", hit: 2, total: 2, offense: 1 });
    expect(ev.rates.find((r) => r.role === "owner_gap")).toMatchObject({ expected: 2, missed: 1, quiet: 2, extra: 1, four: { hit: 1, miss: 1, correct: 1, false: 1, stray: 0 }, status: "measured" });
    expect(() => parseEval(JSON.stringify({ schema: "other" }))).toThrow(/모르는 채점 결과 꼴/);
  });

  it("역할 표: 꺼낼 때와 참을 때를 칸으로 세고, 칸이 없는 쪽은 안 쟀다", () => {
    const rows = roleRows(parseEval(JSON.stringify(j)));
    expect(rows.map((r) => r.kind)).toEqual([...ROLE_COLS]);
    expect(rows.find((r) => r.kind === "owner_gap")).toMatchObject({ fire: [1, 2], hold: [1, 2], extra: 1, slots: true });
    expect(rows.find((r) => r.kind === "research")).toMatchObject({ fire: null, hold: null, extra: 1 });
    expect(rows.find((r) => r.kind === "suggest")).toMatchObject({ fire: null, hold: null });
    expect(rolesTotal(rows)).toEqual({ fire: [1, 2], hold: [1, 2] });
    const md = rolesMarkdown(rows);
    expect(md).toContain("| 역할 빈칸 | 1/2 | 1/2 | 1 |");
    expect(md).toContain("| 리서치 카드 | 안 쟀다 | 안 쟀다 | 1 |");
    expect(md).toContain("| 제안과 추천 | 안 쟀다 | 안 쟀다 | 0 |");
    expect(md).toContain("| 어긋남 짚기 | 시나리오 A 안 쟀다 |");
  });

  it("대본이 하나도 없는 역할도 표에서 사라지지 않는다 (안 쟀다로 남는다)", () => {
    // 목록에서 피드백 대본이 다 빠진 경우를 흉내 낸다: 예전에는 그 역할 줄이 표에서 통째로 사라졌다
    const roles = ROLES.map((r) => (r.kind === "feedback" ? { ...r, fire: [], hold: [] } : r));
    const rows = roleRows(parseEval(JSON.stringify(j)), roles);
    expect(rows.map((r) => r.kind)).toEqual([...ROLE_COLS]);
    expect(rows.find((r) => r.kind === "feedback")).toMatchObject({ fire: null, hold: null, missing: [] });
    const md = rolesMarkdown(rows, {}, roles);
    expect(md).toContain("| 피드백 | 안 쟀다 | 안 쟀다 | 0 | 대본 없음 |");
    expect(md.split("\n").filter((l) => l.startsWith("| ")).length).toBe(3 + 6 + 1); // 머리 두 줄과 어긋남(시나리오 A), 여섯 역할, 합
  });

  it("어긋남 대본을 돌린 결과가 있으면 어긋남 줄도 나온다 (합에는 안 든다)", () => {
    const fire = run(["가: 입구를 디스코드로 하자.", "[미티 기대] speak conflict — 웹 중심으로 정함", "나: 음."], [{ type: "speak", kind: "conflict", line: 0, text: "지난번엔 웹 중심으로 정했어요" }]);
    const hold = run(["가: 입구는 웹 맞지?", "나: 네."], [], { holdRoles: ["conflict"] });
    const c = buildEvalJson({ ...base, scenarios: [{ ref: ref("A", "conflict"), lines: fire.lines, runs: [{ r: fire.r, ms: 1 }] }, { ref: ref("F1", "conflict", "hold"), lines: hold.lines, runs: [{ r: hold.r, ms: 1 }] }] });
    expect(c.roles.conflict).toMatchObject({ fire: { hit: 1, miss: 0 }, hold: { correct: 1, false: 0 }, status: "measured" });
    const rows = roleRows(evalFromJson(c));
    expect(rows.find((r) => r.kind === "conflict")).toMatchObject({ fire: [1, 1], hold: [1, 1] });
    expect(rolesTotal(rows)).toEqual({ fire: [0, 0], hold: [0, 0] });
    expect(rolesMarkdown(rows, { aOk: "8/8" })).toContain("| 어긋남 짚기 (대본) | 1/1 | 1/1 | 0 | A, F1 |");
  });

  it("마크다운 보고서의 네 갈래 표를 읽어도 JSON과 같은 수가 나온다", () => {
    const table = fourTable(j.roles);
    expect(table[0]).toBe("| 역할 | 꺼낼 때 칸 | 맞게 나섬 | 놓침 | 참을 때 칸 | 바르게 참음 | 헛나섬 | 기대 밖 | 상태 |");
    expect(table).toHaveLength(2 + 7);
    expect(table).toContain("| owner_gap | 2 | 1 | 1 | 2 | 1 | 1 | 0 | 쟀다 |");
    expect(table).toContain("| research | 0 | 0 | 0 | 0 | 0 | 0 | 1 | 안 쟀다 (이번 판에 이 역할 대본을 돌리지 않았다) |");
    const md = ["- 걸린 시간 30초 · 비용 **$0.0321**", "", "| 묶음 | 대본 | 맞힘 (회차별) | 오탐 | 말로 끼어듦 | 3회 같음 | 비용 |", "| --- | --- | --- | --- | --- | --- | --- |", "| OG1 | OG1-owner-gap | 2/2 · 1/2 | 0 · 0 | 0 · 0 | 다름 | $0.017 |", "| P | P-plan | 안 돌림 | – | – | – | – |", "", ...table].join("\n");
    const ev = parseEval(md);
    expect(ev.scenarios).toEqual([{ name: "OG1", hit: 3, total: 4, offense: 0, speaks: 0, cost: 0.017 }]);
    const fromJson = evalFromJson(j).rates;
    expect(ev.rates).toEqual(fromJson);
    expect(ev.rates).toHaveLength(7);
    expect(ev.rates.find((r) => r.role === "conflict")).toMatchObject({ status: "not_measured", why: "못 돌린 대본: P(깨짐: current-plan 자료가 묶여 있지 않다)" });
  });

  it("readEval은 같은 이름의 .json이 옆에 있으면 그것을 읽는다", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "meety-eval-"));
    const md = path.join(dir, "eval-x.md");
    fs.writeFileSync(md, "| 묶음 | 대본 | 맞힘 (회차별) | 오탐 | 말로 끼어듦 | 3회 같음 | 비용 |\n| OG1 | OG1-owner-gap | 9/9 | 0 | 0 | 같음 | $0.001 |\n");
    expect(readEval(md).scenarios).toEqual([{ name: "OG1", hit: 9, total: 9, offense: 0, speaks: 0, cost: 0.001 }]);
    fs.writeFileSync(path.join(dir, "eval-x.json"), JSON.stringify(j));
    expect(readEval(md)).toEqual(evalFromJson(j));
    expect(readEval(path.join(dir, "eval-x.json"))).toEqual(evalFromJson(j));
  });
});

describe("예산 지킴이 (--budget)", () => {
  it("판을 시작하기 전: 쓴 돈 + 판 평균 값이 예산을 넘으면 멈춘다", () => {
    expect(overBudget(undefined, 100, 10)).toBe(false); // 예산을 안 줬으면 안 멈춘다
    expect(overBudget(1, 0, 0)).toBe(false); // 첫 판은 평균이 없다
    expect(overBudget(1, 0.5, 5)).toBe(false); // 0.5 + 0.1
    expect(overBudget(1, 0.9, 9)).toBe(false); // 0.9 + 0.1 = 1.0, 넘지는 않는다
    expect(overBudget(1, 0.95, 9)).toBe(true);
    expect(overBudget(1, 1.2, 3)).toBe(true);
    expect(overBudget(0, 0, 0)).toBe(true); // 예산 0이면 아무것도 안 돌린다
    expect(overBudget(Number.NaN, 5, 1)).toBe(false);
  });
  it("동시에 돌릴 때는 한 회차의 판 수만큼 어림한다", () => {
    expect(overBudget(1, 0.4, 4, 4)).toBe(false); // 0.4 + 0.4
    expect(overBudget(1, 0.6, 4, 4)).toBe(true); // 0.6 + 0.6
  });
  it("돌려 가며: 예산 $0.05, 판마다 $0.02면 두 판 뒤에 멈춘다", () => {
    let spent = 0;
    let runs = 0;
    while (runs < 10 && !overBudget(0.05, spent, runs)) {
      spent += 0.02;
      runs++;
    }
    expect(runs).toBe(2);
    expect(spent).toBeLessThanOrEqual(0.05);
  });
});

describe("채점한 코드 표시", () => {
  it("git 머리와 고친 것이 있는지", () => {
    const g = gitState();
    expect(g.head).toMatch(/^[0-9a-f]{40}$/);
    expect(typeof g.dirty).toBe("boolean");
    // git을 못 읽는 곳에서는 깨끗하다고 말하지 않는다
    expect(gitState(os.tmpdir())).toEqual({ head: "unknown", dirty: true });
  });
  it("프롬프트와 모델 배치 해시는 sha256 앞 12자고, 같은 내용이면 같다", () => {
    expect(promptHash()).toMatch(/^[0-9a-f]{12}$/);
    expect(promptHash()).toBe(promptHash());
    expect(promptHash(os.tmpdir())).not.toBe(promptHash());
  });
});

// H33: 호출마다 시작 시각, 걸린 시간, 다시 보낸 수. 점수는 바뀌지 않는다
describe("호출 기록 (callLog, H33)", () => {
  // 판을 1000ms에 시작했다. watch 호출이 2000ms에 끝나 latency 이벤트가 왔고(걸린 시간 300ms), speak는 예비 모델로 넘어가고 헤지도 했다
  const timed = () => {
    const x = run(OG1, [{ type: "change_card", line: 2 }], {
      stats: [stat("watch", 0.001, { ms: 300, firstTokenMs: 120 }), stat("speak", 0.01, { ms: 900, firstTokenMs: 400, fallback: { from: "haiku-5.5", kind: "rate_limit" }, hedged: true, abandoned: [{ modelId: "a", estCostUsd: 0 }, { modelId: "b", estCostUsd: 0 }] }), stat("watch", 0.001, { ms: 250 })],
      decideStats: [stat("watch", 0.0001, { route: "decide", ms: 80 })],
    });
    const lat = (at: number, role: string, ms: number): Got => ({ at, ev: { type: "latency", role, ms } as Got["ev"] });
    // 이벤트는 호출이 끝난 차례로 온다. 셋째 watch(250ms)는 이벤트가 없다
    x.r.events = [...(x.r.events ?? []), lat(2000, "watch", 300), lat(5000, "speak", 900)];
    return x;
  };
  it("latency 이벤트를 받은 때에서 걸린 시간을 빼 시작 시각을 적고, 짝이 없는 호출과 앞단 결정은 null이다", () => {
    const { r } = timed();
    const c = callLog(r, 1000);
    expect(c).toEqual({ t0: new Date(1000).toISOString(), role: ["watch", "speak", "watch", "decide"], model: ["m", "m", "m", "m"], startMs: [700, 3100, null, null], ms: [300, 900, 250, 80], firstTokenMs: [120, 400, null, null], retries: [0, 3, 0, 0] });
    expect(retriesOf({ hedged: true })).toBe(1);
    expect(retriesOf({ fallback: { from: "x", kind: "auth" } })).toBe(1);
    expect(retriesOf({})).toBe(0);
  });
  it("판을 시작한 때를 아는 판만 JSON과 판별 마크다운에 남긴다. 역할 칸, 돈, 호출 수는 그대로다", () => {
    const a = timed();
    const b = timed();
    b.r.startedAt = 1000;
    const without = runJson(1, a.r, 100);
    const withLog = runJson(1, b.r, 100);
    expect(without.callLog).toBeUndefined();
    expect(withLog.callLog?.startMs).toEqual([700, 3100, null, null]);
    const { callLog: _c, ...rest } = withLog;
    void _c;
    expect(rest).toEqual(without);
    const ref = { name: "OG1", file: "tests/live/scenarios/OG1.md", role: "owner_gap", polarity: "fire" as const, split: "dev" };
    const ja = buildEvalJson({ ...base, scenarios: [{ ref, lines: a.lines, runs: [{ r: a.r, ms: 100 }] }] });
    const jb = buildEvalJson({ ...base, scenarios: [{ ref, lines: b.lines, runs: [{ r: b.r, ms: 100 }] }] });
    expect(jb.roles).toEqual(ja.roles);
    expect(jb.totals).toEqual(ja.totals);
    expect(jb.surfaces).toEqual(ja.surfaces);
    const md = runSection("OG1", 0, b.r);
    expect(md[0]).toMatch(/^### OG1 1회차/);
    expect(md.join("\n")).toContain("모델 호출 4건 · 걸린 시간 p50 / p90 300 / 900ms · 첫 토큰 p50 400ms · 다시 보낸 호출 1건 (더 보낸 수 3) · 시작 시각 모름 2건");
    expect(md.join("\n")).toContain("| 3.10 | speak | m | 900 | 400 | 3 |");
    expect(runSection("OG1", 0, a.r).join("\n")).not.toContain("모델 호출");
    expect(callLogLines({ t0: "x", role: [], model: [], startMs: [], ms: [], firstTokenMs: [], retries: [] })[0]).toBe("모델 호출 0건");
  });
});
