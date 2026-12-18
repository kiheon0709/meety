// 안 2 오프라인 판(src/lib/live/brain2)의 코드 조각: 발언 묶기, 검사기, 반사층 문. 모델은 가짜
import { describe, expect, it } from "vitest";
import { check } from "@/lib/live/brain2/check";
import { groupTurns, Memory, memoryOf } from "@/lib/live/brain2/memory";
import { reflex } from "@/lib/live/brain2/reflex";
import { think, type Llm } from "@/lib/live/brain2/run";
import { DEFAULT_CFG, type Candidate, type Fin } from "@/lib/live/brain2/types";

const ctx = {
  prior: [{ title: "2차 모임", held_at: "2019-03-05", minutes: "- 결정: 총예산은 50만원으로 잡는다.\n- 정기 모임은 화요일." }],
  docs: [{ name: "안내.md", body: "# 기본\n- 조당 운용 금액: 최대 100만원\n- 매수 확정 기한: 3/22" }],
};
const fins: Fin[] = [
  { t0: 0, t1: 3, text: "예산은 얼마로 할까요?", speaker: "A" },
  { t0: 3.5, t1: 6, text: "음 그냥", speaker: "A" },
  { t0: 7, t1: 10, text: "100만원으로 하죠.", speaker: "B" },
  { t0: 30, t1: 34, text: "좋아요 그럼 그렇게 해요.", speaker: "A" },
];

describe("brain2 발언 묶기", () => {
  it("같은 화자가 1.5초 안에 이어 말하면 한 발언", () => {
    const { closed } = groupTurns(fins, 40, 1.5);
    expect(closed.map((t) => t.speaker)).toEqual(["A", "B", "A"]);
    expect(closed[0].text).toBe("예산은 얼마로 할까요? 음 그냥");
  });
  it("마지막 발언은 틈이 지나야 닫힌다", () => {
    expect(groupTurns(fins, 10.5, 1.5).closed.length).toBe(1);
    expect(groupTurns(fins, 12, 1.5).closed.length).toBe(2);
  });
  it("혼자 길게 말하면 maxLen에서 끊고, 부름이 오면 열린 발언도 닫는다", () => {
    const solo: Fin[] = Array.from({ length: 12 }, (_, i) => ({ t0: i * 5, t1: i * 5 + 4.5, text: i === 4 ? "미티야, 비슷한 서비스 뭐 있었지?" : "음 그러니까", speaker: "A" }));
    expect(groupTurns(solo, 60, 1.5).closed.length).toBe(0);
    expect(groupTurns(solo, 60, 1.5, 20).closed.length).toBeGreaterThanOrEqual(2);
    const at = groupTurns(solo, 24.6, 1.5, Infinity, true).closed;
    expect(at[at.length - 1].text).toContain("미티야");
  });
  it("틈 0이면 마디마다", () => {
    expect(groupTurns(fins, 40, 0).closed.length).toBe(4);
  });
});

describe("brain2 검사기", () => {
  const mem = new Memory(memoryOf(ctx));
  const turns = groupTurns(fins, 40, 1.5).closed;
  const base: Candidate = { kind: "conflict", claim: "예산이 지난 결정과 다름", text: "지난 모임에서 총예산은 50만원으로 정했어요.", evidence_turns: ["T2"], evidence_mem: ["D1"], memory_quote: "총예산은 50만원으로 잡는다", relevance: 5, urgency: 4, novelty: 4 };
  it("근거와 인용과 숫자가 맞으면 통과", () => {
    expect(check(base, turns, mem)).toEqual([]);
  });
  it("인용이 원문에 없으면 막음", () => {
    expect(check({ ...base, memory_quote: "총예산은 80만원으로 잡는다" }, turns, mem)).toContain("인용이 원문에 없음");
  });
  it("근거에 없는 숫자는 막음", () => {
    expect(check({ ...base, text: "지난 모임에서 총예산은 70만원으로 정했어요." }, turns, mem).join()).toMatch(/숫자 70/);
  });
  it("없는 id와 기억 근거 없는 어긋남은 막음", () => {
    const w = check({ ...base, evidence_mem: ["D9"] }, turns, mem);
    expect(w.join()).toMatch(/없는 근거 id D9/);
    expect(w).toContain("기억 근거 없음");
  });
  it("기록에 없다는 말은 찾아서 나오면 막음", () => {
    expect(check({ ...base, kind: "suggest", text: "예산 이야기는 기록에 없어요.", claim: "예산" }, turns, mem)).toContain("없다고 했는데 찾으면 나옴");
  });
});

describe("brain2 반사층", () => {
  const llm: Llm = async (what) =>
    what === "think"
      ? { text: JSON.stringify({ state: { agenda: "예산", phase: "토론" }, candidates: [{ kind: "conflict", claim: "예산이 지난 결정과 다름", text: "지난 모임에서 총예산은 50만원으로 정했어요.", evidence_turns: ["T2"], evidence_mem: ["D1"], memory_quote: "총예산은 50만원으로 잡는다", relevance: 5, urgency: 5, novelty: 4 }] }), cost: 0.001, ms: 500, model: "fake", input: 10, output: 10 }
      : { text: '{"ok": true, "why": "맞음", "text": "지난 모임에서 총예산을 50만원으로 정했어요. 바꿀까요?"}', cost: 0.002, ms: 800, model: "fake", input: 10, output: 10 };
  it("사람이 말하는 중에는 소리를 내지 않고, 틈이 나면 낸다", async () => {
    const tr = await think({ id: "x", title: "t", kind: "k", participants: ["A", "B"], real: false, seconds: 40, fins, mem: memoryOf(ctx) }, llm, DEFAULT_CFG);
    const { outputs } = reflex(tr, fins, ["A", "B"], DEFAULT_CFG);
    expect(outputs.length).toBe(1);
    const o = outputs[0];
    expect(fins.some((f) => f.t0 <= o.t && o.t < f.t1)).toBe(false);
    expect(o.kind).toBe("conflict");
    expect(o.text).toContain("바꿀까요");
  });
  it("참을 단계(발표)에서는 내지 않는다", async () => {
    const hold: Llm = async (w, s, u) => {
      const r = await llm(w, s, u);
      return w === "think" ? { ...r, text: r.text.replace('"토론"', '"발표"') } : r;
    };
    const tr = await think({ id: "x", title: "t", kind: "k", participants: ["A", "B"], real: false, seconds: 40, fins, mem: memoryOf(ctx) }, hold, DEFAULT_CFG);
    expect(reflex(tr, fins, ["A", "B"], DEFAULT_CFG).outputs.length).toBe(0);
    expect(reflex(tr, fins, ["A", "B"], { ...DEFAULT_CFG, gate: false }).outputs.length).toBe(1);
  });
});
