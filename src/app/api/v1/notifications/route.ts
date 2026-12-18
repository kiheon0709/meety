import { requireUser } from "@/server/authz";
import { json, query, route } from "@/server/http";
import { listNotifications } from "@/server/ledger";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// 내 모든 팀의 알림. ?unread=1이면 안 읽은 것만
export const GET = route(async (req) => {
  const user = await requireUser(req.headers);
  return json(await listNotifications(user.id, query(req).get("unread") === "1"));
});
