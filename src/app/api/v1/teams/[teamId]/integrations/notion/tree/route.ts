import { requireMember } from "@/server/authz";
import { HttpError, json, route } from "@/server/http";
import { previewTeamNotionTree } from "@/server/notion";
import { hit } from "@/server/ratelimit";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// {page: 맨 위 페이지 주소나 id} → NotionTree. 아래 페이지 목록과 값 어림만 (자료는 안 만든다)
export const POST = route<{ teamId: string }>(async (req, { teamId }) => {
  await requireMember(req.headers, teamId);
  hit("doc_upload", teamId, req.headers);
  const b = (await req.json().catch(() => null)) as { page?: unknown } | null;
  if (!b || typeof b.page !== "string" || !b.page.trim() || b.page.length > 500) throw new HttpError("validation", "노션 페이지 주소가 필요해요");
  return json(await previewTeamNotionTree(teamId, b.page));
});
