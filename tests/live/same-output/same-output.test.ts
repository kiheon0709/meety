// 출력 같음 시험 (docs/pipeline/target.md 10절 S0): 정해진 회의 대본을 진짜 두뇌로 돌려 받아 적은 것이
// 바꾸기 전 코드로 만든 golden/*.json과 글자 하나까지 같아야 한다. 대본마다 두 번 돌려 시험 틀 자체가 늘 같은지도 본다.
// 사건 기록 스위치(MEETY_TRAIL)를 끈 판과 켠 판이 모두 golden과 같아야 한다 (기록은 내보내는 것을 바꾸지 않는다).
// golden을 새로 쓰는 건 SAME_OUTPUT_WRITE=1일 때뿐이다 (터 작업 뒤에는 다시 쓰지 않는다).
import fs from "node:fs";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { TRAIL } from "../../../src/lib/live/trail";
import { GOLDEN_DIR, goldenPath, runScript, serialize, setupTeam, type Setup } from "./harness";
import { scripts } from "./scripts";

// 회의 끝 저장은 회의 id를 새로 뽑아서 대본을 돌릴 때마다 달라진다. 저장소를 바꿔 끼워 같은 id를 돌려준다 (아무것도 저장하지 않는다)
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
const trailWas = TRAIL.on;
afterEach(() => {
  TRAIL.on = trailWas;
});

const WRITE = process.env.SAME_OUTPUT_WRITE === "1";
const SCRIPT_NAMES = ["a-conflict-call-end", "b-card-feedback-owner", "c-research-structure", "d-quiet-suggest", "e-agent-plan", "f-low-dial"];

describe("출력 같음: 정해진 회의 대본의 사건과 모델 호출이 golden과 같다", () => {
  for (const name of SCRIPT_NAMES) {
    it(name, async () => {
      const script = scripts(setup).find((x) => x.name === name)!;
      TRAIL.on = false;
      const one = serialize((await runScript(script, setup)).capture);
      const two = serialize((await runScript(script, setup)).capture);
      expect(two).toBe(one); // 시험 틀이 늘 같은 것을 받아 적는다
      if (WRITE) {
        fs.mkdirSync(GOLDEN_DIR, { recursive: true });
        fs.writeFileSync(goldenPath(name), one);
      }
      const golden = fs.readFileSync(goldenPath(name), "utf8");
      expect(one).toBe(golden);
      // 사건 기록을 켜도 내보내는 사건과 모델에 보내는 글은 글자 그대로
      TRAIL.on = true;
      expect(serialize((await runScript(script, setup)).capture)).toBe(golden);
    }, 60_000);
  }
});
