// 팀별 접근 권한. 라우트는 맨 먼저 requireMember(headers, teamId)를 부르고, 이후 조회는 그 teamId로만 한다.
// 다른 팀 것은 404 (있는지 알려 주지 않음), 역할이 모자라면 403.
import { and, eq } from "drizzle-orm";
import { getSessionUser, type SessionUser } from "./auth";
import { getDb, schema } from "./db";
import { HttpError } from "./http";

export type MemberRow = typeof schema.members.$inferSelect;
export type TeamRow = typeof schema.teams.$inferSelect;

export interface TeamAccess {
  user: SessionUser;
  member: MemberRow;
  team: TeamRow;
}

export async function requireUser(headers: Headers): Promise<SessionUser> {
  const u = await getSessionUser(headers);
  if (!u) throw new HttpError("unauthorized", "로그인이 필요해요");
  return u;
}

// 이 사용자가 이 팀 멤버인지. 아니면 null
export async function findMembership(userId: string, teamId: string): Promise<{ member: MemberRow; team: TeamRow } | null> {
  const rows = await getDb()
    .select({ member: schema.members, team: schema.teams })
    .from(schema.members)
    .innerJoin(schema.teams, eq(schema.teams.id, schema.members.teamId))
    .where(and(eq(schema.members.teamId, teamId), eq(schema.members.userId, userId)))
    .limit(1);
  return rows[0] ?? null;
}

export async function requireMember(headers: Headers, teamId: string): Promise<TeamAccess> {
  const user = await requireUser(headers);
  const m = await findMembership(user.id, teamId);
  if (!m) throw new HttpError("not_found", "팀을 찾지 못했어요");
  return { user, ...m };
}

export async function requireOwner(headers: Headers, teamId: string): Promise<TeamAccess> {
  const a = await requireMember(headers, teamId);
  if (a.member.role !== "owner") throw new HttpError("forbidden", "팀장만 할 수 있어요");
  return a;
}
