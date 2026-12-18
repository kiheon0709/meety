import { requireMember } from "@/server/authz";
import { addComment, getNodeRow, listComments } from "@/server/decisions";
import { body, json, route } from "@/server/http";
import { CreateComment } from "@/server/validators";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type P = { teamId: string; nodeId: string };
export const GET = route<P>(async (req, { teamId, nodeId }) => {
  await requireMember(req.headers, teamId);
  await getNodeRow(teamId, nodeId);
  return json({ items: await listComments(teamId, nodeId) });
});
export const POST = route<P>(async (req, { teamId, nodeId }) => {
  const a = await requireMember(req.headers, teamId);
  const { text } = await body(req, CreateComment);
  return json(await addComment(a, nodeId, text), 201);
});
