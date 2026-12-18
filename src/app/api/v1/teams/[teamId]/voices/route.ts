import { requireMember } from "@/server/authz";
import { json, route } from "@/server/http";
import { listMembers } from "@/server/teams";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = route<{ teamId: string }>(async (req, { teamId }) => {
  await requireMember(req.headers, teamId);
  return json({ items: (await listMembers(teamId)).map((m) => ({ memberId: m.id, name: m.name, voice: m.voice })) });
});
