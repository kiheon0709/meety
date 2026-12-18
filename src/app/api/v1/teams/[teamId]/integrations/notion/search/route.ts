import { requireMember } from "@/server/authz";
import { HttpError, json, route } from "@/server/http";
import { searchTeamNotion } from "@/server/notion";
import { hit } from "@/server/ratelimit";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// ?q=이름이나 낱말 → { items: NotionHit[] }. 노션의 찾기 도구로 (읽기만)
export const GET = route<{ teamId: string }>(async (req, { teamId }) => {
  await requireMember(req.headers, teamId);
  hit("doc_upload", teamId, req.headers);
  const q = new URL(req.url).searchParams.get("q")?.trim() ?? "";
  if (!q || q.length > 100) throw new HttpError("validation", "찾을 말을 넣어 주세요");
  return json({ items: await searchTeamNotion(teamId, q) });
});
