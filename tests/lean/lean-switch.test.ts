// 싼 모델 하네스 스위치 (MEETY_LEAN, docs/pipeline/design/lean-models.md 단계 0).
// 꺼져 있으면 라우팅 표와 두뇌의 모델 입력이 바꾸기 전과 글자 그대로 같고, 켜면 켠 자리의 route 칸만 달라지는지 본다.
// 출력 같음 시험(tests/live/same-output)의 대본 여섯과 골든을 그대로 쓴다. 골든은 고치지 않는다.
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { TRAIL } from "../../src/lib/live/trail";
import { goldenPath, runScript, serialize, setupTeam, type Setup } from "../live/same-output/harness";
import { scripts } from "../live/same-output/scripts";
import { LEAN_SITES, leanOn, leanRoute, leanSites, leanUnknown } from "../../src/lib/ai/lean";
import { LEAN_ROUTES, PROFILES, ROUTES, routeOf } from "../../src/lib/ai/routes";
import { MODELS } from "../../src/lib/ai/catalog";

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
const leanWas = process.env.MEETY_LEAN;
const trailWas = TRAIL.on;
afterEach(() => {
  if (leanWas === undefined) delete process.env.MEETY_LEAN;
  else process.env.MEETY_LEAN = leanWas;
  TRAIL.on = trailWas;
});

describe("스위치 읽기", () => {
  it("비면 아무 자리도 안 켜고, 모르는 이름은 무시한다", () => {
    expect([...leanSites("")]).toEqual([]);
    expect([...leanSites(undefined)]).toEqual([]);
    expect([...leanSites(" plan , answer_rest,conflict_verify,뭐")].sort()).toEqual(["answer_rest", "plan"]);
    expect(leanUnknown("plan,conflict_verify,뭐")).toEqual(["conflict_verify", "뭐"]);
    expect(leanOn("plan", "answer_rest")).toBe(false);
  });

  it("꺼져 있으면 두뇌가 펼쳐 넣는 칸이 비어 입력 객체가 그대로다", () => {
    delete process.env.MEETY_LEAN;
    for (const s of LEAN_SITES) expect(leanRoute(s)).toEqual({});
    const input = { system: ["a"], user: "b", maxTokens: 350, ...leanRoute("plan"), meety: "suggest" };
    expect(JSON.stringify(input)).toBe(JSON.stringify({ system: ["a"], user: "b", maxTokens: 350, meety: "suggest" }));
    process.env.MEETY_LEAN = "plan";
    expect(leanRoute("plan")).toEqual({ route: "plan" });
    expect(leanRoute("answer_rest")).toEqual({});
  });
});

describe("라우팅 표", () => {
  it("스위치가 꺼진 채 읽은 표는 바꾸기 전(loop/integration 1c8402d3)과 글자 그대로 같다", () => {
    const before = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "routes-before.json"), "utf8"));
    expect(JSON.stringify(ROUTES)).toBe(JSON.stringify(before.ROUTES));
    expect(JSON.stringify(PROFILES)).toBe(JSON.stringify(before.PROFILES));
    for (const s of LEAN_SITES) expect(s in ROUTES).toBe(false);
  });

  it("하네스 줄은 카탈로그에 있는 모델만 쓰고, 헤지는 같은 모델 다른 회사로 간다 (Haiku나 Sonnet으로 헤지하지 않는다)", () => {
    for (const [name, r] of Object.entries(LEAN_ROUTES)) {
      for (const id of r.chain) expect(MODELS[id], `${name}: ${id}`).toBeDefined();
      expect(r.hedge).toBe("next");
      expect(MODELS[r.chain[0]].model).toBe(MODELS[r.chain[1]].model); // 헤지로 띄우는 둘째가 첫째와 같은 모델
      expect(r.chain.some((id) => MODELS[id].provider === "opengateway")).toBe(false); // 회의 글을 og로 보내지 않는다 (D30)
      expect(routeOf(name as keyof typeof LEAN_ROUTES)).toEqual(r);
    }
    expect(LEAN_ROUTES.plan.chain.some((id) => /sonnet|haiku/.test(id))).toBe(false); // 먼저 꺼내기는 Sonnet으로 올리지 않는다
  });

  it("켜고 읽은 표에는 켠 자리의 줄만 붙고, 나머지 줄은 그대로다", async () => {
    vi.resetModules();
    process.env.MEETY_LEAN = "plan,conflict_speak";
    const on = await import("../../src/lib/ai/routes");
    expect(Object.keys(on.ROUTES).filter((k) => (LEAN_SITES as readonly string[]).includes(k)).sort()).toEqual(["conflict_speak", "plan"]);
    const { plan: _p, conflict_speak: _c, ...rest } = on.ROUTES;
    void _p;
    void _c;
    expect(JSON.stringify(rest)).toBe(JSON.stringify(ROUTES));
    vi.resetModules();
  });
});

describe("두뇌 호출: 꺼지면 골든 그대로, 켜면 켠 자리의 route만 달라진다", () => {
  let setup: Setup;
  beforeAll(async () => {
    setup = await setupTeam();
  });
  type Call = { role: string; route?: string; system: number[]; user: string };
  type Log = { name: string; blocks: string[]; log: ({ call?: Call } & Record<string, unknown>)[] };

  for (const name of SCRIPT_NAMES) {
    it(name, async () => {
      const script = scripts(setup).find((x) => x.name === name)!;
      TRAIL.on = false;
      const golden = fs.readFileSync(goldenPath(name), "utf8");
      delete process.env.MEETY_LEAN;
      expect(serialize((await runScript(script, setup)).capture)).toBe(golden);

      process.env.MEETY_LEAN = LEAN_SITES.join(",");
      const on = JSON.parse(serialize((await runScript(script, setup)).capture)) as Log;
      const seen: string[] = [];
      for (const e of on.log) {
        if (e.call?.route && (LEAN_SITES as readonly string[]).includes(e.call.route)) {
          seen.push(e.call.route);
          delete e.call.route;
        }
      }
      // 켠 자리의 route 칸만 떼면 사건, 시각, 지시문, user 글, maxTokens까지 골든과 같다
      expect(JSON.stringify(on)).toBe(JSON.stringify(JSON.parse(golden)));
      // 골든 대본에는 어긋남 대사(S4) 호출이 없다 (미리 만든 말 길로만 짚는다). conflict_speak는 프롬프트 표면 시험의 full-all-on이 본다
      const want: Record<string, string[]> = { "a-conflict-call-end": ["answer_rest"], "e-agent-plan": ["plan"] };
      for (const s of want[name] ?? []) expect(seen, `${name}에서 ${s} 자리가 불려야 한다`).toContain(s);
    }, 120_000);
  }
});
