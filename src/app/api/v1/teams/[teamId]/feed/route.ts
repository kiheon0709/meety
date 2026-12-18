import { requireMember } from "@/server/authz";
import { json, limitParam, query, route } from "@/server/http";
import { listFeed } from "@/server/ledger";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = route<{ teamId: string }>(async (req, { teamId }) => {
  await requireMember(req.headers, teamId);
  const q = query(req);
  return json(await listFeed(teamId, q.get("cursor"), limitParam(q, 30, 100)));
});
