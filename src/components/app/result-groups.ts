// 회의 뒤 정리 화면에서 이 회의 변경(할 일 뺀 것)을 나눈다. 정한 것은 팀이 실제로 정한 결정만이다.
// 11/14 맥미니 시험: 결론 안 난 안건과 물음이 "정한 것 · 확정"으로 찍혔다 (안건, 의견, 사실까지 모두 정한 것으로 셌다)
import type { ResultChange } from "@/lib/client-api";

export function groupResult(items: ResultChange[]) {
  const decided = items.filter((c) => c.node.type === "decision" && c.node.status !== "proposed");
  return {
    changed: decided.filter((c) => c.op !== "add"), // 바뀐 결정 (전과 후)
    added: decided.filter((c) => c.op === "add"), // 새로 정한 것
    // 아직 안 정한 것: 열린 안건과 한 사람이 낸 제안
    open: items.filter((c) => (c.node.type === "question" && c.node.status === "open") || (c.node.type === "decision" && c.node.status === "proposed")),
    // 나온 의견과 알게 된 것
    opinions: items.filter((c) => c.node.type === "claim" || c.node.type === "fact" || c.node.type === "assumption"),
  };
}
