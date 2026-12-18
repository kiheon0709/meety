// 두뇌가 읽는 기록을 Postgres에서 옛 꼴(src/lib/types.ts HeadNode, snake_case)로 읽는다.
// 회의 시작 묶음(buildContext)과 회의 뒤 정리(post-meeting.ts)가 같이 쓴다.
import { and, asc, eq, inArray, ne } from "drizzle-orm";
import type { DocFact, DocInfo } from "../lib/live/contract";
import type { HeadNode, NodeType } from "../lib/types";
import { getDb, schema } from "./db";

const { teams, nodes, commits, meetings, sources, docs, docFacts } = schema;
type Q = Pick<ReturnType<typeof getDb>, "select">;

// 회의 날짜는 한국 날짜 YYYY-MM-DD (옛 sessions.held_at과 같은 꼴)
export function seoulDay(d: Date): string {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Seoul" }).format(d);
}

export async function loadHead(teamId: string, q: Q = getDb()): Promise<HeadNode[]> {
  const rows = await q.select().from(nodes).where(eq(nodes.teamId, teamId)).orderBy(asc(nodes.sortOrder));
  return rows.map((r) => ({
    id: r.id,
    space_id: r.teamId,
    type: r.type as NodeType,
    title: r.title,
    body: r.body,
    topic: r.topic,
    owner: r.owner,
    status: r.status,
    due: r.due,
    source_ids: r.sourceIds,
    superseded_by: r.supersededBy,
    supersedes: r.supersedes,
    reject_reason: r.rejectReason,
    created_commit_id: r.createdCommitId,
    updated_commit_id: r.updatedCommitId,
    sort_order: r.sortOrder,
    review_pending: r.reviewPending ? 1 : 0,
  }));
}

// 회의 시작 때 두뇌가 읽는 것 (src/lib/live/context.ts buildContext). 이름은 옛 함수와 같게 둔다
export interface ContextData {
  getSpace(): { name: string } | undefined;
  getHead(): HeadNode[];
  getCommits(): { id: string; session_id: string }[];
  getSession(id: string): { held_at: string; title: string } | undefined;
  getSourcesByIds(ids: number[]): { speaker: string; text: string }[];
}

export async function loadContextData(teamId: string): Promise<ContextData> {
  const db = getDb();
  const [team] = await db.select({ name: teams.name }).from(teams).where(eq(teams.id, teamId));
  const head = await loadHead(teamId, db);
  const cs = await db.select({ id: commits.id, meetingId: commits.meetingId }).from(commits).where(eq(commits.teamId, teamId)).orderBy(asc(commits.seq));
  const ms = await db.select({ id: meetings.id, heldAt: meetings.heldAt, title: meetings.title }).from(meetings).where(eq(meetings.teamId, teamId));
  // 근거 발화는 노드마다 첫 번째 것만 쓴다
  const firstIds = [...new Set(head.map((n) => n.source_ids[0]).filter((x): x is number => typeof x === "number"))];
  const srcs = firstIds.length
    ? await db.select({ id: sources.id, teamId: sources.teamId, speaker: sources.speaker, text: sources.text }).from(sources).where(inArray(sources.id, firstIds))
    : [];
  const commitList = cs.map((c) => ({ id: c.id, session_id: c.meetingId }));
  const meetingMap = new Map(ms.map((m) => [m.id, { held_at: seoulDay(m.heldAt), title: m.title }]));
  // 다른 팀 발화는 섞지 않는다 (source_ids가 잘못 들어와도)
  const srcMap = new Map(srcs.filter((s) => s.teamId === teamId).map((s) => [s.id, { speaker: s.speaker, text: s.text }]));
  return {
    getSpace: () => (team ? { name: team.name } : undefined),
    getHead: () => head,
    getCommits: () => commitList,
    getSession: (id) => meetingMap.get(id),
    getSourcesByIds: (ids) => ids.map((id) => srcMap.get(id)).filter((x): x is { speaker: string; text: string } => !!x),
  };
}

// 회의 중 두뇌가 볼 이 팀 자료: 보관하지 않았고 사실 뽑기가 끝난 것 (docs, doc_facts). 설계 6단계
export async function loadTeamDocs(teamId: string): Promise<{ info: DocInfo; facts: DocFact[] }[]> {
  const db = getDb();
  const ds = await db
    .select({ id: docs.id, title: docs.title, key: docs.storageKey })
    .from(docs)
    .where(and(eq(docs.teamId, teamId), ne(docs.status, "gone"), eq(docs.ingestStatus, "ready")))
    .orderBy(asc(docs.createdAt));
  if (!ds.length) return [];
  const fs = await db
    .select()
    .from(docFacts)
    .where(and(eq(docFacts.teamId, teamId), inArray(docFacts.docId, ds.map((d) => d.id))))
    .orderBy(asc(docFacts.docId), asc(docFacts.sortOrder));
  const byDoc = new Map<string, DocFact[]>();
  for (const f of fs)
    byDoc.set(f.docId, [
      ...(byDoc.get(f.docId) ?? []),
      { id: f.id, docId: f.docId, text: f.text, kind: f.kind as DocFact["kind"], loc: f.loc, quote: f.quote, ...(f.keys?.length ? { keys: f.keys } : {}) },
    ]);
  return ds.map((d) => {
    const facts = byDoc.get(d.id) ?? [];
    return { info: { id: d.id, title: d.title, path: d.key ?? "", facts: facts.length }, facts };
  });
}
