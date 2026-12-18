// 멤버가 자기 폰으로 진행 중인 회의에 들어오기 (조용한 멤버 사설이 그 사람 폰에 뜨게).
// 실시간 작업자 입장권을 멤버 역할로 준다: 회의 열쇠 없이, 대신 로그인한 사용자(u)를 싣는다. 작업자는 u가 있는 멤버 입장권을 열쇠 없이 받는다.
// "나"(me)는 로그인한 멤버의 이 팀 이름이다. 회의 참석자 이름과 같아야 그 사람 몫 사설을 받는다.
import { and, eq } from "drizzle-orm";
import type * as C from "./api-contract";
import type { TeamAccess } from "./authz";
import { getDb, schema } from "./db";
import { HttpError } from "./http";

export async function joinMeeting(a: TeamAccess, meetingId: string): Promise<C.JoinMeetingRes> {
  const secret = process.env.RT_TICKET_SECRET;
  const url = process.env.RT_PUBLIC_URL;
  if (!secret || !url) throw new HttpError("unavailable", "지금은 회의에 들어갈 수 없어요");
  const [m] = await getDb()
    .select({ id: schema.meetings.id, title: schema.meetings.title, status: schema.meetings.status, participants: schema.meetings.participants, prep: schema.meetings.prep })
    .from(schema.meetings)
    .where(and(eq(schema.meetings.teamId, a.team.id), eq(schema.meetings.id, meetingId)));
  if (!m) throw new HttpError("not_found", "회의를 찾지 못했어요");
  if (m.status !== "live") throw new HttpError("conflict", m.status === "planned" ? "아직 시작하지 않은 회의예요" : "진행 중인 회의가 아니에요");
  const me = a.member.name;
  const host = ((m.prep as { host?: string | null } | null)?.host ?? m.participants[0]) || null;
  const { signTicket } = await import("../../services/realtime/ticket");
  const ticket = signTicket({ m: m.id, r: "member", me, u: a.user.id, t: a.team.id, p: m.participants, title: m.title }, secret);
  return { url, role: "member", ticket, me, isParticipant: m.participants.includes(me), isHost: host === me, title: m.title };
}
