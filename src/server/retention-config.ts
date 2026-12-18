// 베타 판 지우기 설정 (MEETY_EPHEMERAL). 화면(안내 창, 설정)과 훑기(retention.ts)가 같이 읽는다. DB를 안 불러 가볍다
export interface Retention {
  on: boolean;
  transcriptMinutes: number;
  resultHours: number;
  teamHours: number;
  sweepSeconds: number;
}

const num = (v: string | undefined, d: number) => {
  const n = Number(v);
  return v !== undefined && v !== "" && Number.isFinite(n) && n >= 0 ? n : d;
};

export function retention(): Retention {
  return {
    on: process.env.MEETY_EPHEMERAL === "1",
    transcriptMinutes: num(process.env.MEETY_EPHEMERAL_TRANSCRIPT_MINUTES, 0),
    resultHours: num(process.env.MEETY_EPHEMERAL_RESULT_HOURS, 24),
    teamHours: num(process.env.MEETY_EPHEMERAL_TEAM_HOURS, 24),
    sweepSeconds: Math.max(5, num(process.env.MEETY_EPHEMERAL_SWEEP_SECONDS, 60)),
  };
}
