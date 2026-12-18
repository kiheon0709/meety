import { describe, expect, it } from "vitest";
import { MODE_TEXT, participationText, prepProblem, rolesFor, toPrep } from "@/components/app/prep";
import { openMedia, takeMedia } from "@/components/live-ui/media";

describe("회의 준비 값", () => {
  const base = { agenda: [{ title: " 로그인 ", expected: "담당, 날짜 ," }, { title: "  ", expected: "" }], participants: ["기헌", "준영", "기헌", " "], host: "태은", mode: "decision" as const, participation: 7.6, roles: {}, docIds: ["d1"] };
  it("빈 안건은 빼고, 나와야 할 것은 쉼표로 나눈다", () => {
    const p = toPrep(base);
    expect(p.agenda).toEqual([{ title: "로그인", expected: ["담당", "날짜"] }]);
  });
  it("참석자 겹침과 빈 이름을 빼고, 참석자가 아닌 호스트는 첫 참석자로", () => {
    const p = toPrep(base);
    expect(p.participants).toEqual(["기헌", "준영"]);
    expect(p.host).toBe("기헌");
    expect(p.participation).toBe(8);
  });
  it("제목과 참석자가 없으면 막는다", () => {
    expect(prepProblem("", toPrep(base))).toContain("제목");
    expect(prepProblem("회의", toPrep({ ...base, participants: [] }))).toContain("참석자");
    expect(prepProblem("회의", toPrep(base))).toBeNull();
  });
  it("회의 종류마다 켜는 역할, 참여도 말", () => {
    expect(rolesFor("presentation").suggest).toBe(false);
    expect(rolesFor("brainstorm").suggest).toBe(true);
    expect(MODE_TEXT.presentation.participation).toBeLessThan(MODE_TEXT.brainstorm.participation);
    expect(participationText(0)).toBe("불러야 말해요");
    expect(participationText(10)).toBe("자주 말을 보태요");
  });
});

describe("회의 시작 때 마이크와 소리 열기 (iOS 순서)", () => {
  it("getUserMedia → AudioContext 만들기 → resume 순서로, 모두 첫 await 전에 부른다", async () => {
    const order: string[] = [];
    const stream = { getTracks: () => [] } as unknown as MediaStream;
    class FakeCtx {
      constructor() {
        order.push("ctx");
      }
      resume() {
        order.push("resume");
        return Promise.resolve();
      }
      close() {
        return Promise.resolve();
      }
    }
    const p = openMedia({
      getUserMedia: () => {
        order.push("mic");
        return Promise.resolve(stream);
      },
      AudioContext: FakeCtx as unknown as new () => AudioContext,
    });
    // 아직 기다리기 전인데 셋 다 불렸다
    expect(order).toEqual(["mic", "ctx", "resume"]);
    const m = await p;
    expect(m.stream).toBe(stream);
    expect(takeMedia()).toBe(m);
    expect(takeMedia()).toBeNull();
  });
  it("마이크를 거절하면 denied", async () => {
    class FakeCtx {
      resume() {
        return Promise.resolve();
      }
      close() {
        return Promise.resolve();
      }
    }
    const err = Object.assign(new Error("no"), { name: "NotAllowedError" });
    await expect(openMedia({ getUserMedia: () => Promise.reject(err), AudioContext: FakeCtx as unknown as new () => AudioContext })).rejects.toMatchObject({ kind: "denied" });
  });
  it("브라우저가 못 하면 unsupported", async () => {
    await expect(openMedia({ getUserMedia: undefined, AudioContext: undefined })).rejects.toMatchObject({ kind: "unsupported" });
  });
});
