import { requireMember } from "@/server/authz";
import { body, json, route } from "@/server/http";
import { castVote } from "@/server/ledger";
import { Vote } from "@/server/validators";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const POST = route<{ teamId: string; commitId: string }>(async (req, { teamId, commitId }) => {
  const a = await requireMember(req.headers, teamId);
  const v = await body(req, Vote);
  return json(await castVote(a, commitId, v.vote, v.note));
});
