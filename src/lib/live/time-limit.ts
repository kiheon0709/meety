// 베타 팀 시간 한도 (MEETY_TEAM_MAX_MINUTES=10): 팀마다 실시간 회의 시간을 모두 더해 이만큼까지. 없거나 0이면 한도 없음.
// 쓴 시간은 teams.live_seconds_used (회의가 끝날 때 더함). 회의를 열 때 남은 초를 두뇌에 넘기고(prepareLiveStart → secondsLeft),
// 두뇌(brain/time-limit.ts)가 그만큼 지나면 회의를 끝낸다. 화면(안내 창, 회의 준비, 정리 화면)은 같은 값을 글로 보인다. DB를 안 불러 가볍다
export function teamMaxMinutes(): number {
  const n = Number(process.env.MEETY_TEAM_MAX_MINUTES);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

// 남은 시간을 알리는 때: 끝나기 1분 전 (남은 시간이 1분이 안 되면 회의를 열자마자)
export const WARN_BEFORE_MS = 60_000;

// 두뇌 → 화면 (계약 밖 확장). seconds: 남은 초, teamMin: 팀 한도(분), endsAt: 회의가 끝나는 때 (서버 시계, ms)
export type TimeLeftEvent = { type: "time_left"; seconds: number; teamMin: number; endsAt: number };

export const minutesText = (min: number) => (Number.isInteger(min) ? `${min}분` : `${Math.round(min * 60)}초`);
export const leftText = (seconds: number) => {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s}초`;
  return s % 60 ? `${Math.floor(s / 60)}분 ${s % 60}초` : `${s / 60}분`;
};
export const teamLimitLine = (min: number) => `베타는 팀마다 회의를 모두 합쳐 ${minutesText(min)}까지예요`;
