import { requireMember } from "@/server/authz";
import { listCommits } from "@/server/decisions";
import { json, limitParam, query, route } from "@/server/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = route<{ teamId: string }>(async (req, { teamId }) => {
  await requireMember(req.headers, teamId);
  const q = query(req);
  return json(await listCommits(teamId, q, limitParam(q, 30, 100)));
});
