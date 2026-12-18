// 팀 사용량과 한도. 모델, 받아쓰기, 목소리 비용이 날 때마다 recordUsage로 한 줄씩 쌓고, 월 합계는 그 표에서 센다.
// 한 달은 Asia/Seoul 기준 1일 00:00부터.
import { and, eq, gte, isNotNull, lt, ne, sql } from "drizzle-orm";
import type { MeetyTag } from "../lib/live/llm";
import type { MeetyRoleShare as ContractShare, TeamLimits, UsageKind } from "./api-contract";
import { getDb, schema } from "./db";
import { HttpError, QuotaError } from "./http";
import { teamTime } from "./team-time";

const KST_MS = 9 * 60 * 60 * 1000;

// "2026-11" → [그달 1일 00:00 KST, 다음 달 1일 00:00 KST) (UTC Date)
export function monthRange(month?: string, now = new Date()): { month: string; start: Date; end: Date } {
  let y: number, m: number;
  if (month) {
    const r = /^(\d{4})-(\d{2})$/.exec(month);
    if (!r || +r[2] < 1 || +r[2] > 12) throw new HttpError("validation", "month는 YYYY-MM 꼴이에요");
    y = +r[1];
    m = +r[2];
  } else {
    const k = new Date(now.getTime() + KST_MS);
    y = k.getUTCFullYear();
    m = k.getUTCMonth() + 1;
  }
  const start = new Date(Date.UTC(y, m - 1, 1) - KST_MS);
  const end = new Date(Date.UTC(y, m, 1) - KST_MS);
  return { month: `${y}-${String(m).padStart(2, "0")}`, start, end };
}

// 서버 상한 (요금제). 팀 한도는 이보다 높게 못 둔다
export function serverMaxLimits(): TeamLimits {
  return {
    monthlyMeetingMinutes: Number(process.env.MEETY_MAX_MONTHLY_MINUTES ?? 3000),
    monthlyCostUsd: Number(process.env.MEETY_MAX_MONTHLY_COST_USD ?? 100),
    perMeetingCostUsd: Number(process.env.MEETY_MAX_MEETING_COST_USD ?? 5),
  };
}

export interface UsageInput {
  teamId: string;
  meetingId?: string | null;
  kind: UsageKind;
  model?: string | null;
  inputTokens?: number;
  outputTokens?: number;
  seconds?: number; // stt는 회의 소리 길이. 한 달 회의 시간은 stt 초를 더해 센다
  costUsd: number;
}

export async function recordUsage(u: UsageInput): Promise<void> {
  if (!(u.costUsd >= 0) || !Number.isFinite(u.costUsd)) throw new Error("costUsd는 0 이상 숫자여야 해요");
  await getDb()
    .insert(schema.usageEvents)
    .values({
      teamId: u.teamId,
      meetingId: u.meetingId ?? null,
      kind: u.kind,
      model: u.model ?? null,
      inputTokens: Math.max(0, Math.round(u.inputTokens ?? 0)),
      outputTokens: Math.max(0, Math.round(u.outputTokens ?? 0)),
      seconds: Math.max(0, u.seconds ?? 0),
      costUsd: u.costUsd,
    });
}

// 작업자가 회의를 닫을 때 모델 비용을 남길지. 작업자가 화면의 끝(ended)을 봤거나, 두뇌가 끝났으면 (11/10: 말로 끝내고 폰이 먼저 떠나면
// 작업자는 ended를 못 보고 5분 쉬다가 닫아서 비용이 빠졌다). 끝나지 않은 회의는 이어받은 작업자가 끝날 때 센다
// 앞단 결정(decide) 호출은 두뇌가 m.stats와 따로 쌓는다(m.decideStats). 여기서 한 번씩 붙여 같이 남긴다 (12/8 전에는 빠져서 비용이 덜 세였다).
// 쓰임 이름은 두뇌 /state의 byRole처럼 decide로 바꿔 watch 호출 수에 안 섞이게 한다. 두뇌가 든 기록은 안 바꾼다
export function liveStatsToRecord<S extends { role: string }>(
  workerSawEnd: boolean,
  brain: { ended: boolean; stats: S[]; decideStats?: S[] } | undefined,
): (Omit<S, "role"> & { role: string })[] | null {
  if (!brain) return null;
  if (!(workerSawEnd || brain.ended)) return null;
  return brain.decideStats?.length ? [...brain.stats, ...brain.decideStats.map((s) => ({ ...s, role: "decide" }))] : brain.stats;
}

// 회의 중 모델 호출이 미티의 어느 역할 몫인가.
// 1) 두뇌가 호출에 단 표시(stat.meety, src/lib/live/llm.ts MeetyTag)가 있으면 그것 (12/8 개선 루프 H8)
//      역할 일곱: conflict, owner_gap, research, feedback, structure, quiet_member, suggest
//      answer: 부르면 답하기 / checklist: 회의 끝 체크리스트 / summary: 회의 뒤 정리 / shared: 여러 역할이 같이 쓴 판단과 메모(watch, decide, 상태 메모, 1분 요약)
//      역할 빈칸(owner_gap)과 조용한 멤버(quiet_member)는 따로 부르는 모델이 없어서(코드 규칙과 watch 판단) 줄이 안 생긴다. 0원이라는 뜻이 아니라 몫이 shared 안에 있다
// 2) 표시가 없는 옛 기록은 전처럼 라우팅 줄(stat.route)로 (두뇌 11차, 라우팅 역할별 줄)
//      research, suggest, structure: 그 역할 / lead: 부름 대답(answer) / watch, decide, state, summarize: shared
// 3) 그 밖은 나눌 수 없다(unattributed): 표시도 줄도 없는 speak와 verify, 이어받기 전 작업자 비용 합계
const TAG_NAMES: Record<MeetyTag, true> = { conflict: true, owner_gap: true, research: true, feedback: true, structure: true, quiet_member: true, suggest: true, answer: true, checklist: true, summary: true, shared: true };
export type MeetyRoleShare = MeetyTag | "unattributed";
// API 계약(api-contract.ts MeetyRoleShare)이 여기서 적는 몫과 같은 이름을 담는지 타입으로 맞춰 본다. 한쪽만 고치면 여기서 tsc가 막는다
const contractInSync: [MeetyRoleShare] extends [ContractShare] ? ([ContractShare] extends [MeetyRoleShare] ? true : never) : never = true;
void contractInSync;
export const MEETY_ROLE_SHARES: MeetyRoleShare[] = [...(Object.keys(TAG_NAMES) as MeetyTag[]), "unattributed"];
const isTag = (x: string | undefined): x is MeetyTag => !!x && Object.prototype.hasOwnProperty.call(TAG_NAMES, x);
export function meetyRoleOf(s: { role: string; route?: string; model?: string; meety?: string }): MeetyRoleShare {
  if (s.model === "restored") return "unattributed"; // 이어받기 전 작업자 비용 합계
  if (isTag(s.meety)) return s.meety;
  if (s.route === "research" || s.route === "suggest" || s.route === "structure") return s.route;
  if (s.route === "lead") return "answer";
  if (s.route === "decide" || s.route === "state" || s.role === "watch" || s.role === "summarize") return "shared";
  return "unattributed";
}

// 회의 중 모델 비용을 쓰임(role: watch, speak, verify …), 미티 역할 몫, 모델마다 한 줄로 묶어 남긴다. 회의가 끝날 때 실시간 작업자가 부른다
export async function recordLiveUsage(
  teamId: string,
  meetingId: string,
  stats: { role: string; route?: string; meety?: string; model: string; modelId?: string; input: number; output: number; cacheRead: number; cacheWrite: number; cost: number }[],
): Promise<void> {
  const groups = new Map<string, { role: string; meetyRole: MeetyRoleShare; model: string; calls: number; inputTokens: number; outputTokens: number; costUsd: number }>();
  for (const s of stats) {
    const model = s.modelId ?? s.model;
    const meetyRole = meetyRoleOf(s);
    const k = `${s.role}\u0000${meetyRole}\u0000${model}`;
    const g = groups.get(k) ?? { role: s.role, meetyRole, model, calls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 };
    g.calls++;
    g.inputTokens += s.input + s.cacheRead + s.cacheWrite;
    g.outputTokens += s.output;
    g.costUsd += Number.isFinite(s.cost) ? Math.max(0, s.cost) : 0;
    groups.set(k, g);
  }
  if (!groups.size) return;
  await getDb()
    .insert(schema.usageEvents)
    .values([...groups.values()].map((g) => ({ teamId, meetingId, kind: "live_model", role: g.role, meetyRole: g.meetyRole, calls: g.calls, model: g.model, inputTokens: Math.round(g.inputTokens), outputTokens: Math.round(g.outputTokens), costUsd: g.costUsd })));
}

export interface MonthTotals {
  meetingMinutes: number;
  modelCostUsd: number;
  speechCostUsd: number;
  totalCostUsd: number;
}

export async function monthTotals(teamId: string, start: Date, end: Date): Promise<MonthTotals> {
  const [r] = await getDb()
    .select({
      sttSeconds: sql<number>`coalesce(sum(case when ${schema.usageEvents.kind} = 'stt' then ${schema.usageEvents.seconds} else 0 end), 0)`.mapWith(Number),
      speech: sql<number>`coalesce(sum(case when ${schema.usageEvents.kind} in ('stt','tts') then ${schema.usageEvents.costUsd} else 0 end), 0)`.mapWith(Number),
      total: sql<number>`coalesce(sum(${schema.usageEvents.costUsd}), 0)`.mapWith(Number),
    })
    .from(schema.usageEvents)
    .where(and(eq(schema.usageEvents.teamId, teamId), gte(schema.usageEvents.at, start), lt(schema.usageEvents.at, end)));
  return { meetingMinutes: r.sttSeconds / 60, modelCostUsd: r.total - r.speech, speechCostUsd: r.speech, totalCostUsd: r.total };
}

export async function teamLimits(teamId: string): Promise<TeamLimits> {
  const [t] = await getDb()
    .select({ a: schema.teams.limitMonthlyMinutes, b: schema.teams.limitMonthlyCostUsd, c: schema.teams.limitMeetingCostUsd })
    .from(schema.teams)
    .where(eq(schema.teams.id, teamId));
  if (!t) throw new HttpError("not_found", "팀을 찾지 못했어요");
  const max = serverMaxLimits();
  return {
    monthlyMeetingMinutes: Math.min(t.a, max.monthlyMeetingMinutes),
    monthlyCostUsd: Math.min(t.b, max.monthlyCostUsd),
    perMeetingCostUsd: Math.min(t.c, max.perMeetingCostUsd),
  };
}

// 이 팀의 회의 하나 비용 상한 (실시간 두뇌가 budgetUsd 기본값으로 쓴다)
export async function meetingBudgetUsd(teamId: string): Promise<number> {
  return (await teamLimits(teamId)).perMeetingCostUsd;
}

// 한 달 비용 한도. 회의록 올리기, 자료 올리기 전에 부른다
export async function assertWithinMonthlyCost(teamId: string, now = new Date()): Promise<void> {
  const { start, end } = monthRange(undefined, now);
  const [limits, used] = await Promise.all([teamLimits(teamId), monthTotals(teamId, start, end)]);
  if (used.totalCostUsd >= limits.monthlyCostUsd)
    throw new QuotaError("이번 달 비용 한도에 닿았어요", { kind: "model_cost", limit: limits.monthlyCostUsd, used: round(used.totalCostUsd), resetsAt: end.toISOString() });
}

// 베타: 한 팀이 열 수 있는 실시간 회의 수 (MEETY_MAX_MEETINGS_PER_TEAM). 없거나 0이면 제한 없음
export function maxMeetingsPerTeam(): number {
  const n = Number(process.env.MEETY_MAX_MEETINGS_PER_TEAM);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

// 실시간 회의 시작 전에 부른다 (화면의 시작 라우트, Discord 봇). 베타 팀 시간, 베타 회의 수, 한 달 회의 시간과 비용을 본다
export async function assertCanStartMeeting(teamId: string, now = new Date()): Promise<void> {
  const tt = await teamTime(teamId);
  // 5초도 안 남았으면 다 쓴 것으로 (열자마자 끝난다)
  if (tt && tt.leftSeconds <= 5) throw new QuotaError("베타 시간을 다 썼어요", { kind: "team_minutes", limit: tt.totalMinutes, used: round(tt.usedSeconds / 60), resetsAt: null });
  const maxCount = maxMeetingsPerTeam();
  if (maxCount) {
    const m = schema.meetings;
    const [{ n }] = await getDb()
      .select({ n: sql<number>`count(*)::int` })
      .from(m)
      .where(and(eq(m.teamId, teamId), eq(m.kind, "live"), isNotNull(m.startedAt), ne(m.status, "canceled"))); // 사람이 많아 못 연 회의(canceled)는 안 센다
    if (n >= maxCount) throw new QuotaError(`베타는 팀마다 회의를 ${maxCount}번까지 열 수 있어요`, { kind: "meeting_count", limit: maxCount, used: n, resetsAt: null });
  }
  const { start, end } = monthRange(undefined, now);
  const [limits, used] = await Promise.all([teamLimits(teamId), monthTotals(teamId, start, end)]);
  if (used.meetingMinutes >= limits.monthlyMeetingMinutes)
    throw new QuotaError("이번 달 회의 시간을 다 썼어요", { kind: "meeting_minutes", limit: limits.monthlyMeetingMinutes, used: round(used.meetingMinutes), resetsAt: end.toISOString() });
  if (used.totalCostUsd >= limits.monthlyCostUsd)
    throw new QuotaError("이번 달 비용 한도에 닿았어요", { kind: "model_cost", limit: limits.monthlyCostUsd, used: round(used.totalCostUsd), resetsAt: end.toISOString() });
}

const round = (n: number) => Math.round(n * 10000) / 10000;
