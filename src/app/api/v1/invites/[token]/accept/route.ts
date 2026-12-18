import { requireUser } from "@/server/authz";
import { body, json, route } from "@/server/http";
import { acceptInvite } from "@/server/teams";
import { AcceptInvite } from "@/server/validators";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const POST = route<{ token: string }>(async (req, { token }) => {
  const user = await requireUser(req.headers);
  return json(await acceptInvite(user, token, await body(req, AcceptInvite)));
});
