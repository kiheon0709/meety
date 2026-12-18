// 미티 소리 조각을 언제 틀지 정하는 흔들림 받이 (11/14). 화면 재생기(client.ts playPcm)와 벤치(services/realtime/bench.ts)가 같이 쓴다.
// 11/14 03:16 실제 시험(맥미니 서버, 폰 핫스팟, Tailscale 터널, 왕복 97~120ms에 가끔 382·555ms): 미티 목소리가 뚝뚝 끊겼다.
// 예전 재생기는 조각이 오는 대로 "지금 + 20ms"에 걸어서, 조각 하나가 늦으면 그만큼 소리가 비었다.
// Soniox 목소리는 소리를 실제 길이보다 조금만 빨리 만들어(실시간의 0.77~0.85배, 나쁜 때 1.2배) 쌓이는 여유가 작다.
//   시작: 문장마다 소리가 startMs만큼 쌓이면(또는 끝까지 왔거나 maxWaitMs가 지나면) 튼다. Soniox 첫 조각은 256~341ms라 보통은 기다림이 없다.
//   빔: 틀던 소리가 다 끝났는데 다음 조각이 왔으면(소리가 빔) 한 번에 rebufferMs만큼 쌓았다가 잇는다 (조각마다 20ms씩 끊기지 않게).
//   맞춤: 빈 일이 있으면 다음 문장부터 startMs를 늘리고, 깨끗하면 조금씩 줄인다 (망이 좋으면 여유가 거의 0).
export interface JitterState {
  startMs: number; // 지금 시작 여유 (회의 내내 이어진다)
}
export const JITTER = {
  minStartMs: 60,
  maxStartMs: 400,
  initStartMs: 120,
  upMs: 80, // 빈 일이 있던 문장 뒤 늘리는 양
  downMs: 10, // 깨끗한 문장 뒤 줄이는 양
  leadMs: 20, // 거는 때 앞 여유 (예전 값)
  maxWaitMs: 350, // 첫 조각이 오고 이만큼 지나면 덜 쌓였어도 튼다
};
export const newJitterState = (): JitterState => ({ startMs: JITTER.initStartMs });

// 쓰는 쪽이 주는 것: 지금 시각(초), 조각 하나를 at(초)에 걸기
export class JitterSchedule {
  private pending: { dur: number; play: (at: number) => void }[] = [];
  private buffered = 0; // 아직 안 건 소리 (초)
  private at = 0; // 걸어 둔 소리가 끝나는 때 (초)
  private started = false;
  private waitingSince: number | null = null;
  private need: number; // 이만큼 쌓이면 튼다 (초)
  private dryFrom: number | null = null; // 소리가 빈 때 (초, 다시 틀 때 빈 시간을 센다)
  gaps = 0; // 소리가 빈 횟수 (문장 안, 시작 전 기다림은 안 셈)
  gapMs = 0; // 빈 시간 합
  firstAt: number | null = null; // 첫 소리를 건 때 (초)
  constructor(
    private now: () => number,
    private state: JitterState = newJitterState(),
  ) {
    this.need = state.startMs / 1000;
  }
  // 조각이 왔다 (dur 초). 지금 걸 것이 있으면 건다
  push(dur: number, play: (at: number) => void) {
    const t = this.now();
    if (this.started && this.pending.length === 0 && this.at > t) {
      // 아직 소리가 남아 있다: 뒤에 잇는다
      play(Math.max(this.at, t + JITTER.leadMs / 1000));
      this.at = Math.max(this.at, t + JITTER.leadMs / 1000) + dur;
      return;
    }
    if (this.started && this.pending.length === 0 && this.at <= t) {
      // 소리가 비었다: 한 번에 다시 쌓는다
      this.gaps++;
      this.dryFrom = this.at;
      this.need = Math.max(this.state.startMs, 150) / 1000;
      this.started = false;
    }
    if (this.waitingSince === null) this.waitingSince = t;
    this.pending.push({ dur, play });
    this.buffered += dur;
    if (this.buffered >= this.need || t - this.waitingSince >= JITTER.maxWaitMs / 1000) this.flush();
  }
  // 덜 쌓였어도 튼다 (스트림이 끝남, 또는 기다림이 다 됨). 다시 쌓는 동안의 빈 시간도 센다
  flush() {
    if (!this.pending.length) return;
    const t = this.now();
    const at = Math.max(this.at, t + JITTER.leadMs / 1000);
    if (this.dryFrom !== null) {
      this.gapMs += (at - this.dryFrom) * 1000; // 빈 때부터 다시 튼 때까지 (다시 쌓은 시간 포함)
      this.dryFrom = null;
    }
    let a = at;
    for (const p of this.pending) {
      p.play(a);
      a += p.dur;
    }
    if (this.firstAt === null) this.firstAt = at;
    this.at = a;
    this.pending = [];
    this.buffered = 0;
    this.started = true;
    this.waitingSince = null;
  }
  // 덜 쌓인 채 기다리는 중이면, 몇 ms 뒤에 억지로 틀어야 하나 (null이면 기다릴 것 없음)
  dueIn(): number | null {
    if (!this.pending.length || this.waitingSince === null) return null;
    return Math.max(0, JITTER.maxWaitMs - (this.now() - this.waitingSince) * 1000);
  }
  // 걸어 둔 소리가 끝나는 때 (초)
  get end() {
    return this.at;
  }
  // 문장 끝: 다음 문장의 시작 여유를 맞춘다
  settle() {
    if (this.gaps) this.state.startMs = Math.min(JITTER.maxStartMs, this.state.startMs + JITTER.upMs);
    else this.state.startMs = Math.max(JITTER.minStartMs, this.state.startMs - JITTER.downMs);
  }
}

// 조각을 이어 가며 표본율을 바꾸는 선형 보간 (11/14). 24kHz 조각을 48kHz AudioContext에 조각마다 따로 걸면 브라우저가 조각마다 따로
// 표본율을 바꿔 이음매(0.1초마다)에 작은 틈과 딸깍 소리가 날 수 있다 [추정, 귀로 확인 못 함]. 앞 조각의 끝 표본과 위치를 이어 받아 바꾼다
export class Resampler {
  private prev: number | null = null;
  private pos = 0; // 다음 출력이 가리키는 입력 위치 (prev를 0번으로 친 자리)
  constructor(
    private inRate: number,
    private outRate: number,
  ) {}
  push(x: Float32Array): Float32Array {
    const src = this.prev === null ? x : prepend(this.prev, x);
    const step = this.inRate / this.outRate;
    const out: number[] = [];
    while (Math.floor(this.pos) + 1 < src.length) {
      const i = Math.floor(this.pos);
      const f = this.pos - i;
      out.push(src[i] * (1 - f) + src[i + 1] * f);
      this.pos += step;
    }
    if (src.length) {
      this.prev = src[src.length - 1];
      this.pos -= src.length - 1;
    }
    return Float32Array.from(out);
  }
  // 끝: 남은 마지막 표본
  end(): Float32Array {
    if (this.prev === null || this.pos > 0.5) return new Float32Array(0);
    return Float32Array.of(this.prev);
  }
}
function prepend(v: number, x: Float32Array): Float32Array {
  const y = new Float32Array(x.length + 1);
  y[0] = v;
  y.set(x, 1);
  return y;
}
