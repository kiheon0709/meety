// 앞단 결정 라우터: 규칙, 모델 마감, 모델 답 읽기
import { describe, expect, it } from "vitest";
import { decide, decideByRules, parseDecision, type DecideModel } from "../../src/lib/ai/decide";

const rule = (text: string, o: { confirmed?: string[]; solo?: boolean } = {}) => decideByRules({ text, ...o })?.decision ?? null;

describe("규칙", () => {
  it("부르는 꼴이면 부름, 기록 물음이면 call_record", () => {
    expect(rule("미티야, 서비스 이름 뭐로 정했었지?")).toBe("call_record");
    expect(rule("밋티야 승인 방식 기본값 뭐였어?")).toBe("call_record");
    expect(rule("미티야 안녕")).toBe("call_short");
    expect(rule("미티, 조용히 해")).toBe("call_short");
    expect(rule("미티야, 요즘 다른 회의 AI들은 어때? 찾아봐 줘")).toBe("call_record");
  });

  it("3인칭이나 주제로 말한 미티는 부름이 아니다", () => {
    expect(rule("미티가 끼어드는 장면을 몇 번 넣을지도 고민이에요.")).toBeNull();
    expect(rule("미티 목소리는 후보 몇 개 들어보고 고르면 될 것 같아요.")).toBeNull();
    expect(rule("저희가 만든 건 미티예요.")).toBeNull();
  });

  it("미티에게만 쓰는 설정 말은 부르지 않아도 call_short, 비슷한 낱말만 있으면 아니다", () => {
    expect(rule("근데 발표 중이니까 끼어들지 마.")).toBe("call_short");
    expect(rule("영상 장면은 회의 중에 끼어드는 장면이 먼저예요.")).toBeNull();
  });

  it("맞장구는 backchannel, 동의하는 말은 합의일 수 있어 남긴다", () => {
    expect(rule("음")).toBe("backchannel");
    expect(rule("그렇구나")).toBe("backchannel");
    expect(rule("음 일단 들어보자")).toBe("backchannel");
    expect(rule("네네")).toBeNull(); // "네"는 앞 제안을 받는 말일 수 있다
    expect(rule("네, 좋아요")).toBeNull();
    expect(rule("그래, 그걸로 하자")).toBeNull();
  });

  it("빈 말과 받아쓰기 힌트 메아리는 ignore", () => {
    expect(rule("  ...  ")).toBe("ignore");
    expect(rule("회의 참석자는 기헌, 준영, 그리고 AI 팀원 미티.")).toBe("ignore");
  });

  it("확정 항목과 많이 겹치면 drift", () => {
    const confirmed = ["입구: 웹 중심, 봇은 2단계"];
    expect(rule("입구는 웹 말고 봇 중심, 봇은 1단계로 하죠", { confirmed })).toBe("drift");
    expect(rule("점심 뭐 먹을까요", { confirmed })).toBeNull();
  });

  it("1:1이면 기록 물음은 call_record, 나머지는 모델·watch에", () => {
    expect(rule("서비스 이름 뭐로 정했었지?", { solo: true })).toBe("call_record");
    expect(rule("발표 첫 장은 뭐로 시작하는 게 좋을 것 같아?", { solo: true })).toBeNull();
  });
});

describe("모델과 마감", () => {
  const fixed =
    (text: string, delayMs: number): DecideModel =>
    async () => {
      await new Promise((r) => setTimeout(r, delayMs));
      return { text, stat: { model: "fake", ms: delayMs, cost: 0.00001 } };
    };

  it("규칙으로 정하면 모델을 안 부른다", async () => {
    let called = false;
    const r = await decide({ text: "미티야 안녕" }, { model: async () => ((called = true), { text: "ignore", stat: undefined }) });
    expect(r).toMatchObject({ decision: "call_short", by: "rule" });
    expect(called).toBe(false);
  });

  it("모델이 마감 안에 답하면 그 답", async () => {
    const r = await decide({ text: "오늘 날씨 좋네요" }, { model: fixed("ignore", 10), deadlineMs: 200 });
    expect(r).toMatchObject({ decision: "ignore", by: "model" });
    const w = await decide({ text: "그럼 담당은 태은 님으로 하죠" }, { model: fixed("watch", 10), deadlineMs: 200 });
    expect(w.decision).toBe("escalate");
  });

  it("확정된 것은 system 둘째 칸(캐시되는 앞부분), 바로 앞과 이번 발화만 user로", async () => {
    let got: { system: string[]; user: string } | undefined;
    const model: DecideModel = async (system, user) => ((got = { system, user }), { text: "ignore", stat: undefined });
    const confirmed = ["입구는 웹 먼저 (합의됨)", "제출 마감 11/12"];
    await decide({ text: "오늘 날씨 좋네요", recent: ["기헌: 안녕하세요"], confirmed }, { model, deadlineMs: 200 });
    expect(got!.system[1]).toBe("## 확정된 것\n입구는 웹 먼저 (합의됨)\n제출 마감 11/12");
    expect(got!.user).toBe("## 바로 앞\n기헌: 안녕하세요\n## 이번 발화\n?: 오늘 날씨 좋네요");
    // 같은 회의에서 발화가 바뀌어도 system은 그대로 (캐시가 맞는다)
    const first = got!.system;
    await decide({ text: "점심 뭐 먹지", recent: ["준영: 배고프다"], confirmed }, { model, deadlineMs: 200 });
    expect(got!.system).toEqual(first);
    await decide({ text: "점심 뭐 먹지" }, { model, deadlineMs: 200 });
    expect(got!.system).toHaveLength(1);
  });

  it("1:1에서 묻는 말은 모델이 무시라고 해도 escalate, 여럿이면 모델 답 그대로", async () => {
    const solo = await decide({ text: "너 노션 지금 접근 가능해?", solo: true }, { model: fixed("ignore", 5), deadlineMs: 200 });
    expect(solo).toMatchObject({ decision: "escalate", by: "model" });
    const many = await decide({ text: "너 노션 지금 접근 가능해?" }, { model: fixed("ignore", 5), deadlineMs: 200 });
    expect(many.decision).toBe("ignore");
    const plain = await decide({ text: "오늘 날씨 좋네요", solo: true }, { model: fixed("ignore", 5), deadlineMs: 200 });
    expect(plain.decision).toBe("ignore");
  });

  it("동의하는 말과 막힌 말은 모델이 건너뛰자고 해도 escalate", async () => {
    expect((await decide({ text: "좋아요, 그렇게 해요." }, { model: fixed("backchannel", 5), deadlineMs: 100 })).decision).toBe("escalate");
    expect((await decide({ text: "그래 그걸로 하자" }, { model: fixed("ignore", 5), deadlineMs: 100 })).decision).toBe("escalate");
    expect((await decide({ text: "음… 글쎄요." }, { model: fixed("ignore", 5), deadlineMs: 100 })).decision).toBe("escalate");
    expect((await decide({ text: "오늘 날씨 좋네요" }, { model: fixed("ignore", 5), deadlineMs: 100 })).decision).toBe("ignore");
  });

  it("마감을 넘기면 escalate (지금처럼 watch)", async () => {
    const r = await decide({ text: "오늘 날씨 좋네요" }, { model: fixed("ignore", 300), deadlineMs: 50 });
    expect(r).toMatchObject({ decision: "escalate", by: "timeout" });
    expect(r.ms).toBeLessThan(200);
  });

  it("모델이 실패하거나 엉뚱한 답이면 escalate", async () => {
    const boom: DecideModel = async () => {
      throw new Error("429");
    };
    expect(await decide({ text: "오늘 날씨 좋네요" }, { model: boom, deadlineMs: 100 })).toMatchObject({ decision: "escalate", by: "error" });
    expect((await decide({ text: "오늘 날씨 좋네요" }, { model: fixed("잘 모르겠어요", 5), deadlineMs: 100 })).decision).toBe("escalate");
  });

  it("모델이 없으면 규칙으로 못 정한 건 escalate", async () => {
    expect((await decide({ text: "오늘 날씨 좋네요" })).decision).toBe("escalate");
  });

  it("모델 답 읽기: 첫 영어 낱말", () => {
    expect(parseDecision(" Drift.")).toBe("drift");
    expect(parseDecision("backchannel")).toBe("backchannel");
    expect(parseDecision("watch")).toBe("escalate");
    expect(parseDecision("")).toBeNull();
  });
});
