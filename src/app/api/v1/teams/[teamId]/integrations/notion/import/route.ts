import { requireMember } from "@/server/authz";
import { HttpError, json, route } from "@/server/http";
import { importTeamNotionPage } from "@/server/notion";
import { hit } from "@/server/ratelimit";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// {page: 노션 주소나 페이지 id} → Doc. 처음이면 202, 다시 가져오면 200
export const POST = route<{ teamId: string }>(async (req, { teamId }) => {
  const a = await requireMember(req.headers, teamId);
  hit("doc_upload", teamId, req.headers);
  const b = (await req.json().catch(() => null)) as { page?: unknown } | null;
  if (!b || typeof b.page !== "string" || !b.page.trim() || b.page.length > 500) throw new HttpError("validation", "노션 페이지 주소가 필요해요");
  const r = await importTeamNotionPage(a, b.page);
  return json(r.doc, r.created ? 202 : 200);
});
