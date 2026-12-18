// 목소리 등록 단계. 동의 없이는 녹음으로 못 넘어간다 (목소리 지문은 민감정보).
export type EnrollState =
  | { step: "explain"; consent: boolean }
  | { step: "record"; consent: true; seconds: number; recording: boolean }
  | { step: "saving"; consent: true; seconds: number }
  | { step: "done"; seconds: number }
  | { step: "failed"; consent: true; message: string };

export type EnrollAction =
  | { type: "consent"; value: boolean }
  | { type: "next" }
  | { type: "rec_start" }
  | { type: "tick"; seconds: number }
  | { type: "rec_stop" }
  | { type: "saved"; seconds: number }
  | { type: "fail"; message: string }
  | { type: "retry" };

export const MIN_SECONDS = 8;
export const MAX_SECONDS = 20;
export const initEnroll = (): EnrollState => ({ step: "explain", consent: false });

export function enrollReduce(s: EnrollState, a: EnrollAction): EnrollState {
  switch (a.type) {
    case "consent":
      return s.step === "explain" ? { ...s, consent: a.value } : s;
    case "next":
      return s.step === "explain" && s.consent ? { step: "record", consent: true, seconds: 0, recording: false } : s;
    case "rec_start":
      return s.step === "record" ? { ...s, seconds: 0, recording: true } : s;
    case "tick":
      return s.step === "record" && s.recording ? { ...s, seconds: Math.min(MAX_SECONDS, a.seconds) } : s;
    case "rec_stop":
      if (s.step !== "record") return s;
      return s.seconds >= MIN_SECONDS ? { step: "saving", consent: true, seconds: s.seconds } : { ...s, recording: false };
    case "saved":
      return s.step === "saving" ? { step: "done", seconds: a.seconds } : s;
    case "fail":
      return s.step === "saving" || s.step === "record" ? { step: "failed", consent: true, message: a.message } : s;
    case "retry":
      return s.step === "failed" ? { step: "record", consent: true, seconds: 0, recording: false } : s;
  }
}

// 읽어 달라는 문장. 받침과 모음이 고루 섞이게.
export const READ_ALOUD = "오늘 회의에서는 지난주에 정한 일정과 담당을 다시 확인하고, 다음 배포 날짜를 함께 정해요. 바뀐 것이 있으면 미티가 알려 줄 거예요.";
