import { requireMember, requireOwner } from "@/server/authz";
import { discordLinkCode, discordStatus } from "@/server/discord-link";
import { json, route } from "@/server/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type P = { teamId: string };
// Discord 연결 코드 만들기 (팀장만). Discord에서 /미티 연결 <코드>로 넣으면 그 서버가 이 팀과 이어진다 (services/discord)
export const POST = route<P>(async (req, { teamId }) => {
  await requireOwner(req.headers, teamId);
  return json(discordLinkCode(teamId));
});

// 이어졌나, 초대 주소 (팀원 모두)
export const GET = route<P>(async (req, { teamId }) => {
  await requireMember(req.headers, teamId);
  return json(await discordStatus(teamId));
});

