// 내보내기 전 검사 (코드). 통과 못 한 말은 나가지 않는다. 설계: docs/replan/A-harness-models-memory.md 2-2
// 검사 자체는 제품 모듈 src/lib/live/grounding.ts가 한다 (target.md 11절 T3-ground-0). 여기는 안 2 후보를 그 입력으로 옮기고
// 판정을 옛 글로 되돌리는 얇은 부르개다. 옛 결과를 그대로 내도록 grounding의 brain2 맞춤(compat)을 쓴다.
//  - 근거 id: 적은 발언 id, 기억 id가 실제로 있나
//  - 인용: 어긋남과 리서치는 기억 근거가 꼭 있고, memory_quote가 그 기억 원문에 글자 그대로 있나
//  - 숫자: 말에 나온 숫자가 근거(인용한 기억, 이 회의에서 나온 말)에 있나
//  - "없다": "기록에 없다" 꼴은 기억을 찾아 하나도 안 나올 때만. 찾기는 여기서 하고 그 결과를 구조화된 칸으로 넘긴다
//  - 부름: 부름 답은 누가 미티를 불렀을 때만. 이것은 근거 검사가 아니라 안 2의 부름 규칙이라 여기 남긴다 (제품에서는 입구가 정한다)
//  - 검사가 안에서 깨지면 막는다 (CHECK_BROKEN). 옛 코드는 그때 던졌고, ground()는 못 본 것으로 삼켜 통과로 읽혔다. 그래서 삼키지 않는 groundStrict를 부른다
import { groundStrict, OLD_NONE, type GroundFailure, type GroundInput, type GroundVerdict } from "../grounding";
import type { Memory } from "./memory";
import type { Candidate, Turn } from "./types";

const CALL = /미티|미띠|밋티/;
// 검사가 안에서 깨졌을 때의 까닭. 이 글이 있으면 그 말은 나가지 않는다
export const CHECK_BROKEN = "검사 오류";

// 판정 까닭을 옛 글로. 인용 갈래 셋은 옛 판에서 한 줄이었다
function legacyText(f: GroundFailure): string | undefined {
  switch (f.code) {
    case "unknown_id":
      return `없는 근거 id ${(f.items ?? []).join(",")}`;
    case "no_utterance":
      return "발언 근거 없음";
    case "no_memory":
      return "기억 근거 없음";
    case "quote_missing":
    case "quote_not_in_source":
    case "quote_number":
      return "인용이 원문에 없음";
    case "number_not_in_evidence":
      return `근거에 없는 숫자 ${(f.items ?? []).join(",")}`;
    case "none_but_found":
    case "unstructured_none":
      return "없다고 했는데 찾으면 나옴";
    default:
      return undefined; // 출처 등급 갈래는 안 2 기억에 등급이 없어 나오지 않는다
  }
}

export function check(c: Candidate, turns: Turn[], mem: Memory): string[] {
  const none = OLD_NONE.test(c.text) ? { query: c.claim || c.text, hits: mem.search(c.claim || c.text, 3).length } : undefined;
  const input: GroundInput = {
    kind: c.kind,
    sentences: [c.text],
    evidence: { utterances: c.evidence_turns, memory: c.evidence_mem },
    ...(c.memory_quote !== undefined ? { quote: c.memory_quote } : {}),
    ...(none ? { none } : {}),
    utterances: turns.map((t) => ({ id: t.id, text: t.text })),
    memory: mem.items.map((m) => ({ id: m.id, text: m.text, grade: "material" as const })),
    compat: "brain2",
  };
  let v: GroundVerdict;
  try {
    v = groundStrict(input);
  } catch {
    return [CHECK_BROKEN]; // 검사가 깨지면 막는다 (통과로 읽지 않는다)
  }
  const why: string[] = [];
  const called = () => turns.filter((t) => c.evidence_turns.includes(t.id)).concat(turns.slice(-3)).some((t) => CALL.test(t.text));
  let callChecked = false;
  const callRule = () => {
    callChecked = true;
    if (c.kind === "answer" && !called()) why.push("부르지 않았는데 대답");
  };
  for (const f of v.reasons) {
    if (f.code === "none_but_found" || f.code === "unstructured_none") callRule();
    const t = legacyText(f);
    if (t && !why.includes(t)) why.push(t);
  }
  if (!callChecked) callRule();
  return why;
}
