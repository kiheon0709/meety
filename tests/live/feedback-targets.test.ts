// 피드백 대상 찾기와 합의 카드 길의 코드 문 (12/9 c03 피드백, docs/pipeline/cycles/c03/feedback-notes.md)
// 대본 글은 베끼지 않고 지어낸 팀 기록으로 본다. 모델은 안 부른다 (모델까지 가는 길은 tests/live/meeting.test.ts 피드백 묶음)
import { describe, expect, it } from "vitest";
import { contentWords, feedbackTargets, feedbackWindow } from "../../src/lib/live/brain/team-roles";
import type { Card, Meeting } from "../../src/lib/live/brain/state";
import { overlap } from "../../src/lib/live/rules";

type N = { type: string; title: string; body: string; status?: string };
// 걱정 기록 하나와, 흔한 낱말(포스터·발표)을 많이 쓰는 기록 여럿. 기록 14개 → 드문 낱말 = 2개 기록 이하
const RECORDS: Record<string, N> = {
  c1: { type: "claim", title: "드론 촬영은 허가 절차가 길다", body: "항공 허가를 받으려면 3주가 걸린다는 우려가 있었다" },
  c2: { type: "claim", title: "가람 의견: 포스터 색은 파랑", body: "발표 포스터 색을 파랑으로 하자는 의견" },
  q1: { type: "question", title: "발표 순서는 누가 먼저?", body: "포스터 발표 순서가 안 정해짐" },
  d1: { type: "decision", title: "포스터는 손글씨로", body: "발표 포스터 제목은 손글씨", status: "agreed" },
  d2: { type: "decision", title: "현수막은 인쇄소에 맡김", body: "현수막 인쇄는 학교 앞 인쇄소", status: "proposed" },
  a1: { type: "action", title: "포스터 시안 만들기", body: "발표 포스터 시안 두 개" },
  ...Object.fromEntries(
    Array.from({ length: 8 }, (_, i) => [`f${i}`, { type: "decision", title: `발표 포스터 세부 ${i}`, body: `포스터 발표 자리 배치 ${i}번`, status: "agreed" }]),
  ),
};

function fakeMeeting(opts: { records?: Record<string, N>; facts?: Record<string, string>; utts?: string[] } = {}): Meeting {
  const nodes = new Map(Object.entries(opts.records ?? RECORDS).map(([id, n]) => [id, { id, status: "proposed", ...n }]));
  const facts = new Map(Object.entries(opts.facts ?? {}).map(([id, text]) => [id, { id, text }]));
  const utts = (opts.utts ?? []).map((text, i) => ({ id: i + 1, t0: i, t1: i + 1, text, speaker: "가람" }));
  return { ctx: { nodes, facts }, participants: ["가람", "나래"], cands: [], utts, roles: { feedback: true }, health: { state: "ok" } } as unknown as Meeting;
}
const ids = (xs: { id: string }[]) => xs.map((x) => x.id);

describe("contentWords: 기록과 말이 같이 쓰는 내용 낱말", () => {
  it("참석자 이름·말버릇·조사 토막·서술어 꼴·숫자는 낱말로 안 친다", () => {
    const w = contentWords("가람이 그냥 드론으로 찍자고 했던 영상, 3주 걸린다 으로", ["가람"]);
    expect(w.has("드론")).toBe(true);
    expect(w.has("영상")).toBe(true);
    for (const x of ["가람이", "그냥", "찍자고", "했던", "걸린다", "으로", "3"]) expect(w.has(x)).toBe(false);
  });
});

describe("feedbackTargets: 드문 낱말로 걱정 기록을 찾는다", () => {
  const card = { text: "촬영: 드론으로 찍는다", quotes: ["축제 영상은 드론으로 찍어요.", "좋아요, 그렇게 해요."] };

  it("결정과 겹침 비율은 낮아도(0.25 밑) 드문 낱말(드론)을 같이 쓰는 걱정 기록은 대상이 된다", () => {
    const m = fakeMeeting();
    const c1 = RECORDS.c1;
    expect(overlap(card.text, `${c1.title} — ${c1.body}`)).toBeLessThan(0.25); // 예전 규칙만으론 0개였다
    expect(ids(feedbackTargets(m, card.text, false, 9, card.quotes))).toEqual(["c1"]);
  });

  it("카드가 따온 말(quotes)이 없어도 카드 글의 드문 낱말로 찾는다", () => {
    expect(ids(feedbackTargets(fakeMeeting(), card.text))).toEqual(["c1"]);
  });

  it("드문 낱말 길을 끄면(rareWords false, watch가 id를 안 댄 역할 길) 예전처럼 겹침 비율로만 찾는다", () => {
    expect(ids(feedbackTargets(fakeMeeting(), card.text, false, 9, card.quotes, false))).toEqual([]);
  });

  it("같은 드문 낱말이 결정·자료 사실에만 있으면 드문 낱말로는 안 찾는다 (의견·질문만)", () => {
    const records = { ...RECORDS, c1: { type: "decision", title: "드론 촬영은 허가 절차가 길다", body: "항공 허가 3주", status: "proposed" } };
    expect(ids(feedbackTargets(fakeMeeting({ records }), card.text, false, 9, card.quotes))).toEqual([]);
    const rest = Object.fromEntries(Object.entries(RECORDS).filter(([id]) => id !== "c1"));
    expect(ids(feedbackTargets(fakeMeeting({ records: rest, facts: { "doc#1": "드론 비행은 허가가 필요하다" } }), card.text, false, 9, card.quotes))).toEqual([]);
  });

  it("흔한 낱말(포스터·발표, 기록 여럿에 나옴)만 같으면 대상이 아니다", () => {
    const text = "포스터: 복도 게시판에 붙임";
    expect(overlap(text, `${RECORDS.c2.title} — ${RECORDS.c2.body}`)).toBeLessThan(0.25);
    expect(ids(feedbackTargets(fakeMeeting(), text, false, 9, ["포스터는 복도 게시판에 붙이죠.", "네 좋아요."]))).toEqual([]);
  });

  it("참석자 이름이나 말버릇만 같으면 대상이 아니다", () => {
    expect(ids(feedbackTargets(fakeMeeting(), "간식: 과자로", false, 9, ["가람이 그냥 과자 사 오죠.", "그래요."]))).toEqual([]);
  });

  it("방금(3마디 안) 어긋남으로 짚은 기록은 빼고, 합의된 결정은 바꾸는 결정일 때만 겹침 비율로 본다", () => {
    const m = fakeMeeting();
    m.cands.push({ kind: "conflict", state: "shown", nodeIds: ["c1"], factIds: [], uttId: 8 } as never);
    expect(ids(feedbackTargets(m, card.text, false, 9, card.quotes))).toEqual([]);
    expect(ids(feedbackTargets(fakeMeeting(), "포스터는 손글씨로 발표 포스터 제목은 손글씨", false))).not.toContain("d1");
    expect(ids(feedbackTargets(fakeMeeting(), "포스터는 손글씨로 발표 포스터 제목은 손글씨", true))).toContain("d1");
  });
});

describe("feedbackWindow: 합의 카드 길의 시간 문 (오래 논의했나, 반론 말꼴이 나왔나)", () => {
  const card = (quotes: string[]): Card => ({ cardId: "k1", title: "촬영: 드론", to: "드론으로 찍는다", evidence: quotes.map((quote) => ({ quote }) as never) });
  const at = (m: Meeting) => m.utts[m.utts.length - 1];

  it("제안부터 동의까지 3마디 안, 반론 말 없음 → 지난다 (대상은 드문 낱말 기록)", () => {
    const m = fakeMeeting({ utts: ["점심은 뭐 먹죠?", "축제 영상은 드론으로 찍어요.", "좋아요, 그렇게 해요."] });
    expect(feedbackWindow(m, card(["축제 영상은 드론으로 찍어요.", "좋아요, 그렇게 해요."]), at(m))).toEqual({ debated: false, objection: false });
  });

  it("카드가 동의 줄만 따왔어도 동의 앞 두 마디 안의 반론 말은 본다 (제안, 걱정, 답, 동의)", () => {
    const m = fakeMeeting({ utts: ["축제 영상은 드론으로 찍어요.", "근데 그거 허가 받을 수 있어요?", "될 거예요.", "좋아요, 그렇게 해요."] });
    expect(feedbackWindow(m, card(["좋아요, 그렇게 해요."]), at(m))).toEqual({ debated: false, objection: true });
  });

  it("바로 앞 다른 안건의 걱정 말(동의 세 마디 앞)은 이 결정 몫이 아니다", () => {
    const m = fakeMeeting({ utts: ["점심은 김밥, 근데 늦으면 걱정이네요.", "좋아요.", "축제 영상은 드론으로 찍어요.", "좋아요, 그렇게 해요."] });
    expect(feedbackWindow(m, card(["축제 영상은 드론으로 찍어요.", "좋아요, 그렇게 해요."]), at(m))).toEqual({ debated: false, objection: false });
    expect(feedbackWindow(m, card(["좋아요, 그렇게 해요."]), at(m))).toEqual({ debated: false, objection: false });
  });

  it("따온 첫 말이 동의보다 세 마디 넘게 앞이면 오래 논의한 것", () => {
    const m = fakeMeeting({ utts: ["축제 영상은 드론으로 찍어요.", "흠.", "음.", "그러게요.", "좋아요, 그렇게 해요."] });
    expect(feedbackWindow(m, card(["축제 영상은 드론으로 찍어요.", "좋아요, 그렇게 해요."]), at(m)).debated).toBe(true);
  });
});
