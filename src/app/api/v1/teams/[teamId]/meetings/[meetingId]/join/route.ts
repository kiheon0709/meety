import { requireMember } from "@/server/authz";
import { json, route } from "@/server/http";
import { joinMeeting } from "@/server/join";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// 진행 중인 회의에 내 폰으로 들어갈 입장권 (멤버 역할, 1분, 한 번만). 기기마다 따로 부른다
export const POST = route<{ teamId: string; meetingId: string }>(async (req, { teamId, meetingId }) => {
  const a = await requireMember(req.headers, teamId);
  return json(await joinMeeting(a, meetingId));
});
