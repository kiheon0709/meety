import { requireMember } from "@/server/authz";
import { json, route } from "@/server/http";
import { reprocessMeeting } from "@/server/post-meeting";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type P = { teamId: string; meetingId: string };
// 정리가 멈췄거나(끝나고 15분 넘게 processing) 실패한 회의를 다시 정리한다. 팀 멤버면 누구나. 202, 진행은 .../status로
export const POST = route<P>(async (req, { teamId, meetingId }) => {
  await requireMember(req.headers, teamId);
  await reprocessMeeting(teamId, meetingId);
  return json({ ok: true }, 202);
});
