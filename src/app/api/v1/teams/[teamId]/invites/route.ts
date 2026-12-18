import { requireOwner } from "@/server/authz";
import { body, json, route } from "@/server/http";
import { createInvite, listInvites } from "@/server/teams";
import { CreateInvite } from "@/server/validators";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type P = { teamId: string };
export const GET = route<P>(async (req, { teamId }) => {
  await requireOwner(req.headers, teamId);
  return json({ items: await listInvites(teamId) });
});
export const POST = route<P>(async (req, { teamId }) => {
  const a = await requireOwner(req.headers, teamId);
  return json(await createInvite(a, await body(req, CreateInvite)), 201);
});
