// 여는 말 규칙 (MEETY_OPENING=rule|rule_voice)의 결과가 모델 응답 속도와 상관없이 같은지 본다.
// 합치기 문이 쓰는 정해진 빠르기 대본 재생(scripts/live-lib.ts runScenario, 사람 말 2배, 기본 침묵 1.2초, 기다려 줌 4초)을
// 진짜 두뇌와 가짜 모델로 가짜 시계 위에서 돌리고, 가짜 모델이 답하는 시간을 바꿔 넣는다.
// 대본은 첫 줄에 기대나 참을 칸이 걸린 고칠 쪽 대본과, 첫 말 전에 침묵이 있는 대본이다. 여는 말은 첫 말 무렵에 정해지므로 앞 세 줄만 돌린다.
// race(지금 길)는 같은 대본에서 응답 속도에 따라 결과가 갈리는 것을 같이 보여 준다 (T1-opening-race의 까닭).
import path from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { loadDev, type DevScenario } from "../triggers/collect";
import { setupTeam, type Setup } from "../same-output/harness";
import { runOpening, type Latency, type OpeningRun } from "./drive";
import { OPENING_RULE } from "../../../src/lib/live/opening";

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

const ROOT = path.join(__dirname, "../../..");
// 미리 만든 말 준비(templates)가 빠른 판과 느린 판, 상태 메모와 판단이 아주 빠른 판부터 느린 판까지
const LATENCIES: Latency[] = [
  { templates: 0, state: 50, plan: 50, other: 20 },
  { templates: 0, state: 400, plan: 600, other: 200 },
  { templates: 0, state: 1200, plan: 1800, other: 300 },
  { templates: 0, state: 2500, plan: 3500, other: 300 },
  { templates: 2500, state: 50, plan: 50, other: 20 },
  { templates: 2500, state: 1200, plan: 1800, other: 300 },
  { templates: 2500, state: 2500, plan: 3500, other: 300 },
];
// 첫 줄에 제안·추천 기대나 참을 칸이 걸렸거나(SG3, SG4), 대본 전체가 제안·추천 참을 칸(SG2, SG5, SG6),
// 첫 말 전 침묵 5초(AG1, AG2), c02 판에서 race 여는 말이 자주 나간 대본(QM6, OG4, CF2), 첫 줄에 리서치 참을 칸(RC5)
const NAMES = ["SG2", "SG3", "SG4", "SG5", "SG6", "AG1", "AG2", "QM6", "OG4", "CF2", "RC5"];
const key = (r: OpeningRun) => JSON.stringify({ opened: r.opened, form: r.form, line: r.line, firstHoldOk: r.firstHoldOk, stray: r.stray, code: r.code });

let setup: Setup;
let dev: Map<string, DevScenario>;
beforeAll(async () => {
  setup = await setupTeam();
  dev = new Map(loadDev(ROOT).map((d) => [d.info.name, d]));
});
const head = (d: DevScenario) => ({ ...d.sc, lines: d.sc.lines.slice(0, 3) });
const run = (name: string, mode: "race" | "shadow" | "rule" | "rule_voice", lat: Latency) => {
  const d = dev.get(name)!;
  return runOpening(head(d), { mode, lat, spaceId: setup.spaceId, docIds: [setup.docId], holdRoles: d.holdRoles });
};

describe("규칙 길은 응답 속도와 상관없이 대본마다 같은 결과", () => {
  for (const mode of ["rule", "rule_voice"] as const)
    for (const name of NAMES)
      it(`${mode} ${name}`, async () => {
        const seen = new Set<string>();
        const runs: OpeningRun[] = [];
        for (const lat of LATENCIES) {
          const r = await run(name, mode, lat);
          runs.push(r);
          seen.add(key(r));
        }
        expect([...seen], `${name}: ${[...seen].join(" | ")}`).toHaveLength(1);
        const r = runs[0];
        // 첫 말 전에 침묵이 있는 대본만 연다. 나머지는 사람이 먼저 말해서 판단 모델도 안 부르고 접는다
        const lead = dev.get(name)!.sc.leadPauseMs ?? 0;
        if (lead >= OPENING_RULE.quietMs) {
          expect(r.opened).toBe(true);
          expect(r.code).toBe("opened");
          expect(r.form).toBe(mode === "rule" ? "show" : "speak");
        } else {
          expect(r.opened).toBe(false);
          expect(r.code).toBe("human_first");
          if (r.firstHoldOk !== null) expect(r.firstHoldOk).toBe(true);
        }
      }, 120_000);
});

// 그림자(shadow)가 적는 "규칙이라면"이 rule이 실제로 한 것과 같은지. 그림자는 race 길 위에서 돌고(race 여는 말이 나가고 재생이 그만큼 기다림),
// 줄이 제때 왔다고 치며 발언권 문을 안 본다. 그래도 이 대본들에서는 일곱 벌 모두 같아야 한다 (다르면 그림자 수를 규칙의 예측으로 못 읽는다)
describe("그림자가 적는 것은 rule이 실제로 한 것과 같다", () => {
  for (const name of NAMES)
    it(name, async () => {
      const rule = await run(name, "rule", LATENCIES[1]);
      for (const lat of LATENCIES) {
        const sh = await run(name, "shadow", lat);
        expect(sh.would, `${name} ${JSON.stringify(lat)}`).toEqual({ go: rule.opened, code: rule.code });
        expect(sh.code).toBeNull(); // 그림자는 실제로 정하지 않는다
      }
    }, 120_000);
});

describe("race(지금 길)는 같은 대본에서도 응답 속도로 갈린다", () => {
  it("SG3: 빠르면 첫 줄 참을 칸 안에서 소리로 열고(헛나섬), 느리면 접는다", async () => {
    const fast = await run("SG3", "race", LATENCIES[0]);
    const slow = await run("SG3", "race", LATENCIES[3]);
    expect(fast.opened).toBe(true);
    expect(fast.form).toBe("speak");
    expect(fast.firstHoldOk).toBe(false);
    expect(slow.opened).toBe(false);
    expect(slow.firstHoldOk).toBe(true);
  }, 60_000);
});

describe("한계: 줄이 사람보다 늦으면 사람을 덮지 않고 버린다", () => {
  it("AG1에서 판단이 아주 늦으면(사람이 침묵 5초와 기다려 줌 5초를 다 쓴 뒤) 사람이 먼저 말해 안 연다", async () => {
    const r = await run("AG1", "rule_voice", { templates: 0, state: 4000, plan: 9000, other: 20 });
    expect(r.opened).toBe(false);
    expect(r.code).toBe("human_first");
  }, 60_000);
});

// 표 보기: OPENING_REPORT=1 npx vitest run tests/live/opening/opening-latency.test.ts
// 보고용 표는 이름을 줄 때만 시험으로 단다 (안 주면 건너뜀으로도 안 세진다. 문은 건너뜀 수가 늘면 실패로 본다)
if (process.env.OPENING_REPORT === "1") describe("표 (보고용)", () => {
  it("대본 x 길 x 응답 속도", async () => {
    const rows: string[] = [];
    for (const name of NAMES)
      for (const mode of ["race", "rule", "rule_voice"] as const) {
        const cells: string[] = [];
        for (const lat of LATENCIES) {
          const r = await run(name, mode, lat);
          cells.push(r.opened ? `${r.form}@${r.line}${r.firstHoldOk === false ? "!" : ""}` : `-${r.code ? `(${r.code})` : ""}`);
        }
        rows.push(`${name.padEnd(4)} ${mode.padEnd(10)} ${cells.join("  ")}`);
      }
    console.log(rows.join("\n"));
  }, 600_000);
});

// 고칠 쪽 대본 전부 (c02 판의 66개 + 그 뒤 더한 것): OPENING_REPORT=all. 대본을 끝까지 돌리고 제안·추천 칸만 센다 (가짜 모델은 다른 역할을 안 낸다)
if (process.env.OPENING_REPORT === "all") describe("표: 고칠 쪽 대본 전부 (보고용)", () => {
  it("race 빠름, race 느림, rule, rule_voice", async () => {
    const rows: string[] = [];
    const cell = (r: OpeningRun) => {
      const s = r.result.four.suggest;
      return `${r.opened ? `${r.form}@${r.line}` : "-"}${r.code && !r.opened ? `(${r.code})` : ""} sg[h${s.hit} m${s.miss} c${s.correct} f${s.false} s${s.stray}]`;
    };
    for (const d of [...dev.values()].sort((a, b) => a.info.name.localeCompare(b.info.name))) {
      if (d.info.status !== "ok") continue;
      const go = (mode: "race" | "rule" | "rule_voice", lat: Latency) => runOpening(d.sc, { mode, lat, spaceId: setup.spaceId, docIds: [setup.docId], holdRoles: d.holdRoles });
      const out = [await go("race", LATENCIES[0]), await go("race", LATENCIES[3]), await go("rule", LATENCIES[1]), await go("rule_voice", LATENCIES[1])];
      rows.push(`${d.info.name.padEnd(5)} ${out.map(cell).join(" | ")}`);
    }
    console.log(rows.join("\n"));
  }, 1_800_000);
});
