import { requireMember } from "@/server/authz";
import { json, limitParam, query, route } from "@/server/http";
import { listUtterances } from "@/server/meetings";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = route<{ teamId: string; meetingId: string }>(async (req, { teamId, meetingId }) => {
  await requireMember(req.headers, teamId);
  const q = query(req);
  return json(await listUtterances(teamId, meetingId, q.get("cursor"), limitParam(q, 200, 1000)));
});
