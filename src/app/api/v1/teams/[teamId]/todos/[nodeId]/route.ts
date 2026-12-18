import { requireMember } from "@/server/authz";
import { body, json, route } from "@/server/http";
import { updateTodo } from "@/server/ledger";
import { UpdateTodo } from "@/server/validators";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const PATCH = route<{ teamId: string; nodeId: string }>(async (req, { teamId, nodeId }) => {
  const a = await requireMember(req.headers, teamId);
  return json(await updateTodo(a, nodeId, await body(req, UpdateTodo)));
});
