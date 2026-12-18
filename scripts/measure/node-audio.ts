// 노드에서 화면과 같은 방법으로 미티 목소리를 "재생"한다.
// 화면(transport.ts)은 /tts/stream 조각을 playPcm으로 오는 대로 이어 붙여 튼다. 여기서도 같은 playPcm을 쓰고,
// AudioContext 자리에 performance.now 시계로 도는 가짜를 넣는다. 소리는 안 나고, 조각이 "재생될 때" onSound로 알려 준다(에코 시험).
import { playPcm, wavSeconds, type AudioOut } from "../../src/components/live/client";

type FakeSource = { buffer: { data: Float32Array; rate: number; duration: number } | null; stopped: boolean; connect(): void; start(at: number): void; stop(): void };

// at초(가짜 시계)에 재생될 조각을 알려 준다. 끊기면(stop) 아직 안 난 조각은 안 알린다
export function fakeAudioContext(onSound?: (pcm: Float32Array, rate: number, delayMs: number, src: FakeSource) => void) {
  const now = () => performance.now() / 1000;
  return {
    get currentTime() {
      return now();
    },
    createBuffer(_ch: number, n: number, rate: number) {
      const data = new Float32Array(n);
      return { data, rate, duration: n / rate, length: n, sampleRate: rate, getChannelData: () => data };
    },
    createBufferSource() {
      const s: FakeSource = {
        buffer: null,
        stopped: false,
        connect() {},
        start(at: number) {
          if (s.buffer) onSound?.(s.buffer.data, s.buffer.rate, Math.max(0, (at - now()) * 1000), s);
        },
        stop() {
          s.stopped = true;
        },
      };
      return s;
    },
  };
}

// 선형 보간으로 표본율 바꾸기 + 세기 곱하기 → int16
export function resampleTo(pcm: Float32Array, from: number, to: number, gain = 1): Int16Array {
  const m = Math.floor((pcm.length * to) / from);
  const out = new Int16Array(m);
  for (let i = 0; i < m; i++) {
    const x = (i * from) / to;
    const k = Math.floor(x);
    const f = x - k;
    const v = (pcm[k] ?? 0) * (1 - f) + (pcm[Math.min(k + 1, pcm.length - 1)] ?? 0) * f;
    out[i] = Math.max(-32768, Math.min(32767, Math.round(v * 32768 * gain)));
  }
  return out;
}

// 조각 재생기. play(wav 통째)는 /tts/stream이 없는 서버용 — 그 길이만큼 기다린다.
// onSound: 조각이 실제로 "나는" 때 16kHz int16으로 (에코 섞기용)
export function nodeAudio(o: { onSound?: (pcm16k: Int16Array) => void; play?: AudioOut["play"] } = {}): AudioOut {
  const ctx = fakeAudioContext(
    o.onSound &&
      ((pcm, rate, delayMs, src) => {
        const q = resampleTo(pcm, rate, 16000);
        setTimeout(() => !src.stopped && o.onSound!(q), delayMs);
      }),
  );
  const node = {} as AudioNode;
  return {
    play:
      o.play ??
      ((w) => {
        let stop = () => {};
        const done = new Promise<boolean>((resolve) => {
          void wavSeconds(w).then((s) => {
            const t = setTimeout(() => resolve(true), s * 1000);
            stop = () => {
              clearTimeout(t);
              resolve(false);
            };
          });
        });
        return { done, stop: () => stop() };
      }),
    stream: (body, rate) => playPcm({ ctx: ctx as unknown as Parameters<typeof playPcm>[0]["ctx"], node }, body, rate),
  };
}
