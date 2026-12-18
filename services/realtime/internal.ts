// 작업자 내부 HTTP: Next가 권한을 본 뒤 회의 시작을 넘긴다 (POST /internal/start). 머리 x-rt-internal = RT_INTERNAL_TOKEN
import crypto from "node:crypto";
import type http from "node:http";
import type { StartMeetingReq, StartMeetingRes } from "../../src/lib/live/contract";
import { allowedDocIds, refreshDocs } from "../../src/lib/live/docs";
import { startMeeting } from "../../src/lib/live/meeting";
import { checkStart } from "../../src/app/api/live/start/check";
import { prepareLiveStart } from "../../src/server/live-store";

const same = (a: string, b: string) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

export const FULL_MSG = "지금 사람이 많아요. 잠시 뒤에 다시 시작해 주세요";

// onStart: 회의를 연 뒤 (저장소에 회의 행과 주인 임대를 잡는 데)
// capacity: 회의 수 한도 (RT_MAX_MEETINGS). GET /internal/capacity로 알려 주고, /internal/start는 한도면 503 {code:"full"}.
//   느슨한 한도다: 동시에 시작하면 몇 개 넘을 수 있다 (폰이 붙을 때 store.admit이 다시 본다). 그래서 Soniox 한도보다 조금 낮게 둔다
export function internalHandler(
  token: string,
  onStart?: (m: { id: string; spaceId: string; title: string; participants: string[]; setup: StartMeetingReq & { budgetUsd?: number } }) => Promise<void>,
  capacity?: () => Promise<{ active: number; max: number }>,
) {
  return async (req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> => {
    if (!(req.url ?? "").startsWith("/internal/")) return false;
    const send = (status: number, j: object) => (res.writeHead(status, { "content-type": "application/json" }), res.end(JSON.stringify(j)), true);
    if (!token || !same(String(req.headers["x-rt-internal"] ?? ""), token)) return send(401, { error: "내부 열쇠가 맞지 않아요" });
    if (req.method === "GET" && req.url === "/internal/capacity") {
      const c = capacity ? await capacity() : null;
      return send(200, c ? { ...c, ok: c.active < c.max } : { ok: true });
    }
    if (req.method !== "POST" || req.url !== "/internal/start") return send(404, { error: "없는 길" });
    let raw = "";
    for await (const c of req) {
      raw += c;
      if (raw.length > 1 << 20) return send(413, { error: "너무 커요" });
    }
    let b: (StartMeetingReq & { budgetUsd?: number }) | null = null;
    try {
      b = JSON.parse(raw);
    } catch {
      /* 아래에서 */
    }
    const why = checkStart(b);
    if (why || !b) return send(400, { error: why ?? "본문이 없어요" });
    if (capacity) {
      const c = await capacity();
      if (c.active >= c.max) return send(503, { error: FULL_MSG, code: "full" });
    }
    await refreshDocs(allowedDocIds(b.spaceId, b.docIds ?? []));
    // MEETY_STORE=postgres: Next가 잡은 회의 행(b.meetingId)을 그대로 쓰고 두뇌 맥락을 미리 읽는다. sqlite면 아무것도 안 함
    try {
      await prepareLiveStart(b);
    } catch (e) {
      return send(e instanceof Error && "code" in e && e.code === "not_found" ? 404 : 409, { error: e instanceof Error ? e.message : "회의를 열지 못했어요" });
    }
    const m = startMeeting(b);
    await onStart?.({ id: m.id, spaceId: b.spaceId, title: b.title, participants: b.participants ?? [], setup: b }).catch((e) => console.warn("[rt] 회의 행 못 만듦", e));
    const out: StartMeetingRes = { meetingId: m.id, controlToken: m.controlToken };
    return send(200, out);
  };
}
