// 다시 정리할 수 있는 회의인가 (post-meeting.ts reprocessMeeting과 회의 화면이 같이 본다). DB를 안 불러 가볍다
export const STUCK_MINUTES = 15;

export function canReprocess(m: { status: string; endedAt: Date | string | null; createdAt?: Date | string }, now = Date.now()): boolean {
  if (m.status === "error") return true;
  if (m.status !== "processing") return false;
  const at = new Date(m.endedAt ?? m.createdAt ?? now).getTime();
  return now - at >= STUCK_MINUTES * 60_000;
}
