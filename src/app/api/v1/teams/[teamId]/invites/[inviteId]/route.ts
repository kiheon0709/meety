import { requireOwner } from "@/server/authz";
import { noContent, route } from "@/server/http";
import { revokeInvite } from "@/server/teams";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type P = { teamId: string; inviteId: string };
export const DELETE = route<P>(async (req, { teamId, inviteId }) => {
  await requireOwner(req.headers, teamId);
  await revokeInvite(teamId, inviteId);
  return noContent();
});
