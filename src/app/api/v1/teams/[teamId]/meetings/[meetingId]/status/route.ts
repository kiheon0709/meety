import { requireMember } from "@/server/authz";
import { json, route } from "@/server/http";
import { meetingStatus } from "@/server/meetings";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = route<{ teamId: string; meetingId: string }>(async (req, { teamId, meetingId }) => {
  await requireMember(req.headers, teamId);
  return json(await meetingStatus(teamId, meetingId));
});
