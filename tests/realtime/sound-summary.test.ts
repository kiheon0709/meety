// 회의 소리 요약 (작업자 로그 한 줄, 11/14): 끼어듦, 에코로 버린 말, 목소리 요청 수, 폰에서 소리가 빈 것. 받아쓴 글은 안 센다
import { describe, expect, it } from "vitest";
import { MeetingHops } from "../../services/realtime/hops";

describe("MeetingHops.sound", () => {
  it("끼어듦·에코·목소리 요청·빈 소리를 센다", () => {
    const h = new MeetingHops();
    h.observe("voice", { type: "barge_in", id: 3, t: 1 });
    h.observe("voice", { type: "final", id: 3, text: "", echo: true });
    h.observe("voice", { type: "final", id: 4, text: "안녕" });
    h.observe("tts_ready", { text: "네.", ms: 420 });
    h.observe("tts_ready", { text: "음.", ms: 5 });
    h.observe("clip_gaps", { clip: 1, gaps: 2, gapMs: 310 });
    h.observe("clip_gaps", { clip: 2, gaps: 0, gapMs: 0 });
    expect(h.sound).toEqual({ barge: 1, echo: 1, tts: 2, gaps: 2, gapMs: 310, gapClips: 1 });
  });
});
