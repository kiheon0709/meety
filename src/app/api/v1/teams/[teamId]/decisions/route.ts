import { requireMember } from "@/server/authz";
import { listDecisions } from "@/server/decisions";
import { json, query, route } from "@/server/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = route<{ teamId: string }>(async (req, { teamId }) => {
  await requireMember(req.headers, teamId);
  return json({ items: await listDecisions(teamId, query(req)) });
});
