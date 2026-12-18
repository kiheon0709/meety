import { NextResponse } from "next/server";
import { body, tokenOf, withMeeting, type Ctx } from "@/lib/live/http";
import { getMeeting } from "@/lib/live/meeting";
import { signTicket } from "../../../../../../services/realtime/ticket";

export const dynamic = "force-dynamic";

// 새 경로(실시간 작업자) 입장권. body { viewer?, me? }, 머리 x-live-token(회의 열쇠).
// 두뇌가 이 Next에 있으면(옛 시작, HTTP 두뇌 포트) 여기서 열쇠를 보고, 작업자에 있으면(같은 프로세스 두뇌) 작업자가 본다.
// 7단계: 로그인(5번 getSessionUser)과 팀 멤버(requireMember) 확인을 여기에 더한다.
export async function POST(req: Request, ctx: Ctx) {
  const secret = process.env.RT_TICKET_SECRET;
  const url = process.env.RT_PUBLIC_URL;
  if (!secret || !url) return NextResponse.json({ error: "실시간 작업자가 설정되지 않았어요 (RT_TICKET_SECRET, RT_PUBLIC_URL)" }, { status: 503 });
  const { meetingId } = await ctx.params;
  const b = (await body<{ viewer?: boolean; me?: string }>(req)) ?? {};
  const role = b.viewer ? ("viewer" as const) : ("host" as const);
  let me = typeof b.me === "string" && b.me.length <= 40 ? b.me : undefined;
  let u: string | undefined; // Postgres 판: 로그인한 사용자 (작업자가 멤버 폰을 열쇠 없이 받는 표시)
  // t: 팀(스페이스). 작업자가 Postgres 저장소에 회의 행을 만들 때 쓴다
  // 이름(me)을 몸통에 댄 기기는 그 사람 폰(멤버): 자기 몫 사설을 받고 손든 것 수락·끊기만 한다. 마이크와 미티 소리는 호스트 폰 하나로 (옛 화면 ?me=와 같게).
  // 몸통의 이름으로만 정한다: 로그인 이름으로 me를 채우는 호스트 폰(5번 9508e01)은 호스트 그대로
  const r = role === "host" && typeof b.me === "string" ? ("member" as const) : role;
  const make = (k: string | undefined, participants?: string[], t?: string, title?: string) => NextResponse.json({ url, role: r, ticket: signTicket({ m: meetingId, k, r, me, u, p: participants, t, title }, secret) });
  // MEETY_STORE=postgres: 회의 행으로 팀을 찾고 로그인과 팀 멤버를 본다 (남의 회의 id는 404). 회의 열쇠 확인은 그대로 작업자가 한다
  const { storeKind } = await import("@/server/store");
  if (storeKind() === "postgres") {
    const { errorResponse, HttpError } = await import("@/server/http");
    try {
      const { getDb, schema } = await import("@/server/db");
      const { eq } = await import("drizzle-orm");
      const [row] = await getDb()
        .select({ teamId: schema.meetings.teamId, title: schema.meetings.title, participants: schema.meetings.participants, status: schema.meetings.status })
        .from(schema.meetings)
        .where(eq(schema.meetings.id, meetingId));
      if (!row) throw new HttpError("not_found", "회의를 찾지 못했어요");
      const { requireMember } = await import("@/server/authz");
      const a = await requireMember(req.headers, row.teamId);
      // me(누구 폰인지)는 로그인한 멤버 이름으로만. 몸통의 me를 믿으면 다른 사람 이름으로 그 사람 사설을 받을 수 있다
      me = a.member.name;
      u = a.user.id;
      // 멤버, 보기 폰은 진행 중인 회의에만 (화면이 "아직 시작 안 했어요/끝났어요"를 보인다). 호스트는 시작 직후라 따로 보지 않는다
      if (r !== "host" && row.status !== "live") throw new HttpError("conflict", row.status === "planned" ? "아직 시작하지 않은 회의예요" : "진행 중인 회의가 아니에요");
      // 호스트는 회의 열쇠로 (두뇌가 이 Next에 있으면 여기서 본다). 멤버, 보기는 열쇠 없이: 로그인과 팀 멤버를 위에서 봤다 (u)
      if (r === "host" && getMeeting(meetingId)) return withMeeting(req, ctx, (m, token) => make(token, m.participants, row.teamId, m.title));
      return make(r === "host" ? tokenOf(req) : undefined, row.participants, row.teamId, row.title);
    } catch (e) {
      return errorResponse(e);
    }
  }
  if (getMeeting(meetingId)) return withMeeting(req, ctx, (m, token) => make(token, m.participants, m.spaceId, m.title));
  return make(tokenOf(req));
}
