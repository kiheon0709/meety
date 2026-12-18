import { requireUser } from "@/server/authz";
import { body, json, route } from "@/server/http";
import { deleteAccount } from "@/server/privacy";
import { getMe, updateMe } from "@/server/teams";
import { DeleteAccount, UpdateMe } from "@/server/validators";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = route(async (req) => json(await getMe(await requireUser(req.headers))));
export const PATCH = route(async (req) => {
  const user = await requireUser(req.headers);
  return json(await updateMe(user, await body(req, UpdateMe)));
});
// 계정 지우기 (개인정보). 몸통 { password } 또는 { confirmEmail }
export const DELETE = route(async (req) => {
  const user = await requireUser(req.headers);
  return json(await deleteAccount(user, await body(req, DeleteAccount)));
});
