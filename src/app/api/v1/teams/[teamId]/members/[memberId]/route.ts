import { requireMember } from "@/server/authz";
import { body, json, noContent, route } from "@/server/http";
import { removeMember, updateMember } from "@/server/teams";
import { UpdateMember } from "@/server/validators";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type P = { teamId: string; memberId: string };
export const PATCH = route<P>(async (req, { teamId, memberId }) => {
  const a = await requireMember(req.headers, teamId);
  return json(await updateMember(a, memberId, await body(req, UpdateMember)));
});
export const DELETE = route<P>(async (req, { teamId, memberId }) => {
  const a = await requireMember(req.headers, teamId);
  await removeMember(a, memberId);
  return noContent();
});
