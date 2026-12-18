// Discord 소리 형식 바꾸기.
//   받기: Discord가 주는 Opus를 풀면 48kHz 스테레오 PCM16 → 음성 서버가 받는 16kHz 모노 PCM16
//   내기: 미티 목소리 PCM16 모노(음성 서버 /tts/stream, 보통 24kHz) → Discord가 받는 48kHz 스테레오 PCM16

// 16kHz로 내리기 전에 7kHz 위를 깎는 저역 필터 (윈도 sinc, 31탭). 깎지 않고 내리면 높은 소리가 접혀 들어온다
const TAPS = (() => {
  const n = 31;
  const fc = 7000 / 48000;
  const h: number[] = [];
  for (let i = 0; i < n; i++) {
    const m = i - (n - 1) / 2;
    const sinc = m === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * m) / (Math.PI * m);
    const win = 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (n - 1)); // 해밍
    h.push(sinc * win);
  }
  const sum = h.reduce((a, b) => a + b, 0);
  return Float32Array.from(h.map((x) => x / sum));
})();

const clip16 = (x: number) => (x > 32767 ? 32767 : x < -32768 ? -32768 : Math.round(x));

// 48kHz 스테레오 → 16kHz 모노. 사람마다 하나씩 둔다 (조각 사이 필터 이음을 들고 있다)
export class Down48to16 {
  private hist = new Float32Array(TAPS.length - 1); // 앞 조각 끝 표본 (모노)
  private phase = 0; // 다음에 낼 표본 위치 (3표본마다 하나)

  push(stereo: Int16Array): Int16Array {
    const frames = stereo.length >> 1;
    const k = TAPS.length;
    const buf = new Float32Array(this.hist.length + frames);
    buf.set(this.hist);
    for (let i = 0; i < frames; i++) buf[this.hist.length + i] = (stereo[2 * i] + stereo[2 * i + 1]) / 2;
    const out: number[] = [];
    // buf[j]의 출력은 buf[j-k+1..j]로 (j는 이번 조각 표본)
    let j = this.hist.length + this.phase;
    for (; j < buf.length; j += 3) {
      let acc = 0;
      for (let t = 0; t < k; t++) acc += TAPS[t] * buf[j - t];
      out.push(clip16(acc));
    }
    this.phase = j - buf.length;
    this.hist = buf.slice(buf.length - this.hist.length);
    return Int16Array.from(out);
  }
}

// 모노 PCM16(rate) 바이트 → 48kHz 스테레오 PCM16 바이트. 조각이 표본 가운데서 끊겨도(홀수 바이트) 이어 붙인다
export class Up48Stereo {
  private carry: number | null = null; // 앞 조각에서 남은 한 바이트
  private last = 0; // 앞 조각 마지막 표본
  private pos = 0; // 다음 출력 표본의 입력 위치 (last 기준, 0..1)
  private step: number;
  constructor(rate: number) {
    this.step = rate / 48000;
  }

  push(bytes: Uint8Array): Buffer {
    let b = bytes;
    if (this.carry !== null) {
      const j = new Uint8Array(b.length + 1);
      j[0] = this.carry;
      j.set(b, 1);
      b = j;
      this.carry = null;
    }
    if (b.length & 1) {
      this.carry = b[b.length - 1];
      b = b.subarray(0, b.length - 1);
    }
    const n = b.length >> 1;
    if (!n) return Buffer.alloc(0);
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const x = (i: number) => (i < 0 ? this.last : v.getInt16(i * 2, true));
    // 입력 표본 i-1(=last)과 i 사이를 잇는 선 위에서 pos만큼 간 곳
    const out: number[] = [];
    let p = this.pos;
    for (;;) {
      const i = Math.floor(p);
      if (i >= n) break;
      const a = x(i - 1);
      const c = x(i);
      const s = clip16(a + (c - a) * (p - i));
      out.push(s, s);
      p += this.step;
    }
    this.pos = p - n;
    this.last = x(n - 1);
    const buf = Buffer.alloc(out.length * 2);
    for (let i = 0; i < out.length; i++) buf.writeInt16LE(out[i], i * 2);
    return buf;
  }
}

// 소리 크기 (RMS, 0..32768). 누가 말했나 고를 때 쓴다
export function rms(pcm: Int16Array): number {
  if (!pcm.length) return 0;
  let s = 0;
  for (let i = 0; i < pcm.length; i++) s += pcm[i] * pcm[i];
  return Math.sqrt(s / pcm.length);
}
