// 근거 검사 (src/lib/live/grounding.ts, docs/pipeline/target.md 9절 두 줄, 6절 출처 등급, 11절 T3-ground-0) 시험.
// 모델은 부르지 않는다. 글은 이 시험에서 지어낸 것이다 (대본과 회의 받아쓰기 글을 옮기지 않았다).
// (가) 근거 id (나) 인용 85% (다) 숫자와 한글 수 (라) 구조화된 "없다" (마) 출처 등급, 그리고 역할 표, 못 본 칸, 던지지 않음,
// brain2/check.ts가 옛 결과를 그대로 내는지 (옮겨 둔 옛 코드와 임의 후보에서 견줌).
//
// 돌연변이 목록 (어떤 시험이 어떤 고장을 잡나). 손으로 고장 내어 아래 시험이 떨어지는 것을 보았다 (보고에 결과를 적었다)
//   G1  QUOTE_MIN 0.85를 0.5로                                  → "(나) 인용이 85%에 못 미치면 실패"
//   G2  없는 id 검사를 뺌                                       → "(가) 없는 발언 id와 기억 id"
//   G3  target 판에서도 옛 숫자 꼴(legacyNumbers)로 봄            → "(다) 한글 수가 근거의 숫자와 맞으면 통과", "(다) 정규화 표"
//   G4  고유어 1(한, 하나)을 수로 잡음                          → "(다) 수가 아닌 말은 안 잡는다"
//   G5  한자어 한 글자 수를 아무 세는 말 앞에서나 잡음           → "(다) 수가 아닌 말은 안 잡는다"
//   G6  구조화된 "없다"를 찾기 결과와 상관없이 통과              → "(라) 찾기가 비지 않았으면 none_but_found"
//   G7  target 판의 알아보기를 옛 정규식만으로                   → "(라) 확인된 게 없어요"
//   G8  바깥 글에만 선 것을 표시하지 않음                        → "(마) 바깥 글에만 선 말"
//   G9  미티 자신의 말을 근거로 셈                               → "(마) 미티 자신의 말과 일꾼 보고는 근거가 못 된다"
//   G10 제안·추천에도 발언 근거를 요구                           → "역할 표: 줄마다 선언한 규칙대로 돈다"
//   G11 들고 오지 않은 인용을 빠뜨린 것(실패)으로 셈              → "못 본 칸: 인용과 원문"
//   G12 원문이 없는 근거의 숫자를 실패로 셈                      → "못 본 칸: 인용과 원문"
//   G13 확정 항목 규칙을 뒤집음                                  → "(마) 어긋남은 확정 항목이 있어야"
//   G14 깨진 입력에 던짐                                          → "던지지 않는다 (임의 입력 5000개)"
//   G15 check.ts가 부름 규칙 순서나 옛 글을 바꿈, 또는 compat를 뺌 → "brain2/check.ts: 옛 코드와 임의 후보 3000개에서 같다"
//   G16 checkQuote의 "원문을 안 든 근거에 견준 인용은 못 본 칸" 갈래를 뺌 → "못 본 칸: 인용을 원문 없는 근거에 견주면 source_text"
//   G17 check.ts가 검사의 안쪽 오류를 통과로 읽음 (ground로 되돌림)  → "brain2/check.ts: 검사가 안에서 깨지면 막는다"
//   G18 찾기 길(notCarried search)의 "없다"를 실패로 셈 / 찾기 없는 길도 못 본 칸으로 셈 / 옛 맞춤에도 못 본 칸 → "(라) 찾기 결과를 안 든 찾기 길"
//   G19 미리 뽑은 수(numbers)를 안 쓰고 글에서 다시 뽑음 / 깨진 수에 던짐 → "(다) 미리 뽑은 수"
import { describe, expect, it } from "vitest";
import { GROUND_FIELDS, GROUND_REASONS, GROUND_RULES, NONE_SENTENCE, OLD_NONE, QUOTE_MIN, ROLE_RULES, contained, ground, groundStrict, koreanNumbers, legacyNumbers, type GroundInput, type GroundKind } from "../../src/lib/live/grounding";
import { CHECK_BROKEN, check } from "../../src/lib/live/brain2/check";
import { groupTurns, Memory, memoryOf } from "../../src/lib/live/brain2/memory";
import { KINDS, type Candidate, type Fin } from "../../src/lib/live/brain2/types";
import { legacyCheck } from "./ground/legacy-check";
import { makeRng } from "./floor/rng";

const SEVEN = ["conflict", "owner_gap", "research", "feedback", "structure", "quiet_member", "suggest"] as const;

// 지어낸 회의: 발언 셋, 기억 셋 (확정 결정, 합의 전 제안, 자료)
const base = (over: Partial<GroundInput> = {}): GroundInput => ({
  kind: "conflict",
  sentences: ["지난번에 공용 예산은 40만원으로 정했어요."],
  evidence: { utterances: ["u2"], memory: ["n1"] },
  quote: "공용 예산은 40만원으로 한다",
  utterances: [
    { id: "u1", text: "장소부터 이야기해 봐요." },
    { id: "u2", text: "예산은 60만원으로 늘리죠." },
    { id: "u3", text: "참가자는 12명 정도예요." },
  ],
  memory: [
    { id: "n1", text: "공용 예산은 40만원으로 한다", grade: "material", confirmed: true },
    { id: "n2", text: "장소는 학교 근처로 하자는 의견", grade: "material", confirmed: false },
    { id: "f1", text: "대관료는 하루 15만원", grade: "material", confirmed: true },
  ],
  ...over,
});
const codes = (i: GroundInput) => ground(i).reasons.map((r) => r.code);

describe("(가) 근거 id", () => {
  it("모두 있으면 지나간다", () => {
    const v = ground(base());
    expect(v.reasons).toEqual([]);
    expect(v.status).toBe("pass");
    expect(v.rules.ids).toBe("pass");
  });
  it("없는 발언 id와 기억 id", () => {
    const v = ground(base({ evidence: { utterances: ["u9", "u2"], memory: ["n1", "x7"] } }));
    expect(v.reasons[0]).toEqual({ code: "unknown_id", items: ["u9", "x7"] });
    expect(v.rules.ids).toBe("fail");
    expect(v.evidence).toContainEqual({ id: "u9", grade: null });
  });
});

describe("(나) 인용", () => {
  it("인용이 원문에 85% 넘게 들어 있으면 통과", () => {
    expect(contained("공용 예산은 40만원으로", "공용 예산은 40만원으로 한다")).toBe(1);
    expect(codes(base({ quote: "공용 예산은 40만원으로" }))).toEqual([]);
  });
  it("인용이 85%에 못 미치면 실패", () => {
    // 글자 2개 묶음 가운데 약 70%만 원문에 있다
    const q = "공용 예산은 40만원으로 하고 남은 건 돌려준다";
    const c = contained(q, "공용 예산은 40만원으로 한다");
    expect(c).toBeLessThan(QUOTE_MIN);
    expect(c).toBeGreaterThan(0.5);
    expect(codes(base({ quote: q, sentences: ["공용 예산 이야기예요."] }))).toEqual(["quote_not_in_source"]);
  });
  it("인용 속 숫자가 원문과 다르면 실패 (글자는 거의 같아도)", () => {
    expect(codes(base({ quote: "공용 예산은 50만원으로 한다", sentences: ["공용 예산 이야기예요."] }))).toContain("quote_number");
  });
  it("인용이 꼭 있어야 하는 역할(어긋남, 리서치)에 인용이 없으면 실패", () => {
    expect(codes(base({ quote: undefined }))).toEqual(["quote_missing"]);
    expect(codes(base({ kind: "research", quote: "" }))).toEqual(["quote_missing"]);
    expect(codes(base({ kind: "owner_gap", quote: undefined, sentences: ["누가 맡을까요?"] }))).toEqual([]);
  });
});

describe("(다) 숫자와 한글 수", () => {
  // 정규화 표: 말 → 잡히는 값
  const TABLE: [string, (number | string)[]][] = [
    ["열두 명이 와요", [12]],
    ["삼십만 원이 들어요", [300000]],
    ["3만", [30000]],
    ["2천5백", [2500]],
    ["반으로 줄여요", [0.5]],
    ["절반은 남겨요", [0.5]],
    ["두 배로 늘려요", [2]],
    ["1억 2천만 원", [120000000]],
    ["3.5억", [350000000]],
    ["20%", [20]],
    ["1,000원", [1000]],
    ["스무 살", [20]],
    ["이십 명", [20]],
    ["삼 년", [3]],
    ["3명", [3]],
    ["3/22까지", ["3/22"]],
    ["2019.03.05", ["2019/3/5"]],
    ["10:30에", ["10:30"]],
    ["3월 22일", ["3/22", 3, 22]],
  ];
  for (const [s, want] of TABLE) {
    it(`정규화 표: ${s}`, () => {
      expect(koreanNumbers(s).map((n) => n.value ?? n.date)).toEqual(want);
    });
  }
  // 수가 아닌 말 (안 잡혀야 한다)
  const NOT = ["일부만 봐요", "이번에는", "한번 해 봐요", "한 번 더", "하나도 없어요", "한 가지 더 말하면", "한 사람이 맡아요", "반대합니다", "반도체 이야기", "천천히", "이상하네요", "일단 가요", "만약에", "열심히", "네, 좋아요", "네 시작할게요", "이 분이 맡아요", "세 번째 안", "2번째 안", "1차 회의", "n12에서", "#52 줄", "오늘", "구조를 봐요", "사람이 많아요", "이미 했어요"];
  for (const s of NOT) {
    it(`수가 아닌 말은 안 잡는다: ${s}`, () => {
      expect(koreanNumbers(s)).toEqual([]);
    });
  }
  it("한글 수가 근거의 숫자와 맞으면 통과 (열두 명 = 12명, 십오만 원 = 15만원)", () => {
    expect(codes(base({ kind: "owner_gap", quote: undefined, sentences: ["열두 명 기준으로 누가 예약할까요?"] }))).toEqual([]);
    expect(codes(base({ sentences: ["대관료가 십오만 원이라 40만원 안에서 돼요."], evidence: { utterances: ["u2"], memory: ["n1", "f1"] } }))).toEqual([]);
  });
  it("근거에 없는 수는 실패하고 말에 적힌 그대로 낸다", () => {
    const v = ground(base({ sentences: ["예산은 삼십만 원이었어요. 두 배로 잡아요."] }));
    expect(v.reasons).toEqual([{ code: "number_not_in_evidence", items: ["삼십만", "두"] }]);
  });
  it("미티 자신의 말에 나온 수는 근거가 아니다", () => {
    const v = ground(base({ kind: "owner_gap", quote: undefined, sentences: ["일곱 명이 맡을 수 있어요."], utterances: [...base().utterances, { id: "u4", text: "일곱 명이요", grade: "self" }] }));
    expect(v.reasons.map((r) => r.code)).toEqual(["number_not_in_evidence"]);
  });
  it("미리 뽑은 수: 발언에 numbers가 있으면 글에서 다시 뽑지 않고 그것을 쓴다, 깨진 값은 건너뛴다", () => {
    const say = { kind: "owner_gap", quote: undefined, sentences: ["12명 기준으로 누가 맡을까요?"] };
    // 글에는 12명이 있지만 미리 뽑은 수가 비었으면 근거가 없다 (numbers를 읽는다는 증거)
    const empty = base({ ...say, utterances: base().utterances.map((u) => ({ ...u, numbers: [] })) });
    expect(codes(empty)).toEqual(["number_not_in_evidence"]);
    // 미리 뽑은 수가 글에서 뽑은 것과 같으면 판정도 같다
    const same = base({ ...say, utterances: base().utterances.map((u) => ({ ...u, numbers: koreanNumbers(u.text) })) });
    expect(ground(same)).toEqual(ground(base(say)));
    const junk = base({ ...say, utterances: base().utterances.map((u) => ({ ...u, numbers: [null, 3, { value: 12, at: 0, raw: "12" }] as never })) });
    expect(codes(junk)).toEqual([]);
  });
  it("옛 꼴은 두 자리 넘는 숫자만 본다 (brain2 그대로)", () => {
    expect(legacyNumbers("3명이 10만원씩, 3/22까지 1차")).toEqual(["10", "3/22"]);
  });
});

describe("(라) 구조화된 \"없다\"", () => {
  it("기록된 찾기가 비었으면 통과", () => {
    expect(codes(base({ kind: "suggest", sentences: ["찾아봤는데 기록에 없어요."], none: { query: "장소", hits: 0 } }))).toEqual([]);
  });
  it("찾기가 비지 않았으면 none_but_found", () => {
    expect(codes(base({ kind: "suggest", sentences: ["찾아봤는데 기록에 없어요."], none: { query: "장소", hits: 2 } }))).toEqual(["none_but_found"]);
  });
  it("구조화된 칸 없이 문장으로 말하면 unstructured_none (문장 꼴로 판정하지 않는다)", () => {
    expect(codes(base({ kind: "suggest", sentences: ["기록에는 없네요."] }))).toEqual(["unstructured_none"]);
  });
  it("찾기 결과를 안 든 찾기 길(notCarried에 search)의 없다는 실패가 아니라 못 본 칸 search, 찾기 없는 길은 그대로 실패", () => {
    const v = ground(base({ kind: "research", quote: undefined, notCarried: ["quote", "search"], sentences: ["찾아봤는데 기록에는 없네요."] }));
    expect(v.reasons).toEqual([]);
    expect(v.ok).toBe(true);
    expect(v.status).toBe("not_checkable");
    expect(v.notCheckable).toEqual(["quote", "search"]);
    expect(v.rules.none).toBe("not_checkable");
    // 없다고 하지 않으면 search 칸은 못 본 칸이 아니다
    expect(ground(base({ kind: "research", quote: undefined, notCarried: ["quote", "search"], sentences: ["40만원이에요."] })).notCheckable).toEqual(["quote"]);
    // 찾기가 없는 길 (notCarried에 search 없음)
    expect(codes(base({ kind: "suggest", sentences: ["기록에는 없네요."], notCarried: ["quote"] }))).toEqual(["unstructured_none"]);
    // 찾기 결과가 있으면 그것으로 판정한다 (못 본 칸이 아님)
    expect(codes(base({ kind: "suggest", sentences: ["기록에는 없네요."], notCarried: ["search"], none: { query: "x", hits: 1 } }))).toEqual(["none_but_found"]);
    // 옛 맞춤(brain2)은 늘 실패로 본다
    expect(codes(base({ kind: "suggest", sentences: ["기록에는 없네요."], notCarried: ["search"], compat: "brain2" }))).toEqual(["unstructured_none"]);
  });
  it("확인된 게 없어요: 옛 정규식은 놓치고 알아보기는 잡는다", () => {
    const s = "그 부분은 확인된 게 없어요.";
    expect(OLD_NONE.test(s)).toBe(false);
    expect(NONE_SENTENCE.test(s)).toBe(true);
    expect(codes(base({ kind: "suggest", sentences: [s] }))).toEqual(["unstructured_none"]);
  });
  const NONE_SHAPES = ["관련 자료는 따로 없어요.", "찾아봤는데 나온 게 없네요.", "노션에는 없어요.", "그건 찾을 수 없었어요.", "자료가 없어요."];
  for (const s of NONE_SHAPES) it(`알아보는 꼴: ${s}`, () => expect(NONE_SENTENCE.test(s)).toBe(true));
  const NOT_NONE = ["담당이 아직 없네요.", "반대 의견 없으세요?", "문제없어요.", "시간이 없으니 빨리 정해요."];
  for (const s of NOT_NONE) it(`찾기 말이 아니면 안 잡는다: ${s}`, () => expect(NONE_SENTENCE.test(s)).toBe(false));
});

describe("(마) 출처 등급", () => {
  it("근거마다 등급을 판정에 싣는다", () => {
    const v = ground(base({ evidence: { utterances: ["u2"], memory: ["n1", "f1"] }, sentences: ["대관료 15만원이 40만원 안이에요."] }));
    expect(v.evidence).toEqual([
      { id: "u2", grade: "meeting_talk" },
      { id: "n1", grade: "material" },
      { id: "f1", grade: "material" },
    ]);
    expect(v.grades).toEqual(["meeting_talk", "material"]);
  });
  it("바깥 글에만 선 말: 리서치는 표시만, 어긋남은 실패", () => {
    const web = { memory: [{ id: "w1", text: "행사장 평균 대관료는 하루 20만원", grade: "outside" as const }] };
    const r = ground(base({ ...web, kind: "research", evidence: { utterances: ["u2"], memory: ["w1"] }, quote: "평균 대관료는 하루 20만원", sentences: ["평균 대관료는 하루 20만원이래요."] }));
    expect(r.outsideOnly).toBe(true);
    expect(r.ok).toBe(true);
    const c = ground(base({ ...web, kind: "conflict", evidence: { utterances: ["u2"], memory: ["w1"] }, quote: "평균 대관료는 하루 20만원", sentences: ["대관료는 20만원이에요."] }));
    expect(c.reasons.map((x) => x.code)).toContain("outside_only");
    expect(ground(base()).outsideOnly).toBe(false);
  });
  it("미티 자신의 말과 일꾼 보고는 근거가 못 된다", () => {
    const v = ground(base({ kind: "owner_gap", quote: undefined, sentences: ["누가 맡을까요?"], utterances: [{ id: "u2", text: "그건 제가 정리했어요", grade: "self" }], evidence: { utterances: ["u2"], memory: [] } }));
    expect(v.reasons.map((r) => r.code)).toEqual(["self_source", "no_utterance"]);
    const w = ground(base({ memory: [{ id: "n1", text: "공용 예산은 40만원으로 한다", grade: "worker" }] }));
    // 일꾼 보고를 빼면 말 속 40만원도 근거가 없다
    expect(w.reasons.map((r) => r.code)).toEqual(["self_source", "no_memory", "number_not_in_evidence"]);
  });
  it("어긋남은 확정 항목이 있어야: 합의 전 제안만이면 proposal_only, 모르면 못 봄", () => {
    expect(codes(base({ evidence: { utterances: ["u2"], memory: ["n2"] }, quote: "장소는 학교 근처로 하자는 의견", sentences: ["장소는 학교 근처로 하자고 했었어요."] }))).toEqual(["proposal_only"]);
    const unknown = ground(base({ memory: [{ id: "n1", text: "공용 예산은 40만원으로 한다", grade: "material" }] }));
    expect(unknown.ok).toBe(true);
    expect(unknown.status).toBe("not_checkable");
    expect(unknown.notCheckable).toEqual(["memory_grade"]);
    // 피드백은 확정 항목을 요구하지 않는다
    expect(codes(base({ kind: "feedback", evidence: { utterances: ["u2"], memory: ["n2"] }, quote: undefined, sentences: ["장소 걱정이 있었어요."] }))).toEqual([]);
  });
});

describe("못 본 칸: 인용과 원문", () => {
  it("후보가 인용 칸을 아예 안 들고 오면 실패가 아니라 못 본 칸 quote", () => {
    const v = ground(base({ quote: undefined, notCarried: ["quote"] }));
    expect(v.ok).toBe(true);
    expect(v.status).toBe("not_checkable");
    expect(v.notCheckable).toEqual(["quote"]);
    expect(v.rules.quote).toBe("not_checkable");
  });
  it("원문이 없는 근거(웹 제목과 주소만)에서 말의 숫자를 못 찾으면 못 본 칸 source_text", () => {
    const v = ground(base({ kind: "research", memory: [{ id: "w1", grade: "outside" }], evidence: { utterances: ["u2"], memory: ["w1"] }, quote: undefined, notCarried: ["quote"], sentences: ["평균 대관료는 하루 20만원이래요."] }));
    expect(v.ok).toBe(true);
    expect(v.notCheckable).toEqual(["quote", "source_text"]);
    expect(v.rules.numbers).toBe("not_checkable");
  });
  // 인용 갈래: 인용이 원문에 85% 못 미치거나 인용 속 숫자를 못 찾았는데 근거 가운데 원문을 안 든 것이 있으면 실패가 아니라 못 본 칸
  it("못 본 칸: 인용을 원문 없는 근거에 견주면 source_text (실패가 아니다)", () => {
    const web = { id: "w1", grade: "outside" as const };
    const onlyUncarried = ground(base({ kind: "research", memory: [web], evidence: { utterances: ["u2"], memory: ["w1"] }, quote: "평균 대관료는 하루 이십만 원", sentences: ["평균 대관료 이야기예요."] }));
    expect(onlyUncarried.reasons).toEqual([]);
    expect(onlyUncarried.status).toBe("not_checkable");
    expect(onlyUncarried.notCheckable).toEqual(["source_text"]);
    expect(onlyUncarried.rules.quote).toBe("not_checkable");
    // 원문을 든 근거와 안 든 근거가 섞여 있어도: 든 쪽에서 못 찾았으면 안 든 쪽에 있을 수 있어 못 본 칸
    const mixed = ground(base({ kind: "research", memory: [...base().memory, web], evidence: { utterances: ["u2"], memory: ["n2", "w1"] }, quote: "평균 대관료는 하루 이십만 원", sentences: ["평균 대관료 이야기예요."] }));
    expect(mixed.reasons).toEqual([]);
    expect(mixed.notCheckable).toEqual(["source_text"]);
    // 모두 원문을 들었으면 같은 인용이 실패한다 (위 두 판정이 이 갈래에서 나온 것임을 보인다)
    expect(codes(base({ kind: "research", evidence: { utterances: ["u2"], memory: ["n2"] }, quote: "평균 대관료는 하루 이십만 원", sentences: ["평균 대관료 이야기예요."] }))).toEqual(["quote_not_in_source", "quote_number"]);
    // 인용 글은 원문에 있고 숫자만 다를 때도 같다
    const num = ground(base({ kind: "research", memory: [{ id: "n1", text: "공용 예산은 40만원으로 한다", grade: "material" }, web], evidence: { utterances: ["u2"], memory: ["n1", "w1"] }, quote: "공용 예산은 50만원으로 한다", sentences: ["공용 예산 이야기예요."] }));
    expect(num.reasons).toEqual([]);
    expect(num.notCheckable).toEqual(["source_text"]);
  });
  it("원문이 없어도 숫자가 회의 말에 있으면 통과", () => {
    const v = ground(base({ kind: "research", memory: [{ id: "w1", grade: "outside" }], evidence: { utterances: ["u2"], memory: ["w1"] }, quote: undefined, notCarried: ["quote"], sentences: ["12명이면 충분해요."] }));
    expect(v.rules.numbers).toBe("pass");
  });
});

describe("역할 표: 줄마다 선언한 규칙대로 돈다", () => {
  it("일곱 역할이 모두 줄을 가졌다", () => {
    for (const r of SEVEN) expect(ROLE_RULES[r], r).toBeDefined();
  });
  // 근거가 하나도 없는 말: 발언 근거나 기억 근거를 요구하는 줄은 그 까닭으로 실패한다
  for (const kind of [...SEVEN, "answer", "other"] as GroundKind[]) {
    it(`근거 없는 말: ${kind}`, () => {
      const rule = ROLE_RULES[kind];
      const got = codes(base({ kind, evidence: { utterances: [], memory: [] }, quote: undefined, sentences: ["좋아요."] }));
      const want = [...(rule.utterance ? ["no_utterance"] : []), ...(rule.memory ? ["no_memory"] : [])];
      expect(got).toEqual(want);
    });
  }
  it("모르는 이름표는 그 밖(other)으로 본다", () => {
    expect(codes(base({ kind: "zzz", evidence: { utterances: [], memory: [] }, quote: undefined, sentences: ["좋아요."] }))).toEqual([]);
  });
});

describe("던지지 않는다 (임의 입력 5000개)", () => {
  it("깨진 칸, 이상한 글자, 없는 배열에도 판정을 낸다", () => {
    const r = makeRng(20261208);
    const junk = () => r.pick<unknown>([undefined, null, 0, 1.5, NaN, "", "x", "열두 명 3만 반", "\u0000￿\uD800", [], {}, [1, 2], ["u1"], { id: 3 }, () => 1, Symbol("s")]);
    const text = () => Array.from({ length: r.int(0, 30) }, () => r.pick(["열", "두", " ", "명", "3", ",", ".", "만", "반", "기록에", "없", "확인된 게", "​", "😀", "/", ":", "일", "이"])).join("");
    for (let i = 0; i < 5000; i++) {
      const input = {
        kind: r.chance(0.7) ? r.pick([...SEVEN, "answer", "other", "??"]) : junk(),
        sentences: r.chance(0.8) ? Array.from({ length: r.int(0, 3) }, () => (r.chance(0.9) ? text() : junk())) : junk(),
        evidence: r.chance(0.8) ? { utterances: r.chance(0.8) ? [r.pick(["u1", "u2", "zz"]), junk()] : junk(), memory: r.chance(0.8) ? [r.pick(["n1", "f1", "w"])] : junk() } : junk(),
        quote: r.chance(0.5) ? text() : junk(),
        none: r.chance(0.2) ? { query: text(), hits: r.pick<unknown>([0, 1, -1, NaN, "2"]) } : r.chance(0.1) ? junk() : undefined,
        utterances: r.chance(0.8) ? [{ id: "u1", text: text() }, { id: "u2", text: junk(), grade: junk() }, junk()] : junk(),
        memory: r.chance(0.8) ? [{ id: "n1", text: text(), grade: "material", confirmed: junk() }, { id: "f1", grade: junk() }, junk()] : junk(),
        notCarried: r.chance(0.3) ? [r.pick(GROUND_FIELDS), junk()] : junk(),
        compat: r.chance(0.2) ? "brain2" : undefined,
      } as unknown as GroundInput;
      const v = ground(input);
      expect(["pass", "fail", "not_checkable"]).toContain(v.status);
      expect(v.ok).toBe(v.reasons.length === 0);
      for (const f of v.reasons) expect(GROUND_REASONS).toContain(f.code);
      for (const f of v.notCheckable) expect(GROUND_FIELDS).toContain(f);
      expect(Object.keys(v.rules).sort()).toEqual([...GROUND_RULES].sort());
    }
    expect(() => ground(undefined as unknown as GroundInput)).not.toThrow();
    expect(() => koreanNumbers(undefined as unknown as string)).not.toThrow();
  });
});

// ── brain2/check.ts가 옛 결과를 그대로 내는지 ──
describe("brain2/check.ts: 옛 코드와 임의 후보 3000개에서 같다", () => {
  const ctx = {
    prior: [{ title: "지난 모임", held_at: "2026-10-01", minutes: "- 결정: 공용 예산은 40만원으로 한다.\n- 정기 모임은 목요일.\n- 장소는 학교 근처로 하자는 의견" }],
    docs: [{ name: "안내.md", body: "# 기본\n- 대관료: 하루 15만원\n- 신청 마감: 11/20\n- 참가 인원: 열두 명" }],
  };
  const fins: Fin[] = [
    { t0: 0, t1: 3, text: "예산은 얼마로 할까요?", speaker: "A" },
    { t0: 4, t1: 7, text: "60만원으로 늘리죠.", speaker: "B" },
    { t0: 8, t1: 11, text: "미티야 대관료 얼마였지?", speaker: "A" },
    { t0: 12, t1: 15, text: "참가자는 12명 정도예요.", speaker: "C" },
    { t0: 16, t1: 19, text: "장소도 정해야 해요.", speaker: "B" },
    { t0: 20, t1: 23, text: "목요일이 좋겠어요.", speaker: "A" },
  ];
  // 부름(T3)은 마지막 세 발언 밖이라, 부름 답 규칙이 근거 발언에 T3이 있을 때만 지나간다 (부름 규칙과 "없다" 규칙이 같이 걸리는 후보가 나오게)
  const mem = new Memory(memoryOf(ctx));
  const turns = groupTurns(fins, 40, 1.5).closed;
  // 숫자, 한글 수, 옛 "없다" 꼴, 옛 꼴이 놓치는 "없다", 부르는 말을 섞는다 (compat를 빼면 결과가 갈리게)
  const PIECES = ["공용 예산은 40만원", "60만원", "70만원", "열두 명", "삼십만 원", "두 배", "3/22", "11/20", "15만원", "기록에 없어요", "확인된 게 없어요", "자료에는 안 나와요", "미티", "좋아요", "장소는 학교 근처", "1차", "2019년", "반으로"];
  it("같은 후보, 같은 글", () => {
    const r = makeRng(1208);
    let differs = 0;
    let both = 0; // 부름 규칙과 "없다" 규칙이 같이 걸린 후보 (옛 글 순서를 보는 표본)
    for (let i = 0; i < 3000; i++) {
      const text = Array.from({ length: r.int(1, 3) }, () => r.pick(PIECES)).join(" ");
      const c: Candidate = {
        kind: r.pick([...KINDS, "quiet_member"]),
        claim: r.chance(0.5) ? r.pick(PIECES) : "",
        text,
        evidence_turns: Array.from({ length: r.int(0, 2) }, () => r.pick(["T1", "T2", "T3", "T4", "T5", "T6", "T9"])),
        evidence_mem: Array.from({ length: r.int(0, 2) }, () => r.pick(["D1", "D2", "D3", "F1", "F2", "F3", "D9"])),
        ...(r.chance(0.8) ? { memory_quote: r.pick(["공용 예산은 40만원으로 한다", "공용 예산은 50만원으로 한다", "대관료: 하루 15만원", "", "정기 모임은 목요일", "전혀 다른 말"]) } : {}),
        relevance: 3,
        urgency: 3,
        novelty: 3,
      };
      const want = legacyCheck(c, turns, mem);
      const got = check(c, turns, mem);
      if (JSON.stringify(got) !== JSON.stringify(want)) differs++;
      if (want.includes("부르지 않았는데 대답") && want.includes("없다고 했는데 찾으면 나옴")) both++;
      expect(got, JSON.stringify(c)).toEqual(want);
    }
    expect(differs).toBe(0);
    expect(both).toBeGreaterThan(0);
  });
  // 검사가 안에서 깨지면 막는다 (fail closed). 옛 코드는 던졌고, ground()는 못 본 것으로 삼켜 통과(빈 까닭 목록)로 읽혔다
  it("검사가 안에서 깨지면 막는다", () => {
    const broken = (): string[] => {
      const arr = ["T1"];
      Object.defineProperty(arr, 0, {
        get() {
          throw new Error("깨진 근거 목록");
        },
      });
      return arr;
    };
    const c: Candidate = { kind: "research", claim: "", text: "대관료는 15만원이에요", evidence_turns: broken(), evidence_mem: ["F1"], memory_quote: "대관료: 하루 15만원", relevance: 3, urgency: 3, novelty: 3 };
    // 옛 코드는 이 후보에 던졌다
    expect(() => legacyCheck(c, turns, mem)).toThrow();
    // 판정 모듈: ground는 삼키고 못 본 것으로, groundStrict는 던진다
    const input: GroundInput = { kind: c.kind, sentences: [c.text], evidence: { utterances: c.evidence_turns, memory: c.evidence_mem }, utterances: [], memory: [], compat: "brain2" };
    expect(ground(input)).toMatchObject({ ok: true, status: "not_checkable", reasons: [] });
    expect(() => groundStrict(input)).toThrow();
    // check는 던지지 않고 막는 까닭을 낸다
    expect(check(c, turns, mem)).toEqual([CHECK_BROKEN]);
    // 깨지지 않은 같은 후보는 그대로 지나간다 (위 까닭이 다른 데서 오지 않음)
    expect(check({ ...c, evidence_turns: ["T1"] }, turns, mem)).toEqual(legacyCheck({ ...c, evidence_turns: ["T1"] }, turns, mem));
    expect(check({ ...c, evidence_turns: ["T1"] }, turns, mem)).not.toContain(CHECK_BROKEN);
  });
  it("target 판으로 돌리면 갈리는 후보가 이 표본에 있다 (위 시험이 빈말이 아님)", () => {
    const s = "확인된 게 없어요 열두 명";
    expect(OLD_NONE.test(s)).toBe(false);
    const target = ground({ kind: "suggest", sentences: [s], evidence: { utterances: [], memory: [] }, utterances: [], memory: [] });
    const legacy = ground({ kind: "suggest", sentences: [s], evidence: { utterances: [], memory: [] }, utterances: [], memory: [], compat: "brain2" });
    expect(target.reasons.map((x) => x.code)).toEqual(["number_not_in_evidence", "unstructured_none"]);
    expect(legacy.reasons).toEqual([]);
  });
});
