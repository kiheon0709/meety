// 담당 확인의 말꼴 함수와 판정 (모델 없음). 보기 줄은 역할 빈칸 대본(OG)과 c02 문 판에서 watch 길이 헛나선 줄에서 땄다.
// 그래서 이 파일은 표본 안이다. 대본에 없는 말로 본 확인은 probe.test.ts에 있다.
import { describe, expect, it } from "vitest";
import { agendaTalk, agrees, decides, ownerCheck, ownerCheckModeOf, ownerSign, ownerWaitStep, proposes, selfClaim, taskLine } from "../../../src/lib/live/brain/owner-check";

const P = ["기헌", "준영", "태은", "지호"];
const view = (texts: string[], task: string, extra: Partial<Parameters<typeof ownerCheck>[0]> = {}) => ({
  lines: texts.map((text, i) => ({ id: i + 1, text })),
  task,
  participants: P,
  cards: [],
  recordOwners: [],
  ...extra,
});

describe("스위치 값", () => {
  it("on, shadow, owner만 받고 나머지는 off", () => {
    expect(ownerCheckModeOf(undefined)).toBe("off");
    expect(ownerCheckModeOf("")).toBe("off");
    expect(ownerCheckModeOf("1")).toBe("off");
    expect(ownerCheckModeOf("true")).toBe("off");
    expect(ownerCheckModeOf(" ON ")).toBe("on");
    expect(ownerCheckModeOf("shadow")).toBe("shadow");
    expect(ownerCheckModeOf("owner")).toBe("owner");
  });
});

describe("말꼴", () => {
  it("스스로 맡는 -ㄹ게요", () => {
    for (const t of ["그건 제가 이번 주 안에 고쳐 놓을게요", "네, 오늘 밤에 올릴게요.", "결과 나오면 그래프는 제가 슬라이드에 넣을게요.", "그건 원래 제가 정리하던 거니까 이번 주에 마저 할게요.", "콘티는 제 걸로 할게"]) expect(selfClaim(t)).toBe(true);
    for (const t of ["어떻게 하죠?", "빠르게 가요.", "알게 됐어요", "그걸 할게 아니라 다른 거"]) expect(selfClaim(t)).toBe(false);
  });
  it("안건 꺼내기는 정하는 말이 아니다", () => {
    for (const t of ["오늘은 리허설 날짜부터 정하자.", "오늘은 베타 써 줄 팀 얘기랑 발표 뒤 할 일 정리하자.", "그럼 다음은 설문 얘기해요.", "오케이. 그럼 다음, 시연 때 쓸 노트북."]) {
      expect(agendaTalk(t)).toBe(true);
      expect(decides(t)).toBe(false);
    }
    expect(agendaTalk("다음 주 수요일까지 돌리자.")).toBe(false);
  });
  it("정하는 말", () => {
    for (const t of ["좋아. 그럼 구글 폼으로, 일곱 문항 안쪽, 다음 주 수요일까지 돌리는 걸로 하자.", "좋아, 예상 질문 열 개랑 답을 정리해 두자. 발표 전날까지.", "맞다. 그건 발표 전날까지 꼭 확인하자."]) expect(decides(t)).toBe(true);
    for (const t of ["문항은 일곱 개 안쪽이면 충분해요.", "마이크랑 연결 단자 미리 봐야 해요.", "참가자 모집은 어려워요.", "우리 그거 하기로 했었잖아."]) expect(decides(t)).toBe(false);
  });
  it("동의와 제안", () => {
    for (const t of ["좋아요, 그렇게 해요.", "네, 그게 좋겠어요.", "네 좋아요."]) expect(agrees(t)).toBe(true);
    for (const t of ["좋아요?", "오케이, 오늘은 여기까지.", "네.", "맞아요."]) expect(agrees(t)).toBe(false);
    expect(proposes("리허설은 토요일 오후 세 시에 한 번 하죠.")).toBe(true);
    expect(proposes("헤드셋을 두면 어때요?")).toBe(true);
    expect(proposes("부스가 시끄러워서 걱정이에요.")).toBe(false);
  });
  it("담당 신호", () => {
    expect(ownerSign("그건 준영이가 하던 대로 계속 봐 줘.", P)).toBe("owner_named");
    expect(ownerSign("그럼 금요일에 다 같이 모여서 사인하자.", P)).toBe("together");
    expect(ownerSign("발표 뒤 일은 담당을 지금 정하긴 이르니까 발표 끝나고 다시 나누자.", P)).toBe("deferred");
    expect(ownerSign("네, 오늘 밤에 올릴게요.", P)).toBe("claimed");
    expect(ownerSign("유튜브는 일부 공개로 올려요.", P)).toBeUndefined();
  });
});

describe("판정", () => {
  it("할 일이 나온 줄은 watch 글과 가장 겹치는 줄", () => {
    const lines = ["리허설은 토요일 오후 세 시에 한 번 하죠.", "좋아요, 그렇게 해요.", "그럼 다음은 설문 얘기해요."].map((text, i) => ({ id: i + 1, text }));
    expect(taskLine(lines, "리허설 토요일 오후 3시").id).toBe(1);
  });
  it("정하는 말에 담당이 없으면 지나간다 (OG3 7줄)", () => {
    const v = ownerCheck(view(["설문은 구글 폼이 편하겠다.", "문항은 일곱 개 안쪽으로.", "좋아. 그럼 구글 폼으로, 일곱 문항 안쪽, 다음 주 수요일까지 돌리는 걸로 하자."], "설문 담당자 정하기"));
    expect(v).toMatchObject({ act: "pass", code: "agreed", at: 3 });
  });
  it("앞 줄에 담당이 나왔으면 참는다", () => {
    const v = ownerCheck(view(["포스터 인쇄는 제가 수요일에 맡길게요.", "그래, 인쇄소 맡기는 건 그렇게 하자."], "포스터 인쇄 맡기기"));
    expect(v).toMatchObject({ act: "hold", code: "owner_named", at: 1 });
  });
  it("기록에 담당이 적힌 일은 참는다", () => {
    expect(ownerCheck(view(["보고서는 이번 주 안에 내자."], "보고서 내기", { recordOwners: ["태은"] }))).toMatchObject({ act: "hold", code: "recorded" });
  });
  it("그 줄을 따온 합의 카드에 담당이 있으면 참고, 담당 없는 카드면 정해진 것으로 본다", () => {
    const lines = ["시연 영상은 회의 장면 먼저 보여 주고요.", "네 그 순서 괜찮네요."];
    expect(ownerCheck(view(lines, "시연 영상 순서", { cards: [{ text: "시연 영상 구성 지호가 편집", quotes: [lines[0]] }] }))).toMatchObject({ act: "hold", code: "owner_named" });
    expect(ownerCheck(view(["시연 영상은 회의 장면 먼저 보여 주고요."], "시연 영상 순서", { cards: [{ text: "시연 영상 구성: 회의 장면 먼저", quotes: ["시연 영상은 회의 장면 먼저 보여 주고요."] }] }))).toMatchObject({ act: "pass" });
  });
  it("물음, 의견, 문제 말하기는 참는다 (RC1, QM8 같은 헛나섬)", () => {
    expect(ownerCheck(view(["오늘은 제출 일정 얘기하자.", "근데 대회 마감이 언제였지?"], "대회 마감일 확인"))).toMatchObject({ act: "hold", code: "not_agreed" });
    expect(ownerCheck(view(["부스가 시끄러워서 걱정이에요."], "부스 소음 대책"))).toMatchObject({ act: "hold", code: "not_agreed" });
  });
  it("혼자 낸 제안은 기다렸다 동의가 나오면 풀고, 담당이 나오면 참고, 두 마디 안에 안 나오면 참는다", () => {
    const v = ownerCheck(view(["리허설은 토요일 오후 세 시에 한 번 하죠."], "리허설 토요일 오후 3시"));
    expect(v.act).toBe("wait");
    const after = (texts: string[]) => texts.map((text, i) => ({ id: i + 2, text }));
    expect(ownerWaitStep(after(["좋아요, 그렇게 해요."]), P, "리허설")).toEqual({ act: "release", code: "agreed", at: 2 });
    expect(ownerWaitStep(after(["네 좋아요 그럼 그건 제가 잡을게요"]), P, "리허설")).toMatchObject({ act: "hold", code: "owner_named" });
    expect(ownerWaitStep(after(["음."]), P, "리허설")).toEqual({ act: "wait", code: "proposal" });
    // 맞장구는 기다리는 마디로 안 센다: 사람 말 두 마디가 지나야 참는다
    expect(ownerWaitStep(after(["음.", "그럼 다음 안건."]), P, "리허설")).toEqual({ act: "wait", code: "proposal" });
    expect(ownerWaitStep(after(["음.", "그럼 다음 안건.", "시간표는 그대로예요."]), P, "리허설")).toEqual({ act: "hold", code: "not_agreed" });
    // 맞장구만 이어져도 OWNER_WAIT_MAX 마디가 지나면 참는다
    expect(ownerWaitStep(after(["음.", "어.", "음.", "아."]), P, "리허설")).toEqual({ act: "hold", code: "not_agreed" });
    // 다른 일을 정한 말로는 풀지 않는다
    expect(ownerWaitStep(after(["포스터는 학생회관에 붙이자.", "음.", "시간표는 그대로예요."]), P, "리허설 토요일 오후 3시")).toEqual({ act: "hold", code: "not_agreed" });
  });
  it("좁은 규칙(agreement: false)은 정해졌는지 안 보고 담당만 본다", () => {
    expect(ownerCheck(view(["오늘은 리허설 날짜부터 정하자."], "리허설 날짜"), { agreement: false })).toMatchObject({ act: "pass" });
    expect(ownerCheck(view(["그럼 금요일에 다 같이 모여서 사인하자."], "금요일 서명"), { agreement: false })).toMatchObject({ act: "hold", code: "together" });
  });
});
