import { requireMember } from "@/server/authz";
import { json, route } from "@/server/http";
import { getBriefing } from "@/server/ledger";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = route<{ teamId: string }>(async (req, { teamId }) => {
  await requireMember(req.headers, teamId);
  return json(await getBriefing(teamId));
});
