import { requireMember } from "@/server/authz";
import { archiveDoc, getDoc } from "@/server/docs";
import { json, noContent, route } from "@/server/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type P = { teamId: string; docId: string };
export const GET = route<P>(async (req, { teamId, docId }) => {
  await requireMember(req.headers, teamId);
  return json(await getDoc(teamId, docId));
});
export const DELETE = route<P>(async (req, { teamId, docId }) => {
  const a = await requireMember(req.headers, teamId);
  await archiveDoc(a, docId);
  return noContent();
});
