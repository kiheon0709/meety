import { requireMember } from "@/server/authz";
import { getDecision } from "@/server/decisions";
import { json, route } from "@/server/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = route<{ teamId: string; nodeId: string }>(async (req, { teamId, nodeId }) => {
  await requireMember(req.headers, teamId);
  return json(await getDecision(teamId, nodeId));
});
