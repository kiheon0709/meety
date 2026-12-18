import { requireMember } from "@/server/authz";
import { body, json, limitParam, query, route } from "@/server/http";
import { createMeeting, listMeetings } from "@/server/meetings";
import { CreateMeeting } from "@/server/validators";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type P = { teamId: string };
export const GET = route<P>(async (req, { teamId }) => {
  await requireMember(req.headers, teamId);
  const q = query(req);
  return json(await listMeetings(teamId, q, limitParam(q, 20, 100)));
});
export const POST = route<P>(async (req, { teamId }) => {
  const a = await requireMember(req.headers, teamId);
  return json(await createMeeting(a, await body(req, CreateMeeting)), 201);
});
