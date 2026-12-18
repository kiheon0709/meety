import { NextResponse } from "next/server";
import { canAccessSpace } from "@/lib/auth";
import type { StartMeetingReq, StartMeetingRes } from "@/lib/live/contract";
import { allowedDocIds, refreshDocs } from "@/lib/live/docs";
import { bad, body } from "@/lib/live/http";
import { startMeeting } from "@/lib/live/meeting";
import { checkStart } from "./check";

export const dynamic = "force-dynamic";

const FULL_MSG = "지금 사람이 많아요. 잠시 뒤에 다시 시작해 주세요";

// 작업자가 새 회의를 받을 수 있나 (GET /internal/capacity). 못 물으면 막지 않는다 (시작 때 502로 드러난다)
async function rtHasRoom(): Promise<boolean> {
  const r = await fetch(`${process.env.RT_INTERNAL_URL}/internal/capacity`, { headers: { "x-rt-internal": process.env.RT_INTERNAL_TOKEN ?? "" } }).catch(() => null);
  if (!r?.ok) return true;
  const j = (await r.json().catch(() => ({}))) as { ok?: boolean };
  return j.ok !== false;
}

// 응답에 controlToken(계약 확장)이 붙는다. 화면은 이후 모든 /api/live/{id}/* 요청에 x-live-token(또는 ?token=)으로 보낸다.
// RT_INTERNAL_URL이 있으면(새 경로) 회의 두뇌는 실시간 작업자가 맡는다: 권한은 여기서 보고 시작만 작업자에 넘긴다.
export async function POST(req: Request) {
  const b = await body<StartMeetingReq & { budgetUsd?: number }>(req);
  const why = checkStart(b);
  if (why || !b) return bad(why ?? "본문이 없어요");
  const askedId = b.meetingId; // 잡아 둔 회의로 시작했나 (작업자가 한도로 거절하면 planned로 되돌린다)
  // LIVE_AUTH=v1: 5번 계정(Better Auth)과 팀 권한, 한 달 한도, 회의 비용 상한. 아니면 예전 로그인 (화면이 옮겨 가기 전까지)
  // MEETY_STORE=postgres면 팀이 Postgres에 있으니 늘 v1로 본다
  const { storeKind } = await import("@/server/store");
  const pg = storeKind() === "postgres";
  if (process.env.LIVE_AUTH === "v1" || pg) {
    const { requireMember } = await import("@/server/authz");
    const { assertCanStartMeeting, meetingBudgetUsd } = await import("@/server/usage");
    const { errorResponse } = await import("@/server/http");
    try {
      await requireMember(req.headers, b.spaceId);
      // 회의 시작은 모델 돈을 쓴다: 팀마다, IP마다 1분에 몇 번까지 (운영에서)
      (await import("@/server/ratelimit")).hit("live_start", b.spaceId, req.headers);
      await assertCanStartMeeting(b.spaceId);
      if (b.budgetUsd === undefined) b.budgetUsd = await meetingBudgetUsd(b.spaceId);
      // 회의 수 한도 (Soniox 동시 연결): 회의 행을 live로 바꾸기 전에 작업자에 묻는다
      if (process.env.RT_INTERNAL_URL && !(await rtHasRoom())) return NextResponse.json({ error: FULL_MSG, code: "full" }, { status: 503 });
      // 회의 행 잡기: 잡아 둔 회의(meetingId)면 live로, 없으면 새로 (postgres일 때만, sqlite는 meetingId를 버린다)
      const { prepareLiveStart } = await import("@/server/live-store");
      await prepareLiveStart(b, { preload: false });
    } catch (e) {
      return errorResponse(e);
    }
  } else if (!(await canAccessSpace(b.spaceId))) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const rt = process.env.RT_INTERNAL_URL;
  if (rt) {
    const r = await fetch(`${rt}/internal/start`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-rt-internal": process.env.RT_INTERNAL_TOKEN ?? "" },
      body: JSON.stringify(b),
    }).catch(() => null);
    if (r?.status === 503) {
      // 묻고 나서 그새 찼다: live로 바꾼 행을 되돌린다 (잡아 둔 회의는 planned, 새로 만든 행은 canceled)
      if (pg && b.meetingId) {
        const { getDb, schema } = await import("@/server/db");
        const { and, eq } = await import("drizzle-orm");
        await getDb()
          .update(schema.meetings)
          .set({ status: askedId ? "planned" : "canceled" })
          .where(and(eq(schema.meetings.id, b.meetingId), eq(schema.meetings.status, "live")))
          .catch(() => {});
      }
      return NextResponse.json({ error: FULL_MSG, code: "full" }, { status: 503 });
    }
    if (!r?.ok) return NextResponse.json({ error: "실시간 작업자가 응답하지 않아요" }, { status: 502 });
    return NextResponse.json((await r.json()) as StartMeetingRes);
  }
  await refreshDocs(allowedDocIds(b.spaceId, b.docIds ?? []));
  if (pg) await (await import("@/server/live-store")).preloadContext(b.spaceId);
  else delete b.meetingId;
  const m = startMeeting(b);
  const res: StartMeetingRes & { controlToken: string } = { meetingId: m.id, controlToken: m.controlToken };
  return NextResponse.json(res);
}
