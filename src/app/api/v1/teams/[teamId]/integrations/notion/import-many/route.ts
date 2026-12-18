import { requireMember } from "@/server/authz";
import { HttpError, json, route } from "@/server/http";
import { importTeamNotionPages } from "@/server/notion";
import { hit } from "@/server/ratelimit";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// {pages: 페이지 id 목록} → { items: NotionImported[] }. 하나가 실패해도 나머지는 가져온다
export const POST = route<{ teamId: string }>(async (req, { teamId }) => {
  const a = await requireMember(req.headers, teamId);
  hit("doc_upload", teamId, req.headers);
  const b = (await req.json().catch(() => null)) as { pages?: unknown } | null;
  if (!b || !Array.isArray(b.pages) || !b.pages.every((p) => typeof p === "string" && p.length <= 500)) throw new HttpError("validation", "가져올 페이지 목록이 필요해요");
  return json({ items: await importTeamNotionPages(a, b.pages as string[]) });
});
