import { requireMember } from "@/server/authz";
import { getCommit } from "@/server/decisions";
import { json, route } from "@/server/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = route<{ teamId: string; commitId: string }>(async (req, { teamId, commitId }) => {
  await requireMember(req.headers, teamId);
  return json(await getCommit(teamId, commitId));
});
