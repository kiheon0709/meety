// GET usage, PATCH limits 응답 만들기
import { and, desc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import type * as C from "./api-contract";
import { getDb, schema } from "./db";
import { HttpError } from "./http";
import { monthRange, monthTotals, serverMaxLimits, teamLimits } from "./usage";

const { usageEvents, meetings } = schema;

export async function usageReport(teamId: string, month?: string): Promise<C.UsageRes> {
  const r = monthRange(month);
  const [limits, used] = await Promise.all([teamLimits(teamId), monthTotals(teamId, r.start, r.end)]);
  const inMonth = and(eq(usageEvents.teamId, teamId), gte(usageEvents.at, r.start), lt(usageEvents.at, r.end));
  const db = getDb();
  const kinds = await db
    .select({ kind: usageEvents.kind, cost: sql<number>`sum(${usageEvents.costUsd})`.mapWith(Number), n: sql<number>`sum(${usageEvents.calls})`.mapWith(Number) })
    .from(usageEvents)
    .where(inMonth)
    .groupBy(usageEvents.kind);
  // 회의 중 모델 호출을 쓰임마다 (2026-11-10 뒤 회의부터 role이 있다)
  const roles = await db
    .select({
      role: usageEvents.role,
      cost: sql<number>`sum(${usageEvents.costUsd})`.mapWith(Number),
      n: sql<number>`sum(${usageEvents.calls})`.mapWith(Number),
      inTok: sql<number>`sum(${usageEvents.inputTokens})`.mapWith(Number),
      outTok: sql<number>`sum(${usageEvents.outputTokens})`.mapWith(Number),
    })
    .from(usageEvents)
    .where(and(inMonth, eq(usageEvents.kind, "live_model"), sql`${usageEvents.role} is not null`))
    .groupBy(usageEvents.role)
    .orderBy(desc(sql`sum(${usageEvents.costUsd})`));
  const shares = await db
    .select({ kind: usageEvents.meetyRole, cost: sql<number>`sum(${usageEvents.costUsd})`.mapWith(Number), n: sql<number>`sum(${usageEvents.calls})`.mapWith(Number) })
    .from(usageEvents)
    .where(and(inMonth, eq(usageEvents.kind, "live_model"), sql`${usageEvents.meetyRole} is not null`))
    .groupBy(usageEvents.meetyRole)
    .orderBy(desc(sql`sum(${usageEvents.costUsd})`));
  const per = await db
    .select({
      meetingId: usageEvents.meetingId,
      sttSeconds: sql<number>`coalesce(sum(case when ${usageEvents.kind} = 'stt' then ${usageEvents.seconds} else 0 end), 0)`.mapWith(Number),
      speech: sql<number>`coalesce(sum(case when ${usageEvents.kind} in ('stt','tts') then ${usageEvents.costUsd} else 0 end), 0)`.mapWith(Number),
      total: sql<number>`coalesce(sum(${usageEvents.costUsd}), 0)`.mapWith(Number),
    })
    .from(usageEvents)
    .where(and(inMonth, sql`${usageEvents.meetingId} is not null`))
    .groupBy(usageEvents.meetingId);
  const ids = per.map((p) => p.meetingId!);
  const ms = ids.length
    ? await db
        .select({ id: meetings.id, title: meetings.title, heldAt: meetings.heldAt })
        .from(meetings)
        .where(and(eq(meetings.teamId, teamId), inArray(meetings.id, ids)))
        .orderBy(desc(meetings.heldAt))
    : [];
  const byId = new Map(per.map((p) => [p.meetingId!, p]));
  return {
    month: r.month,
    limits,
    used,
    remaining: { meetingMinutes: Math.max(0, limits.monthlyMeetingMinutes - used.meetingMinutes), costUsd: Math.max(0, limits.monthlyCostUsd - used.totalCostUsd) },
    byMeeting: ms.map((m) => {
      const p = byId.get(m.id)!;
      return { meetingId: m.id, title: m.title, heldAt: m.heldAt.toISOString(), usage: { minutes: p.sttSeconds / 60, modelCostUsd: p.total - p.speech, speechCostUsd: p.speech, totalCostUsd: p.total } };
    }),
    byKind: kinds.map((k) => ({ kind: k.kind as C.UsageKind, costUsd: k.cost, count: k.n })),
    byRole: roles.map((x) => ({ role: x.role!, costUsd: x.cost, calls: x.n, inputTokens: x.inTok, outputTokens: x.outTok })),
    byMeetyRole: shares.map((x) => ({ kind: x.kind as C.MeetyRoleShare, costUsd: x.cost, calls: x.n })),
  };
}

export async function updateLimits(teamId: string, req: C.UpdateLimitsReq): Promise<C.TeamLimits> {
  const max = serverMaxLimits();
  const over = (Object.keys(req) as (keyof C.TeamLimits)[]).filter((k) => req[k] !== undefined && req[k]! > max[k]);
  if (over.length) throw new HttpError("validation", "요금제 상한보다 높게 둘 수 없어요", over.map((k) => ({ path: k, message: `최대 ${max[k]}` })));
  const patch: Partial<typeof schema.teams.$inferInsert> = {};
  if (req.monthlyMeetingMinutes !== undefined) patch.limitMonthlyMinutes = req.monthlyMeetingMinutes;
  if (req.monthlyCostUsd !== undefined) patch.limitMonthlyCostUsd = req.monthlyCostUsd;
  if (req.perMeetingCostUsd !== undefined) patch.limitMeetingCostUsd = req.perMeetingCostUsd;
  if (Object.keys(patch).length) await getDb().update(schema.teams).set(patch).where(eq(schema.teams.id, teamId));
  return teamLimits(teamId);
}
