import type { Intensity, RoleKind } from "@/lib/live/contract";
import { bad, body, ok, withMeeting, type Ctx } from "@/lib/live/http";
import { onParticipation, onRoles, onSettings } from "@/lib/live/meeting";
import { ROLE_KINDS } from "@/lib/live/roles";

export const dynamic = "force-dynamic";

// 화면에서 바꿈. 올리는 건 confirmed=true + 회의 열쇠(controlToken)가 있어야 한다.
export async function POST(req: Request, ctx: Ctx) {
  return withMeeting(req, ctx, async (m, token) => {
    const b = await body<{ intensity?: Intensity; confirmed?: boolean; participation?: number; roles?: Record<string, unknown> }>(req);
    // 역할별 켜고 끄기 (화면 LiveClient.roles는 강도도 같이 보낸다. 강도는 그대로 두고 역할만)
    if (b?.roles && typeof b.roles === "object") {
      const roles = Object.fromEntries(Object.entries(b.roles).filter(([k, v]) => ROLE_KINDS.includes(k as RoleKind) && typeof v === "boolean")) as Partial<Record<RoleKind, boolean>>;
      if (!Object.keys(roles).length) return bad("roles에 아는 역할이 없어요");
      onRoles(m, roles, "screen");
      return ok({ applied: true, needConfirm: false });
    }
    // 참여도 다이얼(0~10)이 오면 그것으로, 아니면 예전처럼 강도로
    if (b && typeof b.participation === "number" && Number.isFinite(b.participation)) return ok(onParticipation(m, b.participation, !!b.confirmed, { token, by: "screen" }));
    if (!b || !b.intensity || !["high", "mid", "low"].includes(b.intensity)) return bad("intensity 또는 participation이 필요해요");
    return ok(onSettings(m, b.intensity, !!b.confirmed, { token, by: "screen" }));
  });
}
