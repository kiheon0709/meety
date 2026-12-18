import { requireUser } from "@/server/authz";
import { body, noContent, route } from "@/server/http";
import { markNotificationsRead } from "@/server/ledger";
import { ReadNotifications } from "@/server/validators";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// 몸통 { ids?: notificationId[] }. 없으면 전부 읽음. 남의 알림 id는 조용히 무시된다
export const POST = route(async (req) => {
  const user = await requireUser(req.headers);
  const { ids } = await body(req, ReadNotifications);
  await markNotificationsRead(user.id, ids);
  return noContent();
});
