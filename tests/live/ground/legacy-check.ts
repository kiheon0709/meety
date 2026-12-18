// 승격 전 brain2/check.ts를 글자 그대로 옮겨 둔 것 (커밋 8e2a24f9). grounding.test.ts가 새 check.ts와 임의 후보에서 결과가 같은지 견준다.
// 제품 코드가 아니다. 고치지 않는다.
// 내보내기 전 검사 (코드). 통과 못 한 말은 나가지 않는다. 설계: docs/replan/A-harness-models-memory.md 2-2
//  - 근거 id: 적은 발언 id, 기억 id가 실제로 있나
//  - 인용: 어긋남과 리서치는 기억 근거가 꼭 있고, memory_quote가 그 기억 원문에 글자 그대로 있나
//  - 숫자: 말에 나온 숫자가 근거(인용한 기억, 이 회의에서 나온 말)에 있나
//  - "없다": "기록에 없다" 꼴은 기억을 찾아 하나도 안 나올 때만
import { contained, type Memory } from "../../../src/lib/live/brain2/memory";
import type { Candidate, Turn } from "../../../src/lib/live/brain2/types";

const NONE = /(기록|자료|회의록|문서)(에|엔|에는|상으로는|상)?\s*(는\s*)?(없|안 나와|나와 있지 않|찾을 수 없|확인되지 않)/;
const NEED_MEM = new Set(["conflict", "research"]);
const CALL = /미티|미띠|밋티/;

// 숫자 꼴: 10만, 3/22, 2019, 20%. 한 자리 숫자는 말투("1차", "2번")에 흔해 두 자리 이상만 본다
const numbers = (s: string) => [...s.matchAll(/\d[\d,./:]*\d|\d{2,}/g)].map((m) => m[0].replace(/,/g, "")).filter((x) => x.replace(/\D/g, "").length >= 2);

export function legacyCheck(c: Candidate, turns: Turn[], mem: Memory): string[] {
  const why: string[] = [];
  const turnIds = new Set(turns.map((t) => t.id));
  const badTurn = c.evidence_turns.filter((t) => !turnIds.has(t));
  const badMem = c.evidence_mem.filter((m) => !mem.get(m));
  if (badTurn.length || badMem.length) why.push(`없는 근거 id ${[...badTurn, ...badMem].join(",")}`);
  if (c.kind !== "other" && c.kind !== "suggest" && !c.evidence_turns.some((t) => turnIds.has(t))) why.push("발언 근거 없음");
  const cited = c.evidence_mem.map((m) => mem.get(m)).filter((m) => !!m);
  if (NEED_MEM.has(c.kind)) {
    if (!cited.length) why.push("기억 근거 없음");
    else {
      const src = cited.map((m) => m.text).join(" ");
      const q = c.memory_quote ?? "";
      if (!q || contained(q, src) < 0.85 || numbers(q).some((n) => !src.replace(/,/g, "").includes(n))) why.push("인용이 원문에 없음");
    }
  }
  // 숫자의 근거: 인용한 기억과 이 회의에서 지금까지 나온 말 (받아쓰기 원문)
  const pool = [...cited.map((m) => m.text), ...turns.map((t) => t.text)].join(" ").replace(/,/g, "");
  const miss = numbers(c.text).filter((n) => !pool.includes(n));
  if (miss.length) why.push(`근거에 없는 숫자 ${miss.join(",")}`);
  // 부름 답은 누가 미티를 불렀을 때만 (부름은 규칙)
  if (c.kind === "answer" && !turns.filter((t) => c.evidence_turns.includes(t.id)).concat(turns.slice(-3)).some((t) => CALL.test(t.text))) why.push("부르지 않았는데 대답");
  if (NONE.test(c.text) && mem.search(c.claim || c.text, 3).length) why.push("없다고 했는데 찾으면 나옴");
  return why;
}
