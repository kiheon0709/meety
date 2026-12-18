// 결정 기록 쓰기 (Postgres 판): 투표, 되돌리기, 사람이 고친 할 일, HEAD 다시 만들기, 팀 소식과 알림.
// 규칙은 지금 SQLite 판(src/lib/service.ts castVote, setCommitState, manualCommit / src/lib/head.ts rebuildHead)과 같다.
// 팀 하나의 기록 쓰기는 teams 행을 잠가(for update) 차례로 한다. 커밋 seq와 HEAD가 엇갈리지 않게.
import { and, asc, eq, inArray, isNotNull, max, ne, sql } from "drizzle-orm";
import type * as C from "./api-contract";
import type { TeamAccess } from "./authz";
import { getDb, schema } from "./db";
import { getCommit } from "./decisions";
import { HttpError } from "./http";
import { genId } from "./teams";

const { teams, commits, nodes, approvals, members, events, notifications, meetings, sources, briefings } = schema;
export type Tx = Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0];
type CommitRow = typeof commits.$inferSelect;
type NodeIns = typeof nodes.$inferInsert;

interface NodeFields {
  type: string;
  title: string;
  body: string;
  topic: string;
  owner: string | null;
  status: string;
  due?: string | null;
}
type Patch = Partial<Pick<NodeFields, "title" | "body" | "topic" | "owner" | "status" | "due">> & { reject_reason?: string | null };
type Change =
  | { op: "add"; node_id: string; node: NodeFields; source_ids: number[]; reason: string }
  | { op: "update"; node_id: string; before: Patch; after: Patch; source_ids: number[]; reason: string }
  | { op: "supersede"; node_id: string; new_node_id: string; node: NodeFields; source_ids: number[]; reason: string }
  | { op: "withdraw"; node_id: string; source_ids: number[]; reason: string };

export async function lockTeam(tx: Tx, teamId: string) {
  const [t] = await tx.select().from(teams).where(eq(teams.id, teamId)).for("update");
  if (!t) throw new HttpError("not_found", "팀을 찾지 못했어요");
  return t;
}

// ───────── HEAD 다시 만들기 (rebuildHead와 같은 규칙) ─────────

export async function rebuildHead(tx: Tx, teamId: string): Promise<void> {
  const rows = await tx
    .select()
    .from(commits)
    .where(and(eq(commits.teamId, teamId), inArray(commits.status, ["applied", "pending"]), eq(commits.reverted, false)))
    .orderBy(asc(commits.seq));
  const head = new Map<string, NodeIns & { sourceIds: number[] }>();
  let order = 0;
  const insert = (id: string, f: NodeFields, sourceIds: number[], c: CommitRow, supersedes: string | null) =>
    head.set(id, {
      teamId,
      id,
      type: f.type,
      title: f.title,
      body: f.body ?? "",
      topic: f.topic ?? "",
      owner: f.owner ?? null,
      status: f.status,
      due: f.due ?? null,
      sourceIds,
      supersededBy: null,
      supersedes,
      rejectReason: null,
      createdCommitId: c.id,
      updatedCommitId: c.id,
      sortOrder: order++,
      reviewPending: c.status === "pending",
    });
  const touch = (n: NodeIns, c: CommitRow) => {
    n.updatedCommitId = c.id;
    if (c.status === "pending") n.reviewPending = true;
  };
  for (const c of rows)
    for (const ch of c.changes as Change[]) {
      if (ch.op === "add") insert(ch.node_id, ch.node, ch.source_ids, c, null);
      else if (ch.op === "update") {
        const n = head.get(ch.node_id);
        if (!n) continue; // 앞선 커밋이 되돌려져 노드가 없으면 건너뜀
        for (const k of ["title", "body", "topic", "owner", "status", "due"] as const) if (ch.after[k] !== undefined) (n as Record<string, unknown>)[k] = ch.after[k];
        if (ch.after.reject_reason !== undefined) n.rejectReason = ch.after.reject_reason;
        n.sourceIds = [...new Set([...n.sourceIds, ...ch.source_ids])];
        touch(n, c);
      } else if (ch.op === "supersede") {
        const old = head.get(ch.node_id);
        if (old) {
          old.status = "superseded";
          old.supersededBy = ch.new_node_id;
          touch(old, c);
        }
        insert(ch.new_node_id, ch.node, ch.source_ids, c, old ? ch.node_id : null);
      } else if (ch.op === "withdraw") {
        const n = head.get(ch.node_id);
        if (!n) continue;
        n.status = n.type === "claim" ? "rejected" : "withdrawn";
        n.rejectReason = ch.reason;
        n.sourceIds = [...new Set([...n.sourceIds, ...ch.source_ids])];
        touch(n, c);
      }
    }
  await tx.delete(nodes).where(eq(nodes.teamId, teamId));
  const all = [...head.values()];
  for (let i = 0; i < all.length; i += 500) await tx.insert(nodes).values(all.slice(i, i + 500));
}

export async function markBriefingStale(tx: Tx, teamId: string) {
  await tx.update(briefings).set({ stale: true }).where(eq(briefings.teamId, teamId));
}

// ───────── 소식과 알림 ─────────

export async function logEvent(
  tx: Tx,
  e: { teamId: string; kind: C.FeedKind; actor?: string; refType?: "session" | "commit" | "node" | "briefing" | null; refId?: string | null; title: string; detail?: string | null; notify?: string[] },
): Promise<string> {
  const id = genId("ev");
  const actor = e.actor ?? "agent";
  await tx.insert(events).values({ id, teamId: e.teamId, kind: e.kind, actor, refType: e.refType ?? null, refId: e.refId ?? null, title: e.title, detail: e.detail ?? null });
  const targets = [...new Set((e.notify ?? []).filter((m) => m && m !== actor))];
  if (targets.length) await tx.insert(notifications).values(targets.map((m) => ({ id: genId("nt"), teamId: e.teamId, memberId: m, eventId: id })));
  return id;
}

// 받침에 따라 이/가
const josa = (name: string) => {
  const c = name.charCodeAt(name.length - 1);
  return c >= 0xac00 && c <= 0xd7a3 && (c - 0xac00) % 28 ? `${name}이` : `${name}가`;
};

// ───────── 투표 ─────────

async function getCommitRow(tx: Tx, teamId: string, commitId: string): Promise<CommitRow> {
  const [c] = await tx.select().from(commits).where(and(eq(commits.teamId, teamId), eq(commits.id, commitId)));
  if (!c) throw new HttpError("not_found", "기록을 찾지 못했어요");
  return c;
}

// evaluateApprovals와 같은 규칙. "팀장만"이면 팀장 표만 센다
export function evaluate(mode: string, approvalCount: number, votes: { vote: string; isOwner: boolean }[]): Omit<C.VoteRes, never> {
  const relevant = mode === "deciders" ? votes.filter((v) => v.isOwner) : votes;
  const approves = relevant.filter((v) => v.vote === "approve").length;
  const rejects = relevant.filter((v) => v.vote === "reject").length;
  const needed = mode === "count" ? Math.max(1, approvalCount) : 1;
  let verdict: C.VoteRes["verdict"] = "pending";
  if (mode === "count") {
    if (rejects > 0 && approves < needed) verdict = "conflict";
    else if (approves >= needed) verdict = "applied";
  } else if (approves >= 1 && rejects === 0) verdict = "applied";
  else if (rejects >= 1 && approves === 0) verdict = "rejected";
  else if (approves >= 1 && rejects >= 1) verdict = "conflict";
  return { verdict, needed, approves, rejects };
}

export async function castVote(a: TeamAccess, commitId: string, vote: "approve" | "reject", note?: string): Promise<C.VoteRes> {
  const teamId = a.team.id;
  return getDb().transaction(async (tx) => {
    const team = await lockTeam(tx, teamId);
    const c = await getCommitRow(tx, teamId, commitId);
    if (c.reverted) throw new HttpError("conflict", "되돌린 기록에는 표를 낼 수 없어요");
    if (!c.needsReview && c.status === "applied") throw new HttpError("conflict", "확인이 필요 없는 기록이에요");
    await tx
      .insert(approvals)
      .values({ id: genId("ap"), commitId, memberId: a.member.id, vote, note: note ?? null })
      .onConflictDoUpdate({ target: [approvals.commitId, approvals.memberId], set: { vote, note: note ?? null, createdAt: new Date() } });
    const votes = await tx
      .select({ vote: approvals.vote, role: members.role })
      .from(approvals)
      .innerJoin(members, eq(members.id, approvals.memberId))
      .where(eq(approvals.commitId, commitId));
    const r = evaluate(team.approvalMode, team.approvalCount, votes.map((v) => ({ vote: v.vote, isOwner: v.role === "owner" })));
    const next = r.verdict === "applied" ? "applied" : r.verdict === "rejected" ? "rejected" : "pending";
    await tx.update(commits).set({ status: next }).where(eq(commits.id, commitId));
    await rebuildHead(tx, teamId);
    await markBriefingStale(tx, teamId);
    const others = (await tx.select({ id: members.id }).from(members).where(and(eq(members.teamId, teamId), isNotNull(members.userId), ne(members.id, a.member.id)))).map((m) => m.id);
    await logEvent(tx, { teamId, kind: "voted", actor: a.member.id, refType: "commit", refId: commitId, title: `${josa(a.member.name)} ${vote === "approve" ? "동의했어요" : "반대했어요"}: ${c.message}`, detail: note ?? null, notify: vote === "reject" ? others : [] });
    if (r.verdict === "applied" && c.status !== "applied") await logEvent(tx, { teamId, kind: "settled", refType: "commit", refId: commitId, title: `동의가 모여서 확정했어요: ${c.message}` });
    if (r.verdict === "rejected" && c.status !== "rejected") await logEvent(tx, { teamId, kind: "settled", refType: "commit", refId: commitId, title: `반대가 있어서 맥락에서 뺐어요: ${c.message}` });
    if (r.verdict === "conflict") await logEvent(tx, { teamId, kind: "asked", refType: "commit", refId: commitId, title: `의견이 엇갈려요. 결론을 내 주세요: ${c.message}`, notify: others });
    return r;
  });
}

// ───────── 되돌리기 (팀장만, 라우트에서 확인) ─────────

export async function revertCommit(a: TeamAccess, commitId: string, undo = false): Promise<C.CommitSummary> {
  const teamId = a.team.id;
  await getDb().transaction(async (tx) => {
    await lockTeam(tx, teamId);
    const c = await getCommitRow(tx, teamId, commitId);
    if (c.reverted === !undo) throw new HttpError("conflict", undo ? "되돌린 기록이 아니에요" : "이미 되돌린 기록이에요");
    await tx.update(commits).set({ reverted: !undo }).where(eq(commits.id, commitId));
    await rebuildHead(tx, teamId);
    await markBriefingStale(tx, teamId);
    await logEvent(tx, { teamId, kind: "reverted", actor: a.member.id, refType: "commit", refId: commitId, title: `${josa(a.member.name)} ${undo ? "되돌리기를 취소했어요" : "되돌렸어요"}: ${c.message}` });
  });
  // 응답은 요약만 (변경 목록은 빼고)
  const summary: Partial<Awaited<ReturnType<typeof getCommit>>> = await getCommit(teamId, commitId);
  delete summary.changes;
  return summary as C.CommitSummary;
}

// ───────── 사람이 고친 할 일 (manualCommit과 같은 길) ─────────

// 회의 밖 논의를 담는 회의 하나 (옛 ensureDiscussionSession)
async function discussionMeeting(tx: Tx, teamId: string): Promise<string> {
  const [m] = await tx
    .select({ id: meetings.id })
    .from(meetings)
    .where(and(eq(meetings.teamId, teamId), eq(meetings.kind, "discussion")))
    .orderBy(asc(meetings.createdAt))
    .limit(1);
  if (m) return m.id;
  const [n] = await tx.insert(meetings).values({ id: genId("mt"), teamId, title: "회의 밖 논의", kind: "discussion", status: "done" }).returning({ id: meetings.id });
  return n.id;
}

export async function manualCommit(tx: Tx, a: TeamAccess, message: string, sourceText: string, build: (sourceId: number) => Change[]): Promise<string> {
  const teamId = a.team.id;
  const meetingId = await discussionMeeting(tx, teamId);
  const [{ idx }] = await tx
    .select({ idx: sql<number>`coalesce(max(${sources.idx}), -1) + 1`.mapWith(Number) })
    .from(sources)
    .where(eq(sources.meetingId, meetingId));
  const now = new Date();
  const [src] = await tx.insert(sources).values({ teamId, meetingId, kind: "utterance", idx, speaker: a.member.name, text: sourceText, at: now, createdAt: now }).returning({ id: sources.id });
  const [{ m }] = await tx.select({ m: max(commits.seq) }).from(commits).where(eq(commits.teamId, teamId));
  const id = genId("c");
  await tx.insert(commits).values({ id, teamId, meetingId, seq: (m ?? 0) + 1, message, status: "applied", changes: build(src.id), authorMemberId: a.member.id });
  await rebuildHead(tx, teamId);
  await markBriefingStale(tx, teamId);
  await logEvent(tx, { teamId, kind: "manual", actor: a.member.id, refType: "commit", refId: id, title: message });
  return id;
}

export async function updateTodo(a: TeamAccess, nodeId: string, req: C.UpdateTodoReq): Promise<C.DecisionNode> {
  const teamId = a.team.id;
  await getDb().transaction(async (tx) => {
    await lockTeam(tx, teamId);
    const [n] = await tx.select().from(nodes).where(and(eq(nodes.teamId, teamId), eq(nodes.id, nodeId)));
    if (!n) throw new HttpError("not_found", "할 일을 찾지 못했어요");
    if (n.type !== "action") throw new HttpError("conflict", "할 일이 아니에요");
    const before: Patch = {};
    const after: Patch = {};
    const said: string[] = [];
    if (req.owner !== undefined && req.owner !== n.owner) {
      before.owner = n.owner;
      after.owner = req.owner;
      said.push(req.owner ? `담당은 ${req.owner}` : "담당 없음");
    }
    if (req.due !== undefined && req.due !== n.due) {
      before.due = n.due;
      after.due = req.due;
      said.push(req.due ? `기한은 ${req.due}` : "기한 없음");
    }
    if (req.status !== undefined && req.status !== n.status) {
      before.status = n.status;
      after.status = req.status;
      said.push(req.status === "done" ? "완료" : "다시 열기");
    }
    if (!said.length) return;
    const message = `"${n.title}" ${said.join(", ")}${req.note ? `. ${req.note}` : ""}`;
    await manualCommit(tx, a, message, `${a.member.name}: ${message}`, (sid) => [{ op: "update", node_id: nodeId, before, after, source_ids: [sid], reason: req.note || `${a.member.name}이(가) 고침` }]);
  });
  const { toNode } = await import("./decisions");
  const [n] = await getDb().select().from(nodes).where(and(eq(nodes.teamId, teamId), eq(nodes.id, nodeId)));
  return toNode(n);
}

// ───────── 브리핑, 소식, 알림 읽기 ─────────

export async function getBriefing(teamId: string): Promise<C.Briefing> {
  const [b] = await getDb().select().from(briefings).where(eq(briefings.teamId, teamId));
  if (!b) return { state: "none", content: null, headCommitId: null, createdAt: null };
  return { state: b.stale ? "stale" : "fresh", content: b.content, headCommitId: b.headCommitId, createdAt: b.createdAt.toISOString() };
}

const REF: Record<string, "meeting" | "commit" | "decision" | "briefing"> = { session: "meeting", meeting: "meeting", commit: "commit", node: "decision", briefing: "briefing" };

async function toFeed(rows: (typeof events.$inferSelect)[]): Promise<C.FeedItem[]> {
  const ids = [...new Set(rows.map((r) => r.actor).filter((x) => x !== "agent"))];
  const names = ids.length ? new Map((await getDb().select({ id: members.id, name: members.name }).from(members).where(inArray(members.id, ids))).map((m) => [m.id, m.name])) : new Map<string, string>();
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind as C.FeedKind,
    actor: r.actor === "agent" ? { memberId: null, name: "미티" } : { memberId: r.actor, name: names.get(r.actor) ?? "" },
    ref: r.refType && r.refId && REF[r.refType] ? { type: REF[r.refType], id: r.refId } : null,
    title: r.title,
    detail: r.detail,
    createdAt: r.createdAt.toISOString(),
  }));
}

const encode = (at: Date, id: string) => Buffer.from(`${at.toISOString()}|${id}`).toString("base64url");
function decode(c: string | null): { at: Date; id: string } | null {
  if (!c) return null;
  const [at, id] = Buffer.from(c, "base64url").toString().split("|");
  const d = new Date(at);
  if (!id || Number.isNaN(d.getTime())) throw new HttpError("validation", "cursor가 이상해요");
  return { at: d, id };
}

export async function listFeed(teamId: string, cursor: string | null, limit: number): Promise<C.Page<C.FeedItem>> {
  const cur = decode(cursor);
  const rows = await getDb()
    .select()
    .from(events)
    .where(and(eq(events.teamId, teamId), cur ? sql`(${events.createdAt}, ${events.id}) < (${cur.at}, ${cur.id})` : undefined))
    .orderBy(sql`${events.createdAt} desc, ${events.id} desc`)
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  return { items: await toFeed(page), nextCursor: rows.length > limit ? encode(page.at(-1)!.createdAt, page.at(-1)!.id) : null };
}

export type NotificationItem = C.FeedItem & { notificationId: string; teamId: string; readAt: string | null };

// 내 모든 팀의 알림 (멤버 행이 내 계정에 묶인 것만)
export async function listNotifications(userId: string, unreadOnly: boolean, limit = 100): Promise<{ items: NotificationItem[]; unread: number }> {
  const db = getDb();
  const mine = and(eq(members.userId, userId), sql`${notifications.teamId} = ${members.teamId}`);
  const rows = await db
    .select({ n: notifications, e: events })
    .from(notifications)
    .innerJoin(members, eq(members.id, notifications.memberId))
    .innerJoin(events, eq(events.id, notifications.eventId))
    .where(and(mine, unreadOnly ? sql`${notifications.readAt} is null` : undefined))
    .orderBy(sql`${notifications.createdAt} desc`)
    .limit(limit);
  const [{ unread }] = await db
    .select({ unread: sql<number>`count(*)`.mapWith(Number) })
    .from(notifications)
    .innerJoin(members, eq(members.id, notifications.memberId))
    .where(and(mine, sql`${notifications.readAt} is null`));
  const feed = await toFeed(rows.map((r) => r.e));
  return { items: rows.map((r, i) => ({ ...feed[i], notificationId: r.n.id, teamId: r.n.teamId, readAt: r.n.readAt?.toISOString() ?? null })), unread };
}

export async function markNotificationsRead(userId: string, ids?: string[]): Promise<void> {
  const mineIds = getDb()
    .select({ id: members.id })
    .from(members)
    .where(eq(members.userId, userId));
  await getDb()
    .update(notifications)
    .set({ readAt: new Date() })
    .where(and(inArray(notifications.memberId, mineIds), sql`${notifications.readAt} is null`, ids?.length ? inArray(notifications.id, ids) : undefined));
}
