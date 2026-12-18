// 회의 준비 값 다루기. 화면(PrepForm)과 떨어진 순수 함수라 시험한다.
import type { MeetingMode, MeetingPrep, RoleKind } from "@/lib/client-api";

export const ROLE_KINDS: RoleKind[] = ["conflict", "owner_gap", "structure", "quiet_member", "research", "feedback", "suggest"];

export const ROLE_TEXT: Record<RoleKind, { label: string; line: string }> = {
  conflict: { label: "지난 결정 확인", line: "정해 둔 것과 다른 말이 나오면 짚어요" },
  owner_gap: { label: "담당 챙기기", line: "할 일에 담당이나 기한이 비면 물어요" },
  structure: { label: "의견 정리", line: "같은 두 안이 되풀이되면 두 입장을 나란히 정리해요" },
  quiet_member: { label: "조용한 팀원", line: "말이 적은 사람에게 따로 의견을 물어요" },
  research: { label: "팀 자료 찾기", line: "모르는 게 나오면 기록과 자료에서 찾아 카드로 보여 줘요" },
  feedback: { label: "피드백", line: "반론 없이 빨리 정하면 다른 안은 없었는지 한 번 물어요" },
  suggest: { label: "제안", line: "아이디어가 막히면 근거 있는 안을 하나 거들어요" },
};

export const MODE_TEXT: Record<MeetingMode, { label: string; line: string; participation: number; roles: RoleKind[] }> = {
  decision: { label: "결정 회의", line: "정한 것과 어긋나거나 담당이 비면 짚어요", participation: 5, roles: ["conflict", "owner_gap", "structure", "quiet_member", "research"] },
  brainstorm: { label: "브레인스토밍", line: "제안과 피드백도 소리 내어 해요", participation: 8, roles: ROLE_KINDS },
  presentation: { label: "발표", line: "끼어들지 않고 손만 들어요", participation: 3, roles: ["conflict", "feedback", "research"] },
};

export const rolesFor = (mode: MeetingMode): Record<RoleKind, boolean> => Object.fromEntries(ROLE_KINDS.map((r) => [r, MODE_TEXT[mode].roles.includes(r)])) as Record<RoleKind, boolean>;

// 참여도 숫자를 말로
export function participationText(n: number): string {
  if (n <= 2) return "불러야 말해요";
  if (n <= 4) return "꼭 필요할 때만 말해요";
  if (n <= 7) return "어긋나거나 비면 말해요";
  return "자주 말을 보태요";
}

export type AgendaDraft = { title: string; expected: string };

// 화면 값 → 계약의 MeetingPrep. 빈 안건은 빼고, 호스트가 참석자에 없으면 첫 참석자로.
export function toPrep(v: { agenda: AgendaDraft[]; participants: string[]; host: string | null; mode: MeetingMode; participation: number; roles: Partial<Record<RoleKind, boolean>>; docIds: string[]; plannedMinutes?: number | null }): MeetingPrep {
  const participants = [...new Set(v.participants.map((p) => p.trim()).filter(Boolean))];
  return {
    agenda: v.agenda
      .map((a) => ({ title: a.title.trim(), expected: a.expected.split(",").map((x) => x.trim()).filter(Boolean) }))
      .filter((a) => a.title),
    participants,
    host: v.host && participants.includes(v.host) ? v.host : (participants[0] ?? null),
    mode: v.mode,
    participation: Math.min(10, Math.max(0, Math.round(v.participation))),
    roles: v.roles,
    docIds: v.docIds,
    plannedMinutes: v.plannedMinutes ?? null,
  };
}

// 제출 전에 막을 것. 없으면 null
export function prepProblem(title: string, prep: MeetingPrep): string | null {
  if (!title.trim()) return "회의 제목을 적어 주세요";
  if (prep.participants.length === 0) return "참석자를 한 명 이상 골라 주세요";
  return null;
}
