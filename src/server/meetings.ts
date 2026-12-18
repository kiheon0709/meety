// 회의: 목록, 잡기(준비), 준비 고치기, 취소, 진행 상태, 결과, 발화.
// 실시간 시작과 진행은 4번 세션(/api/live/*). 회의 뒤 정리(processing)는 지금 src/lib/service.ts가 SQLite에서 한다.
import { and, asc, desc, eq, gt, ilike, inArray, isNotNull, lt, or, sql } from "drizzle-orm";
import type * as C from "./api-contract";
import type { TeamAccess } from "./authz";
import { changesOf, escapeLike } from "./decisions";
import { getDb, schema } from "./db";
import { HttpError } from "./http";
import { genId } from "./teams";
import { teamTime } from "./team-time";

const { meetings, commits, nodes, members, sources, usageEvents, docs, teams } = schema;
type MeetingRow = typeof meetings.$inferSelect;

const MODE_PARTICIPATION: Record<C.MeetingMode, number> = { decision: 5, brainstorm: 8, presentation: 3 };

// 지난 회의도 팀 기본값도 없는 회의(새 팀)의 모드. MEETY_DEFAULT_MODE=decision(기본)|brainstorm|presentation.
// 참여도와 켜진 역할은 모드에서 따라온다 (brainstorm: 참여도 8, 역할 일곱 모두. 화면 prep.ts MODE_TEXT)
export function defaultMode(): C.MeetingMode {
  const m = process.env.MEETY_DEFAULT_MODE;
  return m === "brainstorm" || m === "presentation" ? m : "decision";
}

export function defaultPrep(over: Partial<C.MeetingPrep> = {}): C.MeetingPrep {
  const mode = over.mode ?? defaultMode();
  return {
    agenda: [],
    participants: [],
    host: null,
    mode,
    participation: MODE_PARTICIPATION[mode],
    roles: {},
    docIds: [],
    plannedMinutes: null,
    ...over,
  };
}

function prepOf(r: MeetingRow): C.MeetingPrep {
  const p = (r.prep ?? {}) as Partial<C.MeetingPrep>;
  const rec = (r.liveRecord ?? null) as { agenda?: C.AgendaItem[]; participants?: string[]; host?: string; mode?: C.MeetingMode; participation?: number; roles?: Record<string, boolean>; docIds?: string[] } | null;
  // 옛 회의(준비 칸 없이 실시간 기록만 있는 것)는 기록에서 채운다
  return defaultPrep({
    ...(rec
      ? {
          agenda: rec.agenda ?? [],
          participants: rec.participants ?? r.participants,
          host: rec.host ?? null,
          ...(rec.mode ? { mode: rec.mode } : {}),
          ...(rec.participation !== undefined ? { participation: rec.participation } : {}),
          roles: (rec.roles ?? {}) as C.MeetingPrep["roles"],
          docIds: rec.docIds ?? [],
        }
      : { participants: r.participants }),
    ...p,
  });
}

interface Counts {
  decisions: number;
  actions: number;
}

// 회의마다 이 회의로 생기거나 바뀐 결정과 할 일 수 (되돌린 것, 기각된 것 빼고).
// 결정은 팀이 정한 것만 센다: 안건, 의견, 사실, 한 사람의 제안은 빼고 (정리 화면 result-groups.ts와 같게)
async function changeCounts(teamId: string, meetingIds: string[]): Promise<Map<string, Counts>> {
  const out = new Map<string, Counts>();
  if (!meetingIds.length) return out;
  const res = await getDb().execute<{ meeting_id: string; type: string | null; status: string | null; n: string }>(sql`
    select c.meeting_id, coalesce(ch->'node'->>'type', n.type) as type, coalesce(n.status, ch->'node'->>'status') as status, count(*) as n
    from ${commits} c
    cross join lateral jsonb_array_elements(c.changes) ch
    left join ${nodes} n on n.team_id = c.team_id and n.id = ch->>'node_id'
    where c.team_id = ${teamId} and c.meeting_id in (${sql.join(meetingIds.map((id) => sql`${id}`), sql`, `)})
      and not c.reverted and c.status <> 'rejected'
    group by 1, 2, 3`);
  for (const r of res.rows) {
    const c = out.get(r.meeting_id) ?? { decisions: 0, actions: 0 };
    if (r.type === "action") c.actions += Number(r.n);
    else if (r.type === "decision" && r.status !== "proposed") c.decisions += Number(r.n);
    out.set(r.meeting_id, c);
  }
  return out;
}

function toSummary(r: MeetingRow, c: Counts | undefined): C.MeetingSummary {
  return {
    id: r.id,
    teamId: r.teamId,
    title: r.title,
    kind: r.kind as C.MeetingKind,
    status: r.status as C.MeetingStatus,
    scheduledAt: r.scheduledAt?.toISOString() ?? null,
    startedAt: r.startedAt?.toISOString() ?? null,
    endedAt: r.endedAt?.toISOString() ?? null,
    heldAt: r.heldAt.toISOString(),
    participants: r.participants,
    oneLine: r.topics?.one_line || null,
    decisionCount: c?.decisions ?? 0,
    actionCount: c?.actions ?? 0,
    createdAt: r.createdAt.toISOString(),
  };
}

function processingOf(r: MeetingRow): C.ProcessingState | null {
  if (r.status !== "processing" && r.status !== "error") return null;
  return { stage: (r.stage ?? (r.status === "error" ? "error" : "queued")) as C.ProcessingStage, detail: r.stageDetail, error: r.error };
}

async function toMeeting(r: MeetingRow): Promise<C.Meeting> {
  const c = (await changeCounts(r.teamId, [r.id])).get(r.id);
  return { ...toSummary(r, c), prep: prepOf(r), processing: processingOf(r), liveMeetingId: r.kind === "live" && r.status !== "planned" && r.status !== "canceled" ? r.id : null };
}

const STATUSES = ["planned", "live", "processing", "done", "error", "canceled"];
const KINDS = ["live", "upload", "discussion"];

// 커서: "heldAt ISO|id" base64url
const encodeCursor = (r: MeetingRow) => Buffer.from(`${r.heldAt.toISOString()}|${r.id}`).toString("base64url");
function decodeCursor(c: string | null): { at: Date; id: string } | null {
  if (!c) return null;
  const [at, id] = Buffer.from(c, "base64url").toString().split("|");
  const d = new Date(at);
  if (!id || Number.isNaN(d.getTime())) throw new HttpError("validation", "cursor가 이상해요");
  return { at: d, id };
}

export async function listMeetings(teamId: string, q: URLSearchParams, limit: number): Promise<C.Page<C.MeetingSummary>> {
  const status = (q.get("status") ?? "").split(",").filter((s) => STATUSES.includes(s));
  const kind = (q.get("kind") ?? "").split(",").filter((s) => KINDS.includes(s));
  const text = q.get("q")?.trim();
  const cur = decodeCursor(q.get("cursor"));
  const rows = await getDb()
    .select()
    .from(meetings)
    .where(
      and(
        eq(meetings.teamId, teamId),
        status.length ? inArray(meetings.status, status) : undefined,
        kind.length ? inArray(meetings.kind, kind) : undefined,
        text ? ilike(meetings.title, `%${escapeLike(text)}%`) : undefined,
        cur ? or(lt(meetings.heldAt, cur.at), and(eq(meetings.heldAt, cur.at), lt(meetings.id, cur.id))) : undefined,
      ),
    )
    .orderBy(desc(meetings.heldAt), desc(meetings.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const counts = await changeCounts(teamId, page.map((r) => r.id));
  return { items: page.map((r) => toSummary(r, counts.get(r.id))), nextCursor: rows.length > limit ? encodeCursor(page.at(-1)!) : null };
}

export async function getMeetingRow(teamId: string, meetingId: string): Promise<MeetingRow> {
  const [r] = await getDb().select().from(meetings).where(and(eq(meetings.teamId, teamId), eq(meetings.id, meetingId)));
  if (!r) throw new HttpError("not_found", "회의를 찾지 못했어요");
  return r;
}

export async function getMeeting(teamId: string, meetingId: string): Promise<C.Meeting> {
  return toMeeting(await getMeetingRow(teamId, meetingId));
}

// 준비 칸 검사: 고른 자료는 이 팀 것이어야 하고, 호스트는 참석자 중 한 명
async function checkPrep(teamId: string, prep: C.MeetingPrep): Promise<C.MeetingPrep> {
  if (prep.docIds.length) {
    const ok = await getDb()
      .select({ id: docs.id })
      .from(docs)
      .where(and(eq(docs.teamId, teamId), inArray(docs.id, prep.docIds), sql`${docs.status} <> 'gone'`));
    const have = new Set(ok.map((d) => d.id));
    const bad = prep.docIds.filter((d) => !have.has(d));
    if (bad.length) throw new HttpError("validation", "이 팀 자료가 아닌 것이 있어요", bad.map((d) => ({ path: "prep.docIds", message: d })));
  }
  if (prep.host && !prep.participants.includes(prep.host)) throw new HttpError("validation", "호스트는 참석자 중 한 명이어야 해요");
  return { ...prep, participants: [...new Set(prep.participants)], docIds: [...new Set(prep.docIds)] };
}

// 바로 시작의 회의 준비 (CreateMeetingReq.quick). 11/14 기헌: 네 단 회의 준비가 번거롭다
async function quickPrep(a: TeamAccess): Promise<C.MeetingPrep> {
  const db = getDb();
  const [ms, ds, [t]] = await Promise.all([
    db.select({ name: members.name }).from(members).where(and(eq(members.teamId, a.team.id), isNotNull(members.userId))).orderBy(asc(members.createdAt)),
    db.select({ id: docs.id }).from(docs).where(and(eq(docs.teamId, a.team.id), sql`${docs.status} <> 'gone'`)).orderBy(asc(docs.createdAt)),
    db.select({ d: teams.meetyDefaults }).from(teams).where(eq(teams.id, a.team.id)),
  ]);
  const participants = ms.map((m) => m.name);
  if (!participants.includes(a.member.name)) participants.unshift(a.member.name);
  const d = t?.d ?? null;
  return defaultPrep({ participants, host: a.member.name, docIds: ds.map((x) => x.id), ...(d ? { mode: d.mode as C.MeetingMode, participation: d.participation, roles: d.roles as C.MeetingPrep["roles"] } : {}) });
}

export async function createMeeting(a: TeamAccess, req: { title: string; scheduledAt?: string; prep?: Partial<C.MeetingPrep>; quick?: boolean }): Promise<C.Meeting> {
  const base = req.quick ? await quickPrep(a) : (await prepDefaults(a.team.id)).prep;
  const prep = await checkPrep(a.team.id, defaultPrep({ ...base, ...(req.prep?.mode && req.prep.participation === undefined ? { participation: MODE_PARTICIPATION[req.prep.mode] } : {}), ...req.prep }));
  const scheduledAt = req.scheduledAt ? new Date(req.scheduledAt) : null;
  const [r] = await getDb()
    .insert(meetings)
    .values({
      id: genId("mt"),
      teamId: a.team.id,
      title: req.title,
      kind: "live",
      status: "planned",
      scheduledAt,
      heldAt: scheduledAt ?? new Date(),
      participants: prep.participants,
      prep: prep as unknown as Record<string, unknown>,
      createdBy: a.member.id,
    })
    .returning();
  return toMeeting(r);
}

export async function updateMeeting(teamId: string, meetingId: string, req: { title?: string; scheduledAt?: string | null; prep?: Partial<C.MeetingPrep> }): Promise<C.Meeting> {
  const r = await getMeetingRow(teamId, meetingId);
  if (r.status !== "planned") throw new HttpError("conflict", "시작했거나 취소한 회의는 준비를 고칠 수 없어요");
  const patch: Partial<MeetingRow> = {};
  if (req.title !== undefined) patch.title = req.title;
  if (req.scheduledAt !== undefined) {
    patch.scheduledAt = req.scheduledAt ? new Date(req.scheduledAt) : null;
    patch.heldAt = patch.scheduledAt ?? r.createdAt;
  }
  if (req.prep) {
    const prep = await checkPrep(teamId, { ...prepOf(r), ...req.prep });
    patch.prep = prep as unknown as Record<string, unknown>;
    patch.participants = prep.participants;
  }
  // 상태 조건을 같이 걸어 동시에 시작된 회의를 덮지 않게
  const [u] = Object.keys(patch).length
    ? await getDb()
        .update(meetings)
        .set(patch)
        .where(and(eq(meetings.id, r.id), eq(meetings.teamId, teamId), eq(meetings.status, "planned")))
        .returning()
    : [r];
  if (!u) throw new HttpError("conflict", "회의가 이미 시작됐어요");
  return toMeeting(u);
}

export async function cancelMeeting(teamId: string, meetingId: string): Promise<void> {
  await getMeetingRow(teamId, meetingId);
  const r = await getDb()
    .update(meetings)
    .set({ status: "canceled" })
    .where(and(eq(meetings.id, meetingId), eq(meetings.teamId, teamId), eq(meetings.status, "planned")))
    .returning({ id: meetings.id });
  if (!r.length) throw new HttpError("conflict", "잡아 둔 회의만 취소할 수 있어요");
}

export async function meetingStatus(teamId: string, meetingId: string): Promise<C.MeetingStatusRes> {
  const r = await getMeetingRow(teamId, meetingId);
  return { status: r.status as C.MeetingStatus, processing: processingOf(r) };
}

// 지난 미티 회의(준비 칸이 있거나 실시간 기록이 있는 것)의 설정 + 안 끝난 안건과 할 일
export async function prepDefaults(teamId: string): Promise<C.PrepDefaults> {
  const db = getDb();
  const [last] = await db
    .select()
    .from(meetings)
    .where(and(eq(meetings.teamId, teamId), eq(meetings.kind, "live"), or(isNotNull(meetings.liveRecord), isNotNull(meetings.prep)), sql`${meetings.status} <> 'canceled'`))
    .orderBy(desc(meetings.heldAt))
    .limit(1);
  let prep: C.MeetingPrep;
  // 팀 기본값(설정 화면)이 지난 회의보다 나중에 정해졌으면 참여도, 모드, 역할은 그 값
  const [team] = await db.select({ d: teams.meetyDefaults }).from(teams).where(eq(teams.id, teamId));
  const d = team?.d ?? null;
  const teamFirst = !!d && (!last || new Date(d.updatedAt) > last.createdAt);
  const fromTeam = teamFirst && d ? { mode: d.mode as C.MeetingMode, participation: d.participation, roles: d.roles as C.MeetingPrep["roles"] } : {};
  if (last) {
    const p = prepOf(last);
    prep = defaultPrep({ participants: p.participants, host: p.host, mode: p.mode, participation: p.participation, roles: p.roles, docIds: p.docIds, ...fromTeam });
  } else {
    const ms = await db
      .select({ name: members.name })
      .from(members)
      .where(and(eq(members.teamId, teamId), isNotNull(members.userId)))
      .orderBy(asc(members.createdAt));
    prep = defaultPrep({ participants: ms.map((m) => m.name), ...fromTeam });
  }
  // 보관한 자료는 빼고
  if (prep.docIds.length) {
    const live = await db
      .select({ id: docs.id })
      .from(docs)
      .where(and(eq(docs.teamId, teamId), inArray(docs.id, prep.docIds), sql`${docs.status} <> 'gone'`));
    const keep = new Set(live.map((d) => d.id));
    prep.docIds = prep.docIds.filter((d) => keep.has(d));
  }
  // 지난 회의 뒤에 올린 자료(첫 회의면 모든 자료)는 켜 둔다. 올려 놓고 고르기를 잊어 미티가 못 보는 일이 없게
  const newer = await db
    .select({ id: docs.id })
    .from(docs)
    .where(and(eq(docs.teamId, teamId), sql`${docs.status} <> 'gone'`, last ? gt(docs.createdAt, last.createdAt) : undefined))
    .orderBy(asc(docs.createdAt));
  prep.docIds = [...new Set([...prep.docIds, ...newer.map((d) => d.id)])];
  const open = await db
    .select({ id: nodes.id, type: nodes.type, title: nodes.title, owner: nodes.owner, due: nodes.due })
    .from(nodes)
    .where(and(eq(nodes.teamId, teamId), inArray(nodes.type, ["question", "action"]), eq(nodes.status, "open")))
    .orderBy(asc(nodes.sortOrder))
    .limit(30);
  const tt = await teamTime(teamId);
  return { prep, carryOver: open.map((n) => ({ nodeId: n.id, type: n.type as "question" | "action", title: n.title, owner: n.owner, due: n.due })), lastMeetingId: last?.id ?? null, ...(tt ? { teamTime: tt } : {}) };
}

// ───────── 결과 ─────────

export async function meetingUsage(teamId: string, meetingId: string, legacy?: Record<string, unknown> | null): Promise<C.MeetingUsage | null> {
  const [r] = await getDb()
    .select({
      n: sql<number>`count(*)`.mapWith(Number),
      sttSeconds: sql<number>`coalesce(sum(case when ${usageEvents.kind} = 'stt' then ${usageEvents.seconds} else 0 end), 0)`.mapWith(Number),
      speech: sql<number>`coalesce(sum(case when ${usageEvents.kind} in ('stt','tts') then ${usageEvents.costUsd} else 0 end), 0)`.mapWith(Number),
      total: sql<number>`coalesce(sum(${usageEvents.costUsd}), 0)`.mapWith(Number),
    })
    .from(usageEvents)
    .where(and(eq(usageEvents.teamId, teamId), eq(usageEvents.meetingId, meetingId)));
  if (r.n > 0) return { minutes: r.sttSeconds / 60, modelCostUsd: r.total - r.speech, speechCostUsd: r.speech, totalCostUsd: r.total };
  // 옛 회의: 정리 단계 모델 비용만 있다
  const cost = typeof legacy?.cost_usd === "number" ? legacy.cost_usd : null;
  return cost === null ? null : { minutes: 0, modelCostUsd: cost, speechCostUsd: 0, totalCostUsd: cost };
}

// 사설(channel private)은 받는 사람에게만: to가 내 이름이거나, to가 "host"이고 내가 그 회의 호스트일 때 (회의 중 실시간 작업자와 같은 규칙)
export function visibleMeetyActions(rec: { meety?: C.MeetyAction[]; host?: string; participants?: string[] } | null, viewer: string): C.MeetyAction[] {
  const host = rec?.host ?? rec?.participants?.[0] ?? null;
  return (rec?.meety ?? []).filter((x) => x.channel !== "private" || (x.to === "host" ? host === viewer : x.to === viewer));
}

export async function meetingResult(teamId: string, meetingId: string, viewer: string): Promise<C.MeetingResult> {
  const r = await getMeetingRow(teamId, meetingId);
  if (r.status !== "done") throw new HttpError("conflict", "회의 정리가 아직 안 끝났어요");
  const rows = await getDb()
    .select()
    .from(commits)
    .where(and(eq(commits.teamId, teamId), eq(commits.meetingId, meetingId)))
    .orderBy(asc(commits.seq));
  const byCommit = await changesOf(teamId, rows);
  const changes = rows.flatMap((c) => (c.reverted ? [] : (byCommit.get(c.id) ?? [])));
  const rec = (r.liveRecord ?? null) as { checklist?: C.ChecklistItem[]; meety?: C.MeetyAction[]; host?: string; participants?: string[] } | null;
  const actions = new Map<string, C.ResultAction>();
  for (const ch of changes)
    if (ch.node.type === "action")
      actions.set(ch.node.id, { nodeId: ch.node.id, title: ch.node.title, owner: ch.node.owner, due: ch.node.due, status: ch.node.status === "done" ? "done" : "open", review: ch.review });
  return {
    meetingId,
    oneLine: r.topics?.one_line ?? "",
    topics: r.topics?.topics ?? [],
    checklist: rec?.checklist ?? [],
    decisions: changes.filter((c) => c.node.type !== "action"),
    actions: [...actions.values()],
    pendingReview: rows.filter((c) => c.status === "pending" && !c.reverted).length,
    meetyActions: visibleMeetyActions(rec, viewer),
    usage: await meetingUsage(teamId, meetingId, r.usage),
  };
}

export async function listUtterances(teamId: string, meetingId: string, cursor: string | null, limit: number): Promise<C.Page<C.Utterance>> {
  await getMeetingRow(teamId, meetingId);
  const after = cursor && /^-?\d+$/.test(cursor) ? Number(cursor) : null;
  const rows = await getDb()
    .select({ id: sources.id, idx: sources.idx, speaker: sources.speaker, speakerLabel: sources.speakerLabel, text: sources.text, at: sources.at, createdAt: sources.createdAt })
    .from(sources)
    .where(and(eq(sources.teamId, teamId), eq(sources.meetingId, meetingId), eq(sources.kind, "utterance"), after !== null ? gt(sources.idx, after) : undefined))
    .orderBy(asc(sources.idx))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  return {
    items: page.map((u) => ({
      id: u.id,
      idx: u.idx,
      speaker: u.speaker,
      speakerLabel: u.speakerLabel,
      speakerTemp: !!u.speakerLabel && u.speaker === u.speakerLabel,
      text: u.text,
      at: (u.at ?? u.createdAt)?.toISOString() ?? null,
    })),
    nextCursor: rows.length > limit ? String(page.at(-1)!.idx) : null,
  };
}
