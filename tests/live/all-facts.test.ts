// 자료 사실 전부를 드문 Sonnet 판단(먼저 꺼내기·리서치·제안)에 붙이는 칸 (11/10 10차 측정 구간: 자료 153개라 글자 검색 방식이었고,
// 먼저 꺼내기가 자료에 있는 수익 모델을 "비어 있다"고, pivot 메모와 반대로 "하나로 잡을까요?"라고 손들었다)
import { describe, expect, it } from "vitest";
import { allFactsBlock } from "../../src/lib/live/brain/memory";
import { PLAN_SYSTEM } from "../../src/lib/live/prompts";
import type { Meeting } from "../../src/lib/live/brain/state";

const fact = (docId: string, n: number, text: string) => ({ id: `${docId}#${n}`, docId, kind: "decision", text, loc: "", quote: text, keys: [] });
const meetingWith = (searchFacts: boolean) =>
  ({
    ctx: {
      searchFacts,
      facts: new Map([fact("plan", 56, "수익은 팀 단위 월정액과 회의 시간 과금을 함께 쓴다."), fact("memo", 16, "범위 좁히기는 잘못 동의한 것이며, 넓게 가는 게 맞다.")].map((f) => [f.id, f])),
      docTitles: new Map([["plan", "미티 기획"], ["memo", "결정 메모 (2026-10-30)"]]),
    },
  }) as unknown as Meeting;

describe("allFactsBlock", () => {
  it("사실이 많아 글자 검색 방식인 회의에서만, 자료마다 제목 아래 사실 전부를 id와 함께 낸다", () => {
    const [block] = allFactsBlock(meetingWith(true));
    expect(block).toContain("### 미티 기획\n- [plan#56] 수익은 팀 단위 월정액과 회의 시간 과금을 함께 쓴다.");
    expect(block).toContain("### 결정 메모 (2026-10-30)\n- [memo#16] 범위 좁히기는");
    // 사실이 ctx.text에 이미 다 들어가는 회의(검색 방식 아님)에선 붙이지 않는다
    expect(allFactsBlock(meetingWith(false))).toEqual([]);
  });
  it("먼저 꺼내기 지시문: 자료에 있는 걸 비었다고 하지 않고, 결정과 반대로 제안하지 않고, 늦은 결정을 따른다", () => {
    expect(PLAN_SYSTEM).toContain('"비어 있다"');
    expect(PLAN_SYSTEM).toContain("반대 방향을 제안하지 마라");
    expect(PLAN_SYSTEM).toContain("날짜가 늦은 쪽이 지금 결정");
  });
});
