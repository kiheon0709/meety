import { requireMember } from "@/server/authz";
import { json, route } from "@/server/http";
import { meetingResult } from "@/server/meetings";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = route<{ teamId: string; meetingId: string }>(async (req, { teamId, meetingId }) => {
  const a = await requireMember(req.headers, teamId);
  return json(await meetingResult(teamId, meetingId, a.member.name)); // 사설은 받는 사람만 본다
});
