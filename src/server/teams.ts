// 나, 팀, 멤버, 초대. 라우트는 권한 확인(authz.ts) 뒤에 이 함수들을 부른다.
import { log } from "./log";
import { sendMail } from "./mail";
import { createHash, randomBytes } from "node:crypto";
import { and, asc, count, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type * as C from "./api-contract";
import type { SessionUser } from "./auth";
import type { MemberRow, TeamAccess, TeamRow } from "./authz";
import { getDb, schema } from "./db";
import { seal } from "@/lib/integrations/crypto";
import { HttpError } from "./http";
import { teamLimits } from "./usage";
import { teamTime } from "./team-time";
import { NO_VOICE, deleteVoicePrint, voiceStatuses } from "./voices";

const { teams, members, invites, users } = schema;

export function genId(prefix: string): string {
  return `${prefix}_${randomBytes(9).toString("base64url").replace(/[-_]/g, "x").toLowerCase()}`;
}

export const COLORS = ["sky", "violet", "emerald", "amber", "rose", "teal", "indigo", "orange"];

// ───────── 나 ─────────

export async function getMe(user: SessionUser): Promise<C.MeRes> {
  const [u] = await getDb().select().from(users).where(eq(users.id, user.id));
  return { user: { id: u.id, email: u.email, name: u.name, createdAt: u.createdAt.toISOString() }, teams: await listMyTeams(user.id) };
}

export async function updateMe(user: SessionUser, req: C.UpdateMeReq): Promise<C.MeRes> {
  if (req.name !== undefined) await getDb().update(users).set({ name: req.name, updatedAt: new Date() }).where(eq(users.id, user.id));
  return getMe(user);
}

// ───────── 팀 ─────────

async function memberCounts(teamIds: string[]): Promise<Map<string, number>> {
  if (!teamIds.length) return new Map();
  const rows = await getDb().select({ teamId: members.teamId, n: count() }).from(members).where(and(inArray(members.teamId, teamIds), isNull(members.removedAt))).groupBy(members.teamId);
  return new Map(rows.map((r) => [r.teamId, r.n]));
}

function toSummary(team: TeamRow, me: MemberRow, memberCount: number): C.TeamSummary {
  return { id: team.id, name: team.name, myRole: me.role as C.TeamRole, myMemberId: me.id, memberCount, createdAt: team.createdAt.toISOString() };
}

export async function listMyTeams(userId: string): Promise<C.TeamSummary[]> {
  const rows = await getDb()
    .select({ team: teams, member: members })
    .from(members)
    .innerJoin(teams, eq(teams.id, members.teamId))
    .where(eq(members.userId, userId))
    .orderBy(asc(teams.createdAt));
  const counts = await memberCounts(rows.map((r) => r.team.id));
  return rows.map((r) => toSummary(r.team, r.member, counts.get(r.team.id) ?? 1));
}

export async function toTeam(team: TeamRow, me: MemberRow): Promise<C.Team> {
  const counts = await memberCounts([team.id]);
  return {
    ...toSummary(team, me, counts.get(team.id) ?? 1),
    settings: {
      approvalMode: team.approvalMode as C.ApprovalMode,
      approvalCount: team.approvalCount,
      reviewHours: team.reviewHours,
      discordWebhookSet: !!team.discordWebhook,
      meety: (team.meetyDefaults as C.MeetyDefaults | null) ?? null,
      voice: (team.ttsVoice as C.TtsVoice | null) ?? null,
    },
    limits: await teamLimits(team.id),
    teamTime: await teamTime(team.id),
  };
}

export async function createTeam(user: SessionUser, req: C.CreateTeamReq): Promise<C.Team> {
  const db = getDb();
  const { team, member } = await db.transaction(async (tx) => {
    const [team] = await tx.insert(teams).values({ id: genId("tm"), name: req.name }).returning();
    const [member] = await tx
      .insert(members)
      .values({ id: genId("m"), teamId: team.id, userId: user.id, name: req.myName ?? user.name, role: "owner", color: COLORS[0] })
      .returning();
    return { team, member };
  });
  return toTeam(team, member);
}

export const webhookAad = (teamId: string) => `team:${teamId}:discord_webhook`;

export const DISCORD_WEBHOOK = /^https:\/\/(discord|discordapp)\.com\/api\/webhooks\/\d+\/[\w-]+$/;

export async function updateTeam(a: TeamAccess, req: C.UpdateTeamReq): Promise<C.Team> {
  const patch: Partial<TeamRow> = {};
  if (req.name !== undefined) patch.name = req.name;
  if (req.approvalMode !== undefined) patch.approvalMode = req.approvalMode;
  if (req.approvalCount !== undefined) patch.approvalCount = req.approvalCount;
  if (req.reviewHours !== undefined) patch.reviewHours = req.reviewHours;
  if (req.discordWebhook !== undefined) {
    if (req.discordWebhook !== null && !DISCORD_WEBHOOK.test(req.discordWebhook)) throw new HttpError("validation", "디스코드 웹훅 주소가 아니에요");
    // 웹훅 주소는 그 자체가 쓰기 열쇠라 암호화해 둔다 (연동 토큰과 같은 열쇠, aad에 팀 id)
    patch.discordWebhook = req.discordWebhook === null ? null : seal(req.discordWebhook, webhookAad(a.team.id));
  }
  if (req.meety !== undefined) {
    if (req.meety === null) patch.meetyDefaults = null;
    else {
      // 빠진 칸은 지금 새 회의에 채워질 값 그대로
      const { prepDefaults } = await import("./meetings");
      const now = (await prepDefaults(a.team.id)).prep;
      patch.meetyDefaults = { mode: req.meety.mode ?? now.mode, participation: req.meety.participation ?? now.participation, roles: req.meety.roles ?? now.roles, updatedAt: new Date().toISOString() };
    }
  }
  if (req.voice !== undefined) patch.ttsVoice = req.voice;
  const [team] = Object.keys(patch).length ? await getDb().update(teams).set(patch).where(eq(teams.id, a.team.id)).returning() : [a.team];
  return toTeam(team, a.member);
}

// ───────── 멤버 ─────────

export async function listMembers(teamId: string): Promise<C.Member[]> {
  const rows = await getDb()
    .select({ m: members, email: users.email })
    .from(members)
    .leftJoin(users, eq(users.id, members.userId))
    .where(and(eq(members.teamId, teamId), isNull(members.removedAt)))
    .orderBy(asc(members.createdAt), asc(members.id));
  const voices = await voiceStatuses(teamId);
  return rows.map((r) => toMember(r.m, r.email, voices.get(r.m.id) ?? NO_VOICE));
}

export function toMember(m: MemberRow, email: string | null, voice: C.VoiceStatus = NO_VOICE): C.Member {
  return { id: m.id, teamId: m.teamId, userId: m.userId, name: m.name, email: m.userId ? email : null, role: m.role as C.TeamRole, color: m.color, voice, createdAt: m.createdAt.toISOString() };
}

async function getTeamMember(teamId: string, memberId: string): Promise<MemberRow> {
  const [m] = await getDb().select().from(members).where(and(eq(members.id, memberId), eq(members.teamId, teamId)));
  if (!m) throw new HttpError("not_found", "멤버를 찾지 못했어요");
  return m;
}

async function nameTaken(teamId: string, name: string, exceptId?: string): Promise<boolean> {
  const rows = await getDb().select({ id: members.id }).from(members).where(and(eq(members.teamId, teamId), eq(members.name, name)));
  return rows.some((r) => r.id !== exceptId);
}

export async function addGuestMember(teamId: string, req: C.AddGuestMemberReq): Promise<C.Member> {
  // 뺐던 이름을 다시 더하면 그 줄을 되살린다 (같은 이름 줄이 둘이 되지 않게)
  const [gone] = await getDb()
    .update(members)
    .set({ removedAt: null })
    .where(and(eq(members.teamId, teamId), eq(members.name, req.name), isNotNull(members.removedAt)))
    .returning();
  if (gone) return toMember(gone, null);
  if (await nameTaken(teamId, req.name)) throw new HttpError("conflict", "같은 이름의 멤버가 있어요");
  const [{ n }] = await getDb().select({ n: count() }).from(members).where(eq(members.teamId, teamId));
  const [m] = await getDb()
    .insert(members)
    .values({ id: genId("m"), teamId, userId: null, name: req.name, role: "member", color: COLORS[n % COLORS.length] })
    .returning();
  return toMember(m, null);
}

async function ownerCount(teamId: string): Promise<number> {
  const [{ n }] = await getDb()
    .select({ n: count() })
    .from(members)
    .where(and(eq(members.teamId, teamId), eq(members.role, "owner"), sql`${members.userId} is not null`));
  return n;
}

export async function updateMember(a: TeamAccess, memberId: string, req: C.UpdateMemberReq): Promise<C.Member> {
  const target = await getTeamMember(a.team.id, memberId);
  const isOwner = a.member.role === "owner";
  const isSelf = target.id === a.member.id;
  const patch: Partial<MemberRow> = {};
  if (req.name !== undefined) {
    if (!isOwner && !isSelf) throw new HttpError("forbidden", "다른 멤버 이름은 팀장만 바꿀 수 있어요");
    if (await nameTaken(a.team.id, req.name, target.id)) throw new HttpError("conflict", "같은 이름의 멤버가 있어요");
    patch.name = req.name;
  }
  if (req.role !== undefined && req.role !== target.role) {
    if (!isOwner) throw new HttpError("forbidden", "역할은 팀장만 바꿀 수 있어요");
    if (req.role === "owner" && !target.userId) throw new HttpError("conflict", "계정 없는 멤버는 팀장이 될 수 없어요");
    if (req.role === "member" && target.role === "owner" && (await ownerCount(a.team.id)) <= 1) throw new HttpError("conflict", "팀장이 한 명은 있어야 해요");
    patch.role = req.role;
  }
  const [m] = Object.keys(patch).length ? await getDb().update(members).set(patch).where(eq(members.id, target.id)).returning() : [target];
  const [u] = m.userId ? await getDb().select({ email: users.email }).from(users).where(eq(users.id, m.userId)) : [];
  return toMember(m, u?.email ?? null, (await voiceStatuses(a.team.id)).get(m.id));
}

// 내보내기, 나가기. 멤버 행은 지우지 않고 계정 연결을 끊고 뺀 때를 적는다 (지난 회의 발화, 할 일, 댓글이 그 이름으로 남게).
// 뺀 멤버는 목록, 인원 수, 초대의 이어받을 자리에서 안 보인다 (11/15: 빼도 새로고침하면 다시 보였다). 목소리 지문은 지운다.
export async function removeMember(a: TeamAccess, memberId: string): Promise<void> {
  const target = await getTeamMember(a.team.id, memberId);
  const isSelf = target.id === a.member.id;
  if (!isSelf && a.member.role !== "owner") throw new HttpError("forbidden", "팀장만 다른 멤버를 내보낼 수 있어요");
  if (target.role === "owner" && target.userId && (await ownerCount(a.team.id)) <= 1) throw new HttpError("conflict", "마지막 팀장은 나갈 수 없어요. 다른 사람을 팀장으로 먼저 정해 주세요");
  await getDb().update(members).set({ userId: null, role: "member", removedAt: new Date() }).where(eq(members.id, target.id));
  await deleteVoicePrint(a.team.id, target.id);
  await (await import("./notion")).dropNotionIfInstalledBy(a.team.id, target.id); // 그 사람이 연결한 노션 토큰
}

// ───────── 초대 ─────────

export const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");

function toInvite(r: typeof invites.$inferSelect): C.Invite {
  return {
    id: r.id,
    teamId: r.teamId,
    role: r.role as C.TeamRole,
    email: r.email,
    createdBy: r.createdBy ?? "",
    expiresAt: r.expiresAt.toISOString(),
    maxUses: r.maxUses,
    uses: r.uses,
    revoked: !!r.revokedAt,
    createdAt: r.createdAt.toISOString(),
  };
}

export async function listInvites(teamId: string): Promise<C.Invite[]> {
  const rows = await getDb().select().from(invites).where(eq(invites.teamId, teamId)).orderBy(asc(invites.createdAt));
  return rows.map(toInvite);
}

export function appUrl(): string {
  return (process.env.APP_URL ?? process.env.BETTER_AUTH_URL ?? "http://localhost:3205").replace(/\/$/, "");
}

export async function createInvite(a: TeamAccess, req: C.CreateInviteReq): Promise<C.CreateInviteRes> {
  const token = randomBytes(24).toString("base64url");
  const hours = req.expiresInHours ?? 168;
  const [r] = await getDb()
    .insert(invites)
    .values({
      id: genId("inv"),
      teamId: a.team.id,
      tokenHash: hashToken(token),
      role: req.role ?? "member",
      email: req.email?.trim().toLowerCase() ?? null,
      createdBy: a.member.id,
      expiresAt: new Date(Date.now() + hours * 3600_000),
      maxUses: req.maxUses ?? null,
    })
    .returning();
  const url = `${appUrl()}/join/${token}`;
  // 이메일을 적은 초대는 메일로도 보낸다 (공급자가 없으면 로그만). 못 보내도 초대는 그대로 (링크를 직접 전하면 된다)
  if (r.email)
    await sendMail({
      kind: "invite",
      to: r.email,
      subject: `${a.team.name} 팀에서 미티로 초대했어요`,
      text: `${a.member.name}님이 "${a.team.name}" 팀에 초대했어요. 아래 링크로 들어와 주세요. ${hours}시간 동안 쓸 수 있어요.\n\n${url}`,
    }).catch((e) => log("warn", "초대 메일을 못 보냄", { teamId: a.team.id, err: e }));
  return { invite: toInvite(r), token, url };
}

export async function revokeInvite(teamId: string, inviteId: string): Promise<void> {
  const r = await getDb()
    .update(invites)
    .set({ revokedAt: new Date() })
    .where(and(eq(invites.id, inviteId), eq(invites.teamId, teamId), isNull(invites.revokedAt)))
    .returning({ id: invites.id });
  if (!r.length) {
    const [exists] = await getDb().select({ id: invites.id }).from(invites).where(and(eq(invites.id, inviteId), eq(invites.teamId, teamId)));
    if (!exists) throw new HttpError("not_found", "초대를 찾지 못했어요");
  }
}

function inviteValid(r: typeof invites.$inferSelect, now = new Date()): boolean {
  return !r.revokedAt && r.expiresAt > now && (r.maxUses === null || r.uses < r.maxUses);
}

export async function previewInvite(token: string): Promise<C.InvitePreview> {
  const db = getDb();
  const [row] = await db.select({ i: invites, team: teams }).from(invites).innerJoin(teams, eq(teams.id, invites.teamId)).where(eq(invites.tokenHash, hashToken(token)));
  if (!row) throw new HttpError("not_found", "초대를 찾지 못했어요");
  const [by] = row.i.createdBy ? await db.select({ name: members.name }).from(members).where(eq(members.id, row.i.createdBy)) : [];
  const valid = inviteValid(row.i);
  const guests = valid
    ? await db
        .select({ id: members.id, name: members.name })
        .from(members)
        .where(and(eq(members.teamId, row.team.id), isNull(members.userId), isNull(members.removedAt)))
        .orderBy(asc(members.createdAt))
    : [];
  return { teamName: row.team.name, invitedBy: by?.name ?? "", role: row.i.role as C.TeamRole, emailLocked: !!row.i.email, expiresAt: row.i.expiresAt.toISOString(), valid, guestMembers: guests };
}

export async function acceptInvite(user: SessionUser, token: string, req: C.AcceptInviteReq): Promise<C.AcceptInviteRes> {
  const db = getDb();
  const result = await db.transaction(async (tx) => {
    const [inv] = await tx.select().from(invites).where(eq(invites.tokenHash, hashToken(token))).for("update");
    if (!inv) throw new HttpError("not_found", "초대를 찾지 못했어요");
    if (!inviteValid(inv)) throw new HttpError("conflict", "만료되었거나 취소된 초대예요");
    if (inv.email && inv.email !== user.email.toLowerCase()) throw new HttpError("forbidden", "다른 이메일로 보낸 초대예요");
    const [already] = await tx.select({ id: members.id }).from(members).where(and(eq(members.teamId, inv.teamId), eq(members.userId, user.id)));
    if (already) throw new HttpError("conflict", "이미 이 팀 멤버예요");
    let member: MemberRow;
    if (req.claimMemberId) {
      const [g] = await tx
        .update(members)
        .set({ userId: user.id, role: inv.role })
        .where(and(eq(members.id, req.claimMemberId), eq(members.teamId, inv.teamId), isNull(members.userId), isNull(members.removedAt)))
        .returning();
      if (!g) throw new HttpError("conflict", "고른 멤버 자리를 이어받을 수 없어요");
      member = g;
    } else {
      const name = req.name ?? user.name;
      const taken = await tx.select({ id: members.id, removedAt: members.removedAt }).from(members).where(and(eq(members.teamId, inv.teamId), eq(members.name, name)));
      if (taken.some((t) => !t.removedAt)) throw new HttpError("conflict", "같은 이름의 멤버가 있어요. 그 자리를 고르거나 다른 이름을 써 주세요");
      if (taken.length) {
        // 뺐던 이름으로 다시 들어오면 그 줄을 되살린다
        [member] = await tx.update(members).set({ userId: user.id, role: inv.role, removedAt: null }).where(eq(members.id, taken[0].id)).returning();
      } else {
        const [{ n }] = await tx.select({ n: count() }).from(members).where(eq(members.teamId, inv.teamId));
        [member] = await tx
          .insert(members)
          .values({ id: genId("m"), teamId: inv.teamId, userId: user.id, name, role: inv.role, color: COLORS[n % COLORS.length] })
          .returning();
      }
    }
    await tx.update(invites).set({ uses: inv.uses + 1 }).where(eq(invites.id, inv.id));
    const [team] = await tx.select().from(teams).where(eq(teams.id, inv.teamId));
    return { team, member };
  });
  const counts = await memberCounts([result.team.id]);
  return { team: toSummary(result.team, result.member, counts.get(result.team.id) ?? 1), member: toMember(result.member, user.email) };
}
