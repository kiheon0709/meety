import { requireMember, requireOwner } from "@/server/authz";
import { body, json, noContent, route } from "@/server/http";
import { deleteTeam } from "@/server/privacy";
import { toTeam, updateTeam } from "@/server/teams";
import { DeleteTeam, UpdateTeam } from "@/server/validators";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type P = { teamId: string };
export const GET = route<P>(async (req, { teamId }) => {
  const a = await requireMember(req.headers, teamId);
  return json(await toTeam(a.team, a.member));
});
export const PATCH = route<P>(async (req, { teamId }) => {
  const a = await requireOwner(req.headers, teamId);
  return json(await updateTeam(a, await body(req, UpdateTeam)));
});
// 팀 지우기 (팀장만). 몸통 { name: 팀 이름 그대로 }
export const DELETE = route<P>(async (req, { teamId }) => {
  const a = await requireOwner(req.headers, teamId);
  await deleteTeam(a, await body(req, DeleteTeam));
  return noContent();
});
