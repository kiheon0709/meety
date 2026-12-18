// 결정 기록 화면의 보기 나누기. 순수 함수라 시험한다.
import type { DecisionNode } from "@/lib/client-api";

export type DecisionView = "now" | "open" | "todo" | "review";
export const VIEWS: { key: DecisionView; label: string }[] = [
  { key: "now", label: "지금 결정" },
  { key: "open", label: "못 정한 것" },
  { key: "todo", label: "할 일" },
  { key: "review", label: "확인 필요" },
];

export const viewOf = (v: unknown): DecisionView => (VIEWS.some((x) => x.key === v) ? (v as DecisionView) : "now");

export function inView(n: DecisionNode, v: DecisionView): boolean {
  if (v === "review") return n.reviewPending;
  if (v === "todo") return n.type === "action";
  if (v === "open") return n.type === "question" && n.status === "open";
  return n.type === "decision" && (n.status === "agreed" || n.status === "proposed");
}

// 주제별로 묶는다. 주제 순서는 처음 나온 순서, 할 일은 열린 것 먼저.
export function byTopic(nodes: DecisionNode[]): { topic: string; items: DecisionNode[] }[] {
  const groups = new Map<string, DecisionNode[]>();
  for (const n of nodes) {
    const k = n.topic || "주제 없음";
    groups.set(k, [...(groups.get(k) ?? []), n]);
  }
  return [...groups].map(([topic, items]) => ({ topic, items: [...items].sort((a, b) => Number(a.status === "done") - Number(b.status === "done")) }));
}
