// 결정 기록 읽기 (HEAD 노드, 커밋, 근거, 댓글). 기록을 바꾸는 쓰기는 2차 (투표, 되돌리기, 할 일).
import { and, asc, count, desc, eq, ilike, inArray, lt, or, sql } from "drizzle-orm";
import type * as C from "./api-contract";
import type { TeamAccess } from "./authz";
import { getDb, schema } from "./db";
import { HttpError } from "./http";
import { genId } from "./teams";

const { nodes, commits, approvals, members, sources, comments } = schema;
type NodeRow = typeof nodes.$inferSelect;
type CommitRow = typeof commits.$inferSelect;

// commits.changes 한 건 (src/lib/types.ts Change와 같은 꼴, snake_case)
interface NodeFields {
  type: C.NodeType;
  title: string;
  body: string;
  topic: string;
  owner: string | null;
  status: string;
  due?: string | null;
}
type Change =
  | { op: "add"; node_id: string; node: NodeFields; source_ids: number[]; reason: string }
  | { op: "update"; node_id: string; before: Partial<NodeFields>; after: Partial<NodeFields>; source_ids: number[]; reason: string }
  | { op: "supersede"; node_id: string; new_node_id: string; node: NodeFields; source_ids: number[]; reason: string }
  | { op: "withdraw"; node_id: string; source_ids: number[]; reason: string };

export const MEETY_NAME = "미티";

export function toNode(r: NodeRow, commentCount = 0): C.DecisionNode {
  return {
    id: r.id,
    type: r.type as C.NodeType,
    title: r.title,
    body: r.body,
    topic: r.topic,
    owner: r.owner,
    status: r.status as C.NodeStatus,
    due: r.due,
    supersededBy: r.supersededBy,
    supersedes: r.supersedes,
    rejectReason: r.rejectReason,
    reviewPending: r.reviewPending,
    createdCommitId: r.createdCommitId,
    updatedCommitId: r.updatedCommitId,
    commentCount,
  };
}

async function commentCounts(teamId: string, nodeIds?: string[]): Promise<Map<string, number>> {
  if (nodeIds && !nodeIds.length) return new Map();
  const rows = await getDb()
    .select({ nodeId: comments.nodeId, n: count() })
    .from(comments)
    .where(and(eq(comments.teamId, teamId), nodeIds ? inArray(comments.nodeId, nodeIds) : undefined))
    .groupBy(comments.nodeId);
  return new Map(rows.map((r) => [r.nodeId, r.n]));
}

const csv = (v: string | null) => (v ? v.split(",").map((s) => s.trim()).filter(Boolean) : []);

export async function listDecisions(teamId: string, q: URLSearchParams): Promise<C.DecisionNode[]> {
  const types = csv(q.get("type"));
  const statuses = csv(q.get("status"));
  const topic = q.get("topic");
  const text = q.get("q")?.trim();
  const rows = await getDb()
    .select()
    .from(nodes)
    .where(
      and(
        eq(nodes.teamId, teamId),
        types.length ? inArray(nodes.type, types) : undefined,
        statuses.length ? inArray(nodes.status, statuses) : undefined,
        topic ? eq(nodes.topic, topic) : undefined,
        text ? or(ilike(nodes.title, `%${escapeLike(text)}%`), ilike(nodes.body, `%${escapeLike(text)}%`)) : undefined,
      ),
    )
    .orderBy(asc(nodes.sortOrder));
  const counts = await commentCounts(teamId);
  return rows.map((r) => toNode(r, counts.get(r.id) ?? 0));
}

export const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

export async function getNodeRow(teamId: string, nodeId: string): Promise<NodeRow> {
  const [r] = await getDb().select().from(nodes).where(and(eq(nodes.teamId, teamId), eq(nodes.id, nodeId)));
  if (!r) throw new HttpError("not_found", "기록 항목을 찾지 못했어요");
  return r;
}

// ───────── 근거 ─────────

export async function evidenceFor(teamId: string, ids: number[]): Promise<Map<number, C.Evidence>> {
  const uniq = [...new Set(ids.filter((n) => Number.isInteger(n)))];
  if (!uniq.length) return new Map();
  const rows = await getDb()
    .select()
    .from(sources)
    .where(and(eq(sources.teamId, teamId), inArray(sources.id, uniq)));
  return new Map(
    rows.map((s) => [
      s.id,
      s.kind === "utterance"
        ? { kind: "utterance", sourceId: s.id, meetingId: s.meetingId, docId: null, speaker: s.speaker || null, quote: s.text, loc: null }
        : { kind: "doc", sourceId: s.id, meetingId: null, docId: s.docId, speaker: null, quote: s.text, loc: s.loc },
    ]),
  );
}

// ───────── 커밋 ─────────

async function summarize(teamId: string, rows: CommitRow[]): Promise<C.CommitSummary[]> {
  if (!rows.length) return [];
  const db = getDb();
  const memberIds = [...new Set(rows.map((r) => r.authorMemberId).filter((x): x is string => !!x))];
  const votes = await db
    .select({ commitId: approvals.commitId, memberId: approvals.memberId, vote: approvals.vote, note: approvals.note, name: members.name })
    .from(approvals)
    .innerJoin(members, eq(members.id, approvals.memberId))
    .where(inArray(approvals.commitId, rows.map((r) => r.id)))
    .orderBy(asc(approvals.createdAt));
  const names = memberIds.length
    ? new Map((await db.select({ id: members.id, name: members.name }).from(members).where(and(eq(members.teamId, teamId), inArray(members.id, memberIds)))).map((m) => [m.id, m.name]))
    : new Map<string, string>();
  return rows.map((r) => ({
    id: r.id,
    seq: r.seq,
    meetingId: r.meetingId,
    message: r.message,
    status: r.status as C.CommitSummary["status"],
    needsReview: r.needsReview,
    reviewReason: r.reviewReason,
    reviewDeadline: r.reviewDeadline?.toISOString() ?? null,
    reverted: r.reverted,
    author: r.authorMemberId ? { memberId: r.authorMemberId, name: names.get(r.authorMemberId) ?? "" } : { memberId: null, name: MEETY_NAME },
    votes: votes.filter((v) => v.commitId === r.id).map((v) => ({ memberId: v.memberId, name: v.name, vote: v.vote as "approve" | "reject", note: v.note })),
    createdAt: r.createdAt.toISOString(),
  }));
}

export async function listCommits(teamId: string, q: URLSearchParams, limit: number): Promise<C.Page<C.CommitSummary>> {
  const statuses = csv(q.get("status"));
  const cursor = q.get("cursor");
  const before = cursor && /^\d+$/.test(cursor) ? Number(cursor) : null;
  const rows = await getDb()
    .select()
    .from(commits)
    .where(and(eq(commits.teamId, teamId), statuses.length ? inArray(commits.status, statuses) : undefined, before !== null ? lt(commits.seq, before) : undefined))
    .orderBy(desc(commits.seq))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  return { items: await summarize(teamId, page), nextCursor: rows.length > limit ? String(page.at(-1)!.seq) : null };
}

// 커밋 하나의 변경을 화면 꼴로. 노드는 지금(HEAD) 모습, 없으면(되돌림 등) 커밋에 적힌 모습
export async function changesOf(teamId: string, rows: CommitRow[]): Promise<Map<string, C.ResultChange[]>> {
  const all = rows.flatMap((r) => (r.changes as Change[]).map((ch) => ({ r, ch })));
  const nodeIds = [...new Set(all.map(({ ch }) => (ch.op === "supersede" ? ch.new_node_id : ch.node_id)))];
  const heads = nodeIds.length
    ? new Map((await getDb().select().from(nodes).where(and(eq(nodes.teamId, teamId), inArray(nodes.id, nodeIds)))).map((n) => [n.id, n]))
    : new Map<string, NodeRow>();
  const ev = await evidenceFor(teamId, all.flatMap(({ ch }) => ch.source_ids ?? []));
  const counts = await commentCounts(teamId, nodeIds);
  const out = new Map<string, C.ResultChange[]>();
  for (const { r, ch } of all) {
    const id = ch.op === "supersede" ? ch.new_node_id : ch.node_id;
    const head = heads.get(id);
    const fields: NodeFields | undefined = ch.op === "add" || ch.op === "supersede" ? ch.node : undefined;
    const node: C.DecisionNode = head
      ? toNode(head, counts.get(id) ?? 0)
      : {
          id,
          type: (fields?.type ?? "decision") as C.NodeType,
          title: fields?.title ?? "",
          body: fields?.body ?? "",
          topic: fields?.topic ?? "",
          owner: fields?.owner ?? null,
          status: (fields?.status ?? "withdrawn") as C.NodeStatus,
          due: fields?.due ?? null,
          supersededBy: null,
          supersedes: ch.op === "supersede" ? ch.node_id : null,
          rejectReason: null,
          reviewPending: false,
          createdCommitId: r.id,
          updatedCommitId: r.id,
          commentCount: 0,
        };
    const before = ch.op === "update" ? pickBefore(ch.before) : ch.op === "supersede" ? pickBefore((heads.get(ch.node_id) as Partial<NodeFields>) ?? {}) : null;
    const list = out.get(r.id) ?? [];
    list.push({
      commitId: r.id,
      op: ch.op,
      node,
      before,
      reason: ch.reason ?? "",
      review: r.status as C.ResultChange["review"],
      evidence: (ch.source_ids ?? []).map((s) => ev.get(s)).filter((e): e is C.Evidence => !!e),
    });
    out.set(r.id, list);
  }
  return out;
}

function pickBefore(b: Partial<NodeFields>): C.ResultChange["before"] {
  const o: NonNullable<C.ResultChange["before"]> = {};
  if (b.title !== undefined) o.title = b.title;
  if (b.body !== undefined) o.body = b.body;
  if (b.status !== undefined) o.status = b.status as C.NodeStatus;
  if (b.owner !== undefined) o.owner = b.owner;
  if (b.due !== undefined) o.due = b.due ?? null;
  return o;
}

export async function getCommit(teamId: string, commitId: string): Promise<C.CommitSummary & { changes: C.ResultChange[] }> {
  const [r] = await getDb().select().from(commits).where(and(eq(commits.teamId, teamId), eq(commits.id, commitId)));
  if (!r) throw new HttpError("not_found", "기록을 찾지 못했어요");
  const [s] = await summarize(teamId, [r]);
  return { ...s, changes: (await changesOf(teamId, [r])).get(r.id) ?? [] };
}

// ───────── 항목 하나 ─────────

export async function getDecision(teamId: string, nodeId: string): Promise<C.DecisionDetail> {
  const n = await getNodeRow(teamId, nodeId);
  const db = getDb();
  // 이 항목을 만들거나 바꾼 커밋: changes 배열에 node_id나 new_node_id로 들어 있는 것 (jsonb 포함 검사)
  const hist = await db
    .select()
    .from(commits)
    .where(
      and(
        eq(commits.teamId, teamId),
        or(sql`${commits.changes} @> ${JSON.stringify([{ node_id: nodeId }])}::jsonb`, sql`${commits.changes} @> ${JSON.stringify([{ new_node_id: nodeId }])}::jsonb`),
      ),
    )
    .orderBy(asc(commits.seq));
  const ev = await evidenceFor(teamId, n.sourceIds);
  const cs = await listComments(teamId, nodeId);
  return { node: toNode(n, cs.length), history: await summarize(teamId, hist), evidence: n.sourceIds.map((s) => ev.get(s)).filter((e): e is C.Evidence => !!e), comments: cs };
}

// ───────── 댓글 ─────────

export async function listComments(teamId: string, nodeId: string): Promise<C.NodeComment[]> {
  const rows = await getDb()
    .select({ c: comments, name: members.name })
    .from(comments)
    .innerJoin(members, eq(members.id, comments.memberId))
    .where(and(eq(comments.teamId, teamId), eq(comments.nodeId, nodeId)))
    .orderBy(asc(comments.createdAt));
  return rows.map(({ c, name }) => ({ id: c.id, nodeId: c.nodeId, member: { id: c.memberId, name }, text: c.text, readByMeety: !!c.consumedBy, createdAt: c.createdAt.toISOString() }));
}

export async function addComment(a: TeamAccess, nodeId: string, text: string): Promise<C.NodeComment> {
  await getNodeRow(a.team.id, nodeId);
  const [c] = await getDb().insert(comments).values({ id: genId("cm"), teamId: a.team.id, nodeId, memberId: a.member.id, text }).returning();
  return { id: c.id, nodeId, member: { id: a.member.id, name: a.member.name }, text: c.text, readByMeety: false, createdAt: c.createdAt.toISOString() };
}
