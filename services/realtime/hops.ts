// 작업자가 지휘 흔적(trace)에서 홉별 지연을 센다. 회의마다 하나(회의 끝에 저장소로), 작업자 전체 하나(/metrics, 최근 15분).
//   brain  final → 두뇌가 말하기로 정함 (speak)
//   tts    목소리 요청 → 첫 조각 (음성 서버)
//   phone  첫 조각을 폰에 보냄 → 폰이 재생 시작 알림 (망 + 폰 버퍼)
//   reply  final → 미티 첫 소리 (작업자에서 본 대답 전체)
export type HopName = "brain" | "tts" | "phone" | "reply";
export type HopSummary = Record<string, { n: number; p50: number; p90: number; max: number }>;

export class HopWindow {
  private v = new Map<string, { at: number; ms: number }[]>();
  constructor(private windowMs = Infinity, private cap = 5000) {}
  add(name: string, ms: number, at = Date.now()) {
    if (!Number.isFinite(ms) || ms < 0) return;
    const list = this.v.get(name) ?? [];
    list.push({ at, ms: Math.round(ms) });
    if (list.length > this.cap) list.shift();
    this.v.set(name, list);
  }
  summary(now = Date.now()): HopSummary {
    const out: HopSummary = {};
    for (const [k, list] of this.v) {
      while (list.length && list[0].at < now - this.windowMs) list.shift();
      const s = list.map((x) => x.ms).sort((a, b) => a - b);
      if (s.length) out[k] = { n: s.length, p50: s[s.length >> 1], p90: s[Math.min(s.length - 1, Math.floor(s.length * 0.9))], max: s[s.length - 1] };
    }
    return out;
  }
}

// 회의 하나의 흔적을 본다. 세는 값은 global(작업자 전체)에도 넣는다
export class MeetingHops {
  readonly hops = new HopWindow();
  sttDown = 0; // 받아쓰기 멎음 알림 수
  sttLimit = 0; // 그중 Soniox 계정 한도
  // 회의 소리 요약 (11/14, 작업자 로그 한 줄): 끼어듦, 에코로 버린 말, 목소리 요청 수, 폰에서 소리가 빈 횟수와 시간. 받아쓴 글은 안 남긴다
  readonly sound = { barge: 0, echo: 0, tts: 0, gaps: 0, gapMs: 0, gapClips: 0 };
  private lastFinal = 0;
  private sent = new Map<number, number>();
  constructor(private global?: HopWindow, private counters?: { sttDown: number; sttLimit: number }) {}

  private add(name: HopName, ms: number) {
    this.hops.add(name, ms);
    this.global?.add(name, ms);
  }

  observe(kind: string, data: unknown, now = Date.now()) {
    const d = (data ?? {}) as Record<string, unknown>;
    if (kind === "voice") {
      if (d.type === "barge_in") this.sound.barge++;
      if (d.type === "final" && d.echo) this.sound.echo++;
      if (d.type === "final" && d.text) this.lastFinal = now;
      if (d.type === "stt" && d.state === "down") {
        this.sttDown++;
        if (this.counters) this.counters.sttDown++;
        if (d.reason === "limit") {
          this.sttLimit++;
          if (this.counters) this.counters.sttLimit++;
        }
      }
    } else if (kind === "agent" && d.type === "speak") {
      if (this.lastFinal && now - this.lastFinal < 60_000) this.add("brain", now - this.lastFinal);
    } else if (kind === "tts_ready" && typeof d.ms === "number") {
      this.sound.tts++;
      this.add("tts", d.ms);
    } else if (kind === "clip_gaps" && typeof d.gaps === "number") {
      this.sound.gaps += d.gaps;
      this.sound.gapMs += typeof d.gapMs === "number" ? d.gapMs : 0;
      if (d.gaps > 0) this.sound.gapClips++;
    }
    else if (kind === "clip_first_sent" && typeof d.clip === "number") this.sent.set(d.clip, now);
    else if (kind === "clip_play" && typeof d.clip === "number") {
      const t = this.sent.get(d.clip);
      if (t !== undefined) this.add("phone", now - t);
      this.sent.delete(d.clip);
    } else if (kind === "first_sound") {
      if (this.lastFinal && now - this.lastFinal < 60_000) this.add("reply", now - this.lastFinal);
      this.lastFinal = 0; // 한 final에 첫 대답 하나만
    }
  }
}
