// 리뷰 5: 기다렸다 풀린 역할 빈칸 물음이 동의 줄로 옮겨 가면 같은 줄에서 나서는 피드백과 부딪치는지 (모델 없음, 가짜 모델).
// 출력 같음 대본 b-card-feedback-owner(제안 "포스터는 정문 앞에 붙이죠." 다음 동의 줄에서 합의 카드와 피드백)에
// watch가 제안 줄에서 역할 빈칸 후보도 같이 낸다고 넣었다. 끄면 역할 빈칸이 제안 줄에서 소리로 먼저 나가고 피드백은 손들기로 밀린다.
// 켜면 역할 빈칸이 동의 줄로 옮겨 가 피드백이 소리로 먼저 나가고 역할 빈칸은 손들기로 나간다. 둘 다 나가는 것은 같다.
// 이 한 자리만 본 것이다. 진짜 시간과 발언권에서 다른 역할(제안·추천, 조용한 멤버 등)과 부딪치는 것은 안 쟀다.
import { beforeAll, describe, expect, it, vi } from "vitest";
import { TRAIL } from "../../../src/lib/live/trail";
import { runScript, setupTeam, type Setup } from "../same-output/harness";
import { scripts } from "../same-output/scripts";
import { OWNER_CHECK } from "../../../src/lib/live/brain/owner-check";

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
async function run(mode: "off" | "on") {
  const was = { mode: OWNER_CHECK.mode, trail: TRAIL.on };
  OWNER_CHECK.mode = mode;
  TRAIL.on = false;
  try {
    const base = scripts(setup).find((x) => x.name === "b-card-feedback-owner")!;
    const watch = base.model.watch!.map((w, i) => (i === 0 ? { ...w, roles: [{ kind: "owner_gap", text: "포스터 정문 앞에 붙이기" }] } : w));
    const { capture } = await runScript({ ...base, name: `g-owner-feedback-${mode}`, model: { ...base.model, watch } }, setup);
    return capture.log.flatMap((e) => ("ev" in e && (e.ev.type === "speak" || e.ev.type === "hand_raise") && "kind" in e.ev ? [`${e.ev.type}:${e.ev.kind}`] : []));
  } finally {
    OWNER_CHECK.mode = was.mode;
    TRAIL.on = was.trail;
  }
}
describe("풀린 역할 빈칸 물음과 같은 동의 줄의 피드백", () => {
  it("끄면 역할 빈칸이 소리로 먼저, 피드백은 손들기", async () => {
    expect(await run("off")).toEqual(["speak:owner_gap", "hand_raise:feedback"]);
  }, 60_000);
  it("켜면 피드백이 소리로 먼저, 역할 빈칸은 손들기 (둘 다 나간다)", async () => {
    expect(await run("on")).toEqual(["speak:feedback", "hand_raise:owner_gap"]);
  }, 60_000);
});
