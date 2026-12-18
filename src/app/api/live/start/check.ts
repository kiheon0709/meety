// 회의 시작 요청 검사: Next 라우트(/api/live/start)와 실시간 작업자(/internal/start)가 같이 쓴다
import type { Intensity, MeetingMode, StartMeetingReq } from "@/lib/live/contract";
import { ROLE_KINDS } from "@/lib/live/roles";

const INTENSITIES: Intensity[] = ["high", "mid", "low"];
const MODES: MeetingMode[] = ["decision", "brainstorm", "presentation"];

// 틀린 데가 있으면 그 말, 괜찮으면 null
export function checkStart(b: (StartMeetingReq & { budgetUsd?: number }) | null): string | null {
  if (!b?.spaceId || !b.title || !Array.isArray(b.agenda) || !INTENSITIES.includes(b.intensity)) return "spaceId·title·agenda·intensity가 필요해요";
  if (b.budgetUsd !== undefined && !(typeof b.budgetUsd === "number" && b.budgetUsd > 0 && b.budgetUsd <= 50)) return "budgetUsd는 0보다 크고 50 이하인 숫자예요";
  if (b.mode !== undefined && !MODES.includes(b.mode)) return "mode는 decision·brainstorm·presentation 가운데 하나예요";
  if (b.participation !== undefined && !(typeof b.participation === "number" && b.participation >= 0 && b.participation <= 10)) return "participation은 0~10 숫자예요";
  if (b.shadow !== undefined && !(Array.isArray(b.shadow) && b.shadow.every((k) => ROLE_KINDS.includes(k)))) return "shadow는 역할 이름 목록이에요";
  if (b.roles !== undefined && !(b.roles && typeof b.roles === "object" && Object.entries(b.roles).every(([k, v]) => ROLE_KINDS.includes(k as never) && typeof v === "boolean"))) return "roles는 {역할: true/false}예요";
  if (b.venue !== undefined && !(b.venue && (b.venue.kind === "web" || (b.venue.kind === "discord" && typeof b.venue.guild === "string" && typeof b.venue.channel === "string")))) return "venue는 {kind: web} 또는 {kind: discord, guild, channel}이에요";
  return null;
}
