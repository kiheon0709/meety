import { requireMember, requireOwner } from "@/server/authz";
import { json, noContent, route } from "@/server/http";
import { disconnectTeamNotion, notionStatus } from "@/server/notion";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type P = { teamId: string };
export const GET = route<P>(async (req, { teamId }) => {
  await requireMember(req.headers, teamId);
  return json(await notionStatus(teamId));
});
// 끊기는 팀장만 (팀 전체 자료가 빠진다)
export const DELETE = route<P>(async (req, { teamId }) => {
  await requireOwner(req.headers, teamId);
  await disconnectTeamNotion(teamId);
  return noContent();
});
