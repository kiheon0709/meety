import { describe, expect, it } from "vitest";
import { dateLabel, dateTimeLabel, dueLabel, itsMe, minutesLabel, shortDate, timeLabel, usd } from "@/components/app/format";

describe("날짜 표기 (서울 기준)", () => {
  it("UTC 시각을 서울 시각으로 보인다", () => {
    expect(timeLabel("2026-11-12T01:00:00.000Z")).toBe("오전 10:00");
    expect(timeLabel("2026-11-12T09:30:00.000Z")).toBe("오후 6:30");
    expect(timeLabel("2026-11-12T03:00:00.000Z")).toBe("오후 12:00");
    expect(timeLabel("2026-11-11T15:00:00.000Z")).toBe("오전 12:00");
  });
  it("요일까지 붙인다", () => {
    expect(dateLabel("2026-11-12T01:00:00.000Z")).toBe("11월 12일 (목)");
    expect(dateTimeLabel("2026-11-12T01:00:00.000Z")).toBe("11월 12일 (목) 오전 10:00");
    // 서울에선 다음 날
    expect(dateLabel("2026-11-11T16:00:00.000Z")).toBe("11월 12일 (목)");
  });
  it("짧은 날짜, 기한, 길이, 돈", () => {
    expect(shortDate("2026-10-01T00:00:00.000Z")).toEqual({ month: "10월", day: "1", wd: "목" });
    expect(dueLabel("2026-11-14")).toBe("11월 14일");
    expect(minutesLabel(45)).toBe("45분");
    expect(minutesLabel(60)).toBe("1시간");
    expect(minutesLabel(65)).toBe("1시간 5분");
    expect(minutesLabel(0.816)).toBe("1분 미만"); // 가짜 모델 데모에서 "0.8160000000000001분"이 보였다
    expect(minutesLabel(59.6)).toBe("1시간");
    expect(minutesLabel(0)).toBe("0분");
    expect(usd(0.4)).toBe("$0.40");
  });
});

describe("이름 + 이에요/예요", () => {
  it("받침에 맞춘다", () => {
    expect(itsMe("지호")).toBe("지호예요");
    expect(itsMe("태은")).toBe("태은이에요");
    expect(itsMe("Kim")).toBe("Kim이에요");
  });
});

describe("말한 사람 이름", () => {
  it("모르면 누군가", async () => {
    const { speakerName } = await import("@/components/app/format");
    expect(speakerName("?")).toBe("누군가");
    expect(speakerName(null)).toBe("누군가");
    expect(speakerName("")).toBe("누군가");
    expect(speakerName("기헌")).toBe("기헌");
  });
});

describe("받침에 맞는 조사", () => {
  it("임시 화자 번호는 읽는 소리로", async () => {
    const { josa } = await import("@/components/app/format");
    expect(josa("화자 1", "은/는")).toBe("화자 1은");
    expect(josa("화자 2", "은/는")).toBe("화자 2는");
    expect(josa("화자 2", "을/를")).toBe("화자 2를");
    expect(josa("화자 3", "을/를")).toBe("화자 3을");
    expect(josa("화자 1", "으로/로")).toBe("화자 1로");
    expect(josa("화자 3", "으로/로")).toBe("화자 3으로");
    expect(josa("화자 2", "으로/로")).toBe("화자 2로");
    expect(josa("준영", "은/는")).toBe("준영은");
    expect(josa("지호", "을/를")).toBe("지호를");
  });
});
