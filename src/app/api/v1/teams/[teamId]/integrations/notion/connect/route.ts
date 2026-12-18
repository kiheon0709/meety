import { NextResponse } from "next/server";
import { requireOwner } from "@/server/authz";
import { route } from "@/server/http";
import { beginTeamNotionAuth } from "@/server/notion";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// 노션 인가 화면으로 보낸다 (팀장만 — 디스코드 연결과 같게. 연결한 사람이 노션에서 볼 수 있는 페이지 중 고른 것이 팀 전체 자료가 된다).
// 돌아오는 곳은 APP_URL/api/integrations/notion/callback
export const GET = route<{ teamId: string }>(async (req, { teamId }) => {
  const a = await requireOwner(req.headers, teamId);
  return NextResponse.redirect(await beginTeamNotionAuth(teamId, a.member.id));
});
