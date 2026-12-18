import { and, eq } from "drizzle-orm";
import { requireMember } from "@/server/authz";
import { getDb, schema } from "@/server/db";
import { HttpError, noContent, route } from "@/server/http";
import { log } from "@/server/log";
import { deleteVoicePrint, forgetVoice } from "@/server/voices";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// 본인이나 팀장. 계정 없는 멤버 지문은 팀장만
export const DELETE = route<{ teamId: string; memberId: string }>(async (req, { teamId, memberId }) => {
  const a = await requireMember(req.headers, teamId);
  const [m] = await getDb()
    .select({ id: schema.members.id, name: schema.members.name })
    .from(schema.members)
    .where(and(eq(schema.members.id, memberId), eq(schema.members.teamId, teamId)));
  if (!m) throw new HttpError("not_found", "멤버를 찾지 못했어요");
  if (memberId !== a.member.id && a.member.role !== "owner") throw new HttpError("forbidden", "본인이나 팀장만 지울 수 있어요");
  if (await deleteVoicePrint(teamId, memberId))
    // 음성 서버가 진행 중 회의에 쥔 것도 잊게 (실패해도 DB에서는 지워졌다)
    await forgetVoice({ teamId, memberId, name: m.name }).catch((e) => log("warn", "음성 서버에 지문 지우기를 못 알림", { teamId, err: e }));
  return noContent();
});
