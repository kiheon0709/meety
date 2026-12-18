import { describe, expect, it } from "vitest";
import { MIN_SECONDS, enrollReduce, initEnroll, type EnrollAction, type EnrollState } from "@/components/app/settings/enroll";

const run = (acts: EnrollAction[], s: EnrollState = initEnroll()) => acts.reduce(enrollReduce, s);

describe("목소리 등록 단계 (동의 먼저)", () => {
  it("동의 없이는 녹음으로 못 넘어간다", () => {
    expect(run([{ type: "next" }]).step).toBe("explain");
    expect(run([{ type: "consent", value: true }, { type: "consent", value: false }, { type: "next" }]).step).toBe("explain");
  });
  it("동의는 기본으로 꺼져 있다", () => {
    expect(initEnroll()).toEqual({ step: "explain", consent: false });
  });
  it("동의하면 녹음, 너무 짧으면 다시, 충분하면 저장으로", () => {
    const rec = run([{ type: "consent", value: true }, { type: "next" }, { type: "rec_start" }]);
    expect(rec).toMatchObject({ step: "record", recording: true });
    expect(run([{ type: "tick", seconds: 3 }, { type: "rec_stop" }], rec)).toMatchObject({ step: "record", recording: false, seconds: 3 });
    const saving = run([{ type: "tick", seconds: MIN_SECONDS + 2 }, { type: "rec_stop" }], rec);
    expect(saving).toMatchObject({ step: "saving", consent: true });
    expect(run([{ type: "saved", seconds: 10 }], saving)).toEqual({ step: "done", seconds: 10 });
  });
  it("실패하면 다시 녹음할 수 있고 동의는 남는다", () => {
    const failed = run([{ type: "consent", value: true }, { type: "next" }, { type: "rec_start" }, { type: "tick", seconds: 12 }, { type: "rec_stop" }, { type: "fail", message: "x" }]);
    expect(failed).toMatchObject({ step: "failed", consent: true });
    expect(run([{ type: "retry" }], failed)).toMatchObject({ step: "record", consent: true });
  });
});
