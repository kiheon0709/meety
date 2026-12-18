import { requireUser } from "@/server/authz";
import { body, json, route } from "@/server/http";
import { createTeam, listMyTeams } from "@/server/teams";
import { CreateTeam } from "@/server/validators";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = route(async (req) => json({ items: await listMyTeams((await requireUser(req.headers)).id) }));
export const POST = route(async (req) => {
  const user = await requireUser(req.headers);
  return json(await createTeam(user, await body(req, CreateTeam)), 201);
});
