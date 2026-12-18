import { json, route } from "@/server/http";
import { previewInvite } from "@/server/teams";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// 로그인 없이 볼 수 있다 (초대 링크를 연 사람에게 팀 이름을 보여 주려고)
export const GET = route<{ token: string }>(async (_req, { token }) => json(await previewInvite(token)));
