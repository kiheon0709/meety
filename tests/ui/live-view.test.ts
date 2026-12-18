import { describe, expect, it } from "vitest";
import { liveFixture } from "@/components/live-ui/fixtures";
import { clock, liveView } from "@/components/live-ui/view-model";
import { reduce } from "@/components/live/state";

describe("회의 중 화면 값 (LiveState → 화면)", () => {
  it("듣는 중: 마지막으로 들은 말을 보이고 자막은 없다", () => {
    const v = liveView(liveFixture("listening"));
    expect(v.mode).toBe("listening");
    expect(v.text.title).toBe("듣고 있어요");
    expect(v.speech).toBeNull();
    expect(v.lastHeard?.speaker).toBe("지호");
    expect(v.hands).toHaveLength(0);
  });

  it("말하는 중: 지금 문장과 바로 앞 문장", () => {
    const v = liveView(liveFixture("speaking"));
    expect(v.mode).toBe("speaking");
    expect(v.speech?.now).toContain("이메일만으로");
    expect(v.speech?.prev).toContain("10월 10일");
  });

  it("손 들었음: 대기 중인 손 하나, 수락하면 사라진다", () => {
    const s = liveFixture("hand");
    const v = liveView(s);
    expect(v.mode).toBe("hand_raised");
    expect(v.hands[0].preview).toContain("요금제");
    const after = reduce(s, { src: "ui", type: "respond", actionId: "h1", accept: false });
    expect(liveView(after).hands).toHaveLength(0);
  });

  it("조용히: 강도가 낮으면 quiet", () => {
    const s = reduce(liveFixture("listening"), { src: "ui", type: "intensity", intensity: "low", quiet: true });
    expect(liveView(s).quiet).toBe(true);
  });

  it("시계", () => {
    expect(clock(0)).toBe("00:00");
    expect(clock(754)).toBe("12:34");
    expect(clock(10850)).toBe("3:00:50");
  });
});

describe("두뇌 글을 화면 말투로", () => {
  it("줄표와 가운뎃점을 바꾼다", async () => {
    const { plain } = await import("@/components/live-ui/view-model");
    expect(plain("10/10 회의 — 입구는 웹 중심")).toBe("10/10 회의: 입구는 웹 중심");
    expect(plain("로그인·결제")).toBe("로그인, 결제");
    expect(plain("그대로")).toBe("그대로");
  });
});

describe("회의 중 알림 문구", () => {
  it("참여도 바뀜을 화면 말투로", async () => {
    const { noticeText } = await import("@/components/live-ui/view-model");
    expect(noticeText("목소리 님 말로 '하'로 바꿨어요")).toBe("미티가 조용히 있을게요. 불러야 말해요.");
    expect(noticeText("화면에서 '중'로 바꿨어요")).toBe("미티가 평소처럼 말해요.");
    expect(noticeText("준영 님이 '상'로 올리자고 했어요. 화면에서 확인해 주세요")).toMatch(/더 자주 말하자는/);
    expect(noticeText("다시 연결됐어요")).toBe("다시 연결됐어요");
  });
});
