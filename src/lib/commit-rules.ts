// 정리 모델이 낸 커밋(AgentCommit)을 저장할 꼴(Change)로 바꾸는 규칙. DB와 상관없다.
// SQLite 판(service.ts makeCommitSaver)과 Postgres 판(src/server/post-meeting.ts)이 같이 쓴다.
// - 근거 발화 없음 / HEAD에 없는 노드 / 허용 안 되는 상태 → 버리고 skipped에 이유
// - 게이트(needs_review) 또는 낮은 확신, 합의된 결정을 바꾸는 변경 → 확인 대기
import type { AgentChange, AgentCommit } from "./agent";
import { NODE_STATUSES, type Change, type HeadNode, type NodeFields } from "./types";

export function normalizeNode(n: NodeFields): NodeFields {
  const allowed = NODE_STATUSES[n.type];
  const due = n.type === "action" && n.due && /^\d{4}-\d{2}-\d{2}$/.test(n.due) ? n.due : null;
  return { ...n, status: allowed.includes(n.status) ? n.status : allowed[0], owner: n.owner || null, due };
}

type HeadLike = Pick<HeadNode, "id" | "type" | "status"> & Partial<HeadNode>;

// firstNodeSeq: 팀의 다음 노드 번호. 새 노드는 n{번호}로 이어 붙인다 (nodeSeq()로 다 쓴 뒤 번호를 읽는다)
export function changeBuilder(head: HeadLike[], firstNodeSeq: number, idxToId: Map<number, number>, skipped: string[]) {
  const headIds = new Map(head.map((n) => [n.id, n]));
  let seqNode = firstNodeSeq;
  const nextNodeId = () => `n${seqNode++}`;
  const skip = (msg: string) => {
    skipped.push(msg);
    return null;
  };
  const toChange = (c: AgentChange): Change | null => {
    const sourceIds = c.source_idxs.map((i) => idxToId.get(i)).filter((x): x is number => typeof x === "number");
    if (!sourceIds.length) return skip(`출처 없음: ${c.op} ${c.node?.title ?? c.node_id ?? ""}`);
    if (c.op === "add") {
      if (!c.node) return skip(`add에 node 없음`);
      return { op: "add", node_id: nextNodeId(), node: normalizeNode(c.node as NodeFields), source_ids: sourceIds, reason: c.reason };
    }
    const target = c.node_id ? headIds.get(c.node_id) : undefined;
    if (!target) return skip(`${c.op}: HEAD에 없는 노드 ${c.node_id}`);
    if (c.op === "update") {
      if (!c.patch) return skip(`update에 patch 없음 (${c.node_id})`);
      const after: Record<string, unknown> = {};
      const before: Record<string, unknown> = {};
      for (const k of ["title", "body", "topic", "owner", "status", "due", "reject_reason"] as const) {
        const val = c.patch[k];
        if (val === null || val === undefined) continue;
        if (k === "status" && !NODE_STATUSES[target.type].includes(val)) {
          skipped.push(`허용 안 되는 상태 ${target.type}:${val} (${c.node_id})`);
          continue;
        }
        after[k] = val;
        before[k] = (target as unknown as Record<string, unknown>)[k] ?? null;
      }
      if (!Object.keys(after).length) return skip(`update에 유효한 변경 없음 (${c.node_id})`);
      return { op: "update", node_id: target.id, before, after, source_ids: sourceIds, reason: c.reason };
    }
    if (c.op === "supersede") {
      if (!c.node) return skip(`supersede에 node 없음 (${c.node_id})`);
      return { op: "supersede", node_id: target.id, new_node_id: nextNodeId(), node: normalizeNode(c.node as NodeFields), source_ids: sourceIds, reason: c.reason };
    }
    return { op: "withdraw", node_id: target.id, source_ids: sourceIds, reason: c.reason };
  };

  // 합의된(agreed) 결정을 대체·철회하거나, 상태·제목·내용을 바꾸는 변경인가
  const touchesAgreed = (ch: Change): boolean => {
    if (ch.op === "add") return false;
    const target = headIds.get(ch.node_id);
    if (!target || target.type !== "decision" || target.status !== "agreed") return false;
    if (ch.op === "update") return ["status", "title", "body"].some((k) => k in ch.after);
    return true;
  };

  // 커밋 하나를 저장할 꼴로. 남는 변경이 없으면 null (skipped에 이유)
  const build = (ac: AgentCommit): { changes: Change[]; needsReview: boolean; reason: string | null } | null => {
    const changes = ac.changes.map(toChange).filter((x): x is Change => x !== null);
    if (!changes.length) {
      skipped.push(`빈 업데이트 버림: ${ac.message}`);
      return null;
    }
    // 게이트 2조건 외에, 모델 스스로 확신이 낮다고 한 커밋도 한 번 봐달라고 한다.
    const lowConf = typeof ac.confidence === "number" && ac.confidence < 0.6;
    // 합의된 결정을 뒤집는 변경은 모델이 needs_review를 빼도 코드가 무조건 검토로 둔다 (S9 V3)
    const overturns = changes.some(touchesAgreed);
    const needsReview = !!ac.needs_review || lowConf || overturns;
    const reason = ac.needs_review ? ac.review_reason : overturns ? "같이 정한 결정을 바꾸는 변경이라 한 번 봐 주세요." : lowConf ? "녹취가 또렷하지 않아서 제가 맞게 읽었는지 확신이 없어요." : null;
    return { changes, needsReview, reason };
  };

  return { toChange, touchesAgreed, build, nodeSeq: () => seqNode };
}
