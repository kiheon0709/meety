// 역할 빈칸 담당 확인(MEETY_OWNER_CHECK)이 꺼져 있거나 그림자일 때 두뇌가 내보내는 것과 모델 입력이 바꾸기 전과 글자 그대로 같은지.
// golden/g-owner-watch-path.json은 담당 확인을 넣기 전 코드(가지 loop/c03/candidate f64b0479)로 만들었다. 다시 쓰지 않는다.
// 출력 같음 시험(tests/live/same-output)의 대본 여섯과 그 golden도 같은 두 값으로 다시 돌린다.
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { TRAIL } from "../../../src/lib/live/trail";
import { goldenPath, runScript, serialize, setupTeam, type Setup } from "../same-output/harness";
import { scripts } from "../same-output/scripts";
import { ownerScripts } from "./scripts";
import { OWNER_CHECK, ownerTally } from "../../../src/lib/live/brain/owner-check";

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
const modeWas = OWNER_CHECK.mode;
afterEach(() => {
  TRAIL.on = trailWas;
  OWNER_CHECK.mode = modeWas;
});

const OWN_GOLDEN = path.join(__dirname, "golden");
const WRITE = process.env.OWNER_GOLDEN_WRITE === "1";
const SAME_NAMES = ["a-conflict-call-end", "b-card-feedback-owner", "c-research-structure", "d-quiet-suggest", "e-agent-plan", "f-low-dial"];

describe("담당 확인을 끄거나 그림자로 두면 역할 빈칸 watch 길의 사건과 모델 입력이 바꾸기 전과 같다", () => {
  for (const script of ownerScripts()) {
    it(script.name, async () => {
      const file = path.join(OWN_GOLDEN, `${script.name}.json`);
      OWNER_CHECK.mode = "off";
      TRAIL.on = false;
      const off = serialize((await runScript(script, setup)).capture);
      if (WRITE) fs.writeFileSync(file, off);
      const golden = fs.readFileSync(file, "utf8");
      expect(off).toBe(golden);
      OWNER_CHECK.mode = "shadow";
      const sh = await runScript(script, setup);
      expect(serialize(sh.capture)).toBe(golden);
      // 그림자는 내보내는 것은 같고 옆에서 판정만 센다
      expect(ownerTally(sh.meeting).seen).toBeGreaterThan(0);
      TRAIL.on = true;
      expect(serialize((await runScript(script, setup)).capture)).toBe(golden);
    }, 60_000);
  }
});

describe("출력 같음 대본 여섯도 그림자에서 golden과 같다", () => {
  for (const name of SAME_NAMES) {
    it(name, async () => {
      const script = scripts(setup).find((x) => x.name === name)!;
      const golden = fs.readFileSync(goldenPath(name), "utf8");
      OWNER_CHECK.mode = "shadow";
      TRAIL.on = false;
      expect(serialize((await runScript(script, setup)).capture)).toBe(golden);
    }, 60_000);
  }
});

// 켠 값(on)과 좁은 규칙(owner)이 이 대본에서 무엇을 참고 무엇을 내는지. 모델은 가짜다
const asked = (capture: { log: unknown[] }) =>
  capture.log.flatMap((e) => {
    const ev = (e as { ev?: { type: string; kind?: string; text?: string; preview?: string; evidence?: { quote: string }[] } }).ev;
    return ev && (ev.type === "speak" || ev.type === "hand_raise") && ev.kind === "owner_gap" ? [{ type: ev.type, text: ev.text ?? ev.preview ?? "", quotes: (ev.evidence ?? []).map((x) => x.quote) }] : [];
  });
const notes = (m: { roleLog: { uttId: number; note: string }[] }) => Object.fromEntries(m.roleLog.map((r) => [r.uttId, r.note]));

describe("담당 확인을 켜면 (MEETY_OWNER_CHECK=on)", () => {
  it("안건 꺼내기는 참고, 혼자 낸 제안은 동의가 나온 줄에서 묻고, 담당·다 같이·미룸이 나온 일은 참는다", async () => {
    OWNER_CHECK.mode = "on";
    TRAIL.on = false;
    const { capture, meeting } = await runScript(ownerScripts()[0], setup);
    const q = asked(capture);
    expect(q).toHaveLength(1);
    expect(q[0].text).toContain("리허설 토요일 오후 3시");
    expect(q[0].quotes).toContain("좋아요, 그렇게 해요.");
    const n = notes(meeting);
    expect(n[1]).toBe("담당 확인: 정한 일이 아님");
    expect(n[2]).toBe("담당 확인: 동의를 기다림");
    expect(n[3]).toBe("넘김: 역할 빈칸 (동의 뒤)");
    expect(n[9]).toBe("담당 확인: 담당이 최근 말에 나옴");
    expect(n[11]).toBe("담당 확인: 다 같이 하는 일");
    expect(n[13]).toBe("담당 확인: 담당을 뒤로 미룸");
    expect(n[15]).toBe("담당 확인: 동의를 기다리다 회의가 끝남");
    // 곁효과 (리뷰 5): 3줄에서 풀린 물음이 OWNER_GAP_STALE(3) 안의 6줄 후보를 방금 물음(asked_once)으로 막는다.
    // 끈 판은 2줄 물음과 6줄 사이가 4마디라 6줄 후보를 만든다 (그래도 6줄에서 소리로 나가지는 않는다)
    expect(n[6]).toBe("역할 빈칸을 방금 물음 — 안 함");
    const t = ownerTally(meeting);
    expect(t.hold).toEqual({ not_agreed: 1, owner_named: 1, together: 1, deferred: 1 });
    expect(t.released).toBe(1);
  }, 60_000);

  it("좁은 규칙(owner)은 정해졌는지는 안 보고 담당 쪽만 참는다", async () => {
    OWNER_CHECK.mode = "owner";
    TRAIL.on = false;
    const { capture, meeting } = await runScript(ownerScripts()[0], setup);
    expect(asked(capture).map((x) => x.text)).toEqual(["방금 나온 리허설 날짜와 담당자 정하기, 누가 언제 맡을까요?"]);
    const n = notes(meeting);
    expect(n[9]).toBe("담당 확인: 담당이 최근 말에 나옴");
    expect(n[11]).toBe("담당 확인: 다 같이 하는 일");
    expect(n[13]).toBe("담당 확인: 담당을 뒤로 미룸");
    expect(ownerTally(meeting).wait).toBe(0);
  }, 60_000);

});
