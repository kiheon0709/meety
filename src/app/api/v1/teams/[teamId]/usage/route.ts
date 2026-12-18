import { requireMember } from "@/server/authz";
import { json, query, route } from "@/server/http";
import { usageReport } from "@/server/usage-report";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = route<{ teamId: string }>(async (req, { teamId }) => {
  await requireMember(req.headers, teamId);
  return json(await usageReport(teamId, query(req).get("month") ?? undefined));
});
