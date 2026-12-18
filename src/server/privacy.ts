// 개인정보: 계정 지우기, 팀 지우기, 내 데이터 내려받기. 목소리 지문을 지울 때는 음성 서버에도 알린다.
// 규칙
// - 계정 지우기: 비밀번호(또는 구글만 쓰는 계정이면 이메일)로 한 번 더 확인한다.
//   혼자 남은 팀은 같이 지운다. 다른 계정 멤버가 있는데 내가 유일한 팀장이면 409 (팀장을 넘기거나 팀을 먼저 지우게).
//   그 밖의 팀에서는 내 멤버 자리를 계정 없는 멤버로 남기고(팀의 회의 기록은 팀 것), 내 목소리 지문은 지운다.
// - 팀 지우기: 팀장만, 팀 이름을 그대로 다시 적어야 한다. 표는 teams 외래 키로 모두 지워지고, 올린 원본 파일도 지운다.
import { and, asc, eq, inArray, isNotNull } from "drizzle-orm";
import { verifyPassword } from "better-auth/crypto";
import { LEGACY_PREFIX, verifyLegacyPassword, type SessionUser } from "./auth";
import type { TeamAccess } from "./authz";
import { getDb, schema } from "./db";
import { HttpError } from "./http";
import { log } from "./log";
import { forgetVoice } from "./voices";

const { users, authAccounts, members, teams, voicePrints, sources, meetings, comments, approvals, commits } = schema;

async function checkPassword(user: SessionUser, req: { password?: string; confirmEmail?: string }) {
  const [acc] = await getDb()
    .select({ password: authAccounts.password })
    .from(authAccounts)
    .where(and(eq(authAccounts.userId, user.id), eq(authAccounts.providerId, "credential"), isNotNull(authAccounts.password)));
  if (acc?.password) {
    const pw = req.password ?? "";
    const ok = pw && (acc.password.startsWith(LEGACY_PREFIX) ? await verifyLegacyPassword(acc.password, pw) : await verifyPassword({ hash: acc.password, password: pw }));
    if (!ok) throw new HttpError("forbidden", "비밀번호가 맞지 않아요");
    return;
  }
  if ((req.confirmEmail ?? "").trim().toLowerCase() !== user.email.toLowerCase()) throw new HttpError("forbidden", "확인용 이메일이 맞지 않아요");
}

// 지운 지문을 음성 서버에도 알린다 (진행 중 회의가 메모리에 쥔 것). 실패해도 DB 지우기는 그대로
export async function notifyVoice(prints: { teamId: string; memberId: string; name: string }[]) {
  for (const p of prints) await forgetVoice(p).catch((e) => log("warn", "음성 서버에 지문 지우기를 못 알림", { teamId: p.teamId, err: e }));
}

// 올린 원본 파일과 그 파일로 만든 사실 캐시 (retention.ts removeDocFiles). 팀 행을 지우기 전에 자료 목록을 받아 둔다
async function teamDocKeys(teamIds: string[]) {
  if (!teamIds.length) return [];
  return getDb().select({ teamId: schema.docs.teamId, key: schema.docs.storageKey, hash: schema.docs.contentHash }).from(schema.docs).where(inArray(schema.docs.teamId, teamIds));
}
async function removeTeamFiles(teamId: string, ds: { teamId: string; key: string | null; hash: string | null }[]) {
  const { removeDocFiles } = await import("./retention");
  removeDocFiles(teamId, ds.filter((d) => d.teamId === teamId));
}

export interface DeleteAccountRes {
  deletedTeams: string[];
  leftTeams: string[];
}

export async function deleteAccount(user: SessionUser, req: { password?: string; confirmEmail?: string }): Promise<DeleteAccountRes> {
  await checkPassword(user, req);
  const db = getDb();
  const out: DeleteAccountRes = { deletedTeams: [], leftTeams: [] };
  const gone: { teamId: string; memberId: string; name: string }[] = [];
  const left: { teamId: string; memberId: string }[] = [];
  const ds = await teamDocKeys((await db.select({ teamId: members.teamId }).from(members).where(eq(members.userId, user.id))).map((m) => m.teamId));
  await db.transaction(async (tx) => {
    const mine = await tx.select().from(members).where(eq(members.userId, user.id));
    for (const m of mine) {
      const others = await tx
        .select({ id: members.id, role: members.role })
        .from(members)
        .where(and(eq(members.teamId, m.teamId), isNotNull(members.userId)));
      const otherAccounts = others.filter((o) => o.id !== m.id);
      if (!otherAccounts.length) {
        const prints = await tx.select({ teamId: voicePrints.teamId, memberId: voicePrints.memberId, name: voicePrints.name }).from(voicePrints).where(eq(voicePrints.teamId, m.teamId));
        gone.push(...prints);
        await tx.delete(teams).where(eq(teams.id, m.teamId));
        out.deletedTeams.push(m.teamId);
        continue;
      }
      if (m.role === "owner" && !otherAccounts.some((o) => o.role === "owner")) {
        const [t] = await tx.select({ name: teams.name }).from(teams).where(eq(teams.id, m.teamId));
        throw new HttpError("conflict", `"${t?.name ?? m.teamId}" 팀의 팀장이 나뿐이에요. 팀장을 넘기거나 팀을 먼저 지워 주세요`, { teamId: m.teamId });
      }
      const prints = await tx
        .delete(voicePrints)
        .where(and(eq(voicePrints.teamId, m.teamId), eq(voicePrints.memberId, m.id)))
        .returning({ teamId: voicePrints.teamId, memberId: voicePrints.memberId, name: voicePrints.name });
      gone.push(...prints);
      await tx.update(members).set({ userId: null, role: "member" }).where(eq(members.id, m.id));
      out.leftTeams.push(m.teamId);
      left.push({ teamId: m.teamId, memberId: m.id });
    }
    // 로그인 세션, 계정(비밀번호 해시)은 외래 키로 같이 지워진다
    await tx.delete(users).where(eq(users.id, user.id));
  });
  for (const t of out.deletedTeams) await removeTeamFiles(t, ds);
  for (const l of left) await (await import("./notion")).dropNotionIfInstalledBy(l.teamId, l.memberId); // 그 사람이 연결한 노션 토큰
  await notifyVoice(gone);
  log("info", "계정 지움", { deletedTeams: out.deletedTeams.length, leftTeams: out.leftTeams.length });
  return out;
}

export async function deleteTeam(a: TeamAccess, req: { name: string }): Promise<void> {
  if (req.name.trim() !== a.team.name) throw new HttpError("validation", "팀 이름이 맞지 않아요");
  const db = getDb();
  const prints = await db.select({ teamId: voicePrints.teamId, memberId: voicePrints.memberId, name: voicePrints.name }).from(voicePrints).where(eq(voicePrints.teamId, a.team.id));
  const ds = await teamDocKeys([a.team.id]);
  await db.delete(teams).where(eq(teams.id, a.team.id));
  await removeTeamFiles(a.team.id, ds);
  await notifyVoice(prints);
  log("info", "팀 지움", { teamId: a.team.id });
}

// ───────── 내 데이터 내려받기 ─────────
// 계정, 팀마다 내 멤버 자리, 목소리 지문(지문 값 포함), 내 이름으로 남은 발화, 댓글, 투표, 내가 직접 고친 기록.
// 발화는 화자 이름이 내 멤버 이름과 같은 것이다 (받아쓰기가 이름으로 화자를 적기 때문)
export async function exportMe(user: SessionUser) {
  const db = getDb();
  const [u] = await db.select().from(users).where(eq(users.id, user.id));
  const mine = await db.select({ m: members, teamName: teams.name }).from(members).innerJoin(teams, eq(teams.id, members.teamId)).where(eq(members.userId, user.id));
  const out = [];
  for (const { m, teamName } of mine) {
    const [vp] = await db.select().from(voicePrints).where(and(eq(voicePrints.teamId, m.teamId), eq(voicePrints.memberId, m.id)));
    const utts = await db
      .select({ meetingId: sources.meetingId, meetingTitle: meetings.title, idx: sources.idx, text: sources.text, at: sources.createdAt })
      .from(sources)
      .innerJoin(meetings, eq(meetings.id, sources.meetingId))
      .where(and(eq(sources.teamId, m.teamId), eq(sources.kind, "utterance"), eq(sources.speaker, m.name)))
      .orderBy(asc(sources.meetingId), asc(sources.idx));
    const cms = await db.select({ nodeId: comments.nodeId, text: comments.text, createdAt: comments.createdAt }).from(comments).where(eq(comments.memberId, m.id));
    const votes = await db.select({ commitId: approvals.commitId, vote: approvals.vote, note: approvals.note, createdAt: approvals.createdAt }).from(approvals).where(eq(approvals.memberId, m.id));
    const authored = await db.select({ id: commits.id, message: commits.message, createdAt: commits.createdAt }).from(commits).where(and(eq(commits.teamId, m.teamId), eq(commits.authorMemberId, m.id)));
    out.push({
      team: { id: m.teamId, name: teamName },
      member: { id: m.id, name: m.name, role: m.role, joinedAt: m.createdAt.toISOString() },
      voicePrint: vp ? { model: vp.model, seconds: vp.seconds, consentAt: vp.consentAt.toISOString(), createdAt: vp.createdAt.toISOString(), embeddingBase64: Buffer.from(vp.embedding).toString("base64") } : null,
      utterances: utts.map((x) => ({ ...x, at: x.at?.toISOString() ?? null })),
      comments: cms.map((x) => ({ ...x, createdAt: x.createdAt.toISOString() })),
      votes: votes.map((x) => ({ ...x, createdAt: x.createdAt.toISOString() })),
      editedRecords: authored.map((x) => ({ ...x, createdAt: x.createdAt.toISOString() })),
    });
  }
  return {
    exportedAt: new Date().toISOString(),
    account: { id: u.id, email: u.email, name: u.name, createdAt: u.createdAt.toISOString() },
    teams: out,
  };
}

// 시험과 도구용: 이 팀에 아직 남은 행 수 (지운 뒤 0인지)
export async function teamRowCount(teamId: string): Promise<number> {
  const db = getDb();
  let n = 0;
  for (const t of [members, meetings, sources, commits, voicePrints]) n += (await db.select({ x: t.teamId }).from(t).where(inArray(t.teamId, [teamId]))).length;
  return n;
}
