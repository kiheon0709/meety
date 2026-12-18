// 베타 팀 시간 한도 (MEETY_TEAM_MAX_MINUTES): 팀이 쓴 실시간 회의 시간(teams.live_seconds_used)과 남은 시간.
// 더하기는 회의가 끝날 때 한 번 (live-store.ts createMeeting, endEmpty: live였던 회의 행의 시작부터 끝까지)
import { eq, sql } from "drizzle-orm";
import type { TeamTime } from "./api-contract";
import { getDb, schema } from "./db";
import { teamMaxMinutes } from "../lib/live/time-limit";

type Db = Pick<ReturnType<typeof getDb>, "select" | "update">;

// 한도가 없으면 null
export async function teamTime(teamId: string, db: Db = getDb()): Promise<TeamTime | null> {
  const max = teamMaxMinutes();
  if (!max) return null;
  const [t] = await db.select({ used: schema.teams.liveSecondsUsed }).from(schema.teams).where(eq(schema.teams.id, teamId));
  const used = t?.used ?? 0;
  return { totalMinutes: max, usedSeconds: used, leftSeconds: Math.max(0, Math.round(max * 60 - used)) };
}

// 끝난 회의 하나의 시간을 팀에 더한다 (한도가 없어도 센다: 나중에 켜도 그때까지 쓴 시간이 맞게)
export async function chargeLiveTime(db: Db, teamId: string, startedAt: Date | null, endedAt: Date): Promise<void> {
  if (!startedAt) return;
  const secs = Math.max(0, Math.round((endedAt.getTime() - startedAt.getTime()) / 1000));
  if (!secs) return;
  await db
    .update(schema.teams)
    .set({ liveSecondsUsed: sql`${schema.teams.liveSecondsUsed} + ${secs}` })
    .where(eq(schema.teams.id, teamId));
}
