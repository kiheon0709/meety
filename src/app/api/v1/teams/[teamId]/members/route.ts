import { requireMember, requireOwner } from "@/server/authz";
import { body, json, route } from "@/server/http";
import { addGuestMember, listMembers } from "@/server/teams";
import { AddGuestMember } from "@/server/validators";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type P = { teamId: string };
export const GET = route<P>(async (req, { teamId }) => {
  await requireMember(req.headers, teamId);
  return json({ items: await listMembers(teamId) });
});
export const POST = route<P>(async (req, { teamId }) => {
  await requireOwner(req.headers, teamId);
  return json(await addGuestMember(teamId, await body(req, AddGuestMember)), 201);
});
