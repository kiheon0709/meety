import { requireOwner } from "@/server/authz";
import { body, json, route } from "@/server/http";
import { updateLimits } from "@/server/usage-report";
import { UpdateLimits } from "@/server/validators";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const PATCH = route<{ teamId: string }>(async (req, { teamId }) => {
  await requireOwner(req.headers, teamId);
  return json(await updateLimits(teamId, await body(req, UpdateLimits)));
});
