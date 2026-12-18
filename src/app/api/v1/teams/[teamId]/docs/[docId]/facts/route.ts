import { requireMember } from "@/server/authz";
import { listFacts } from "@/server/docs";
import { json, route } from "@/server/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = route<{ teamId: string; docId: string }>(async (req, { teamId, docId }) => {
  await requireMember(req.headers, teamId);
  return json({ items: await listFacts(teamId, docId) });
});
