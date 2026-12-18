// 서버 재생기: LiveClient가 "틀어라"고 준 소리를 폰으로 흘리고, 폰의 play 알림으로 첫 소리와 끝을 안다.
// 지휘(LiveClient.Voice)는 브라우저에서와 똑같이 first(→ 음성 서버 tts on)와 done(→ 다음 문장)을 기다린다.
// 폰이 알림을 안 주면(소리 안 내는 폰뿐, 끊김) 소리 길이로 대신 푼다 — silentAudio와 같은 셈.
import type { AudioOut, Clip } from "../../src/components/live/client";
import { encodeAudio, type ServerMsg } from "./protocol";

export interface PhoneSink {
  json(m: ServerMsg): void;
  bin(b: Uint8Array): void;
  hasAudio(): boolean; // 소리 내는 폰이 붙어 있나
}

export interface PhoneAudioOpts {
  ackMs?: number; // 첫 조각을 보낸 뒤 이만큼 start 알림이 없으면 그냥 시작한 것으로 (기본 1500)
  tailMs?: number; // 소리 길이 뒤 이만큼 end 알림이 없으면 끝난 것으로 (기본 1000, 소리 폰이 없으면 0)
  frameBytes?: number; // 폰으로 보내는 한 덩어리 최대 크기 (기본 4800 = 24kHz 0.1초)
  trace?: (kind: string, data?: unknown) => void;
}

type Waiter = { start(): void; end(): void };

// wav에서 표본율과 data 시작 위치 (모르는 덩어리는 건너뜀)
export function wavInfo(b: Uint8Array): { rate: number; data: number; len: number } | null {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const tag = (o: number) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
  if (b.length < 12 || tag(0) !== "RIFF" || tag(8) !== "WAVE") return null;
  let rate = 0;
  for (let o = 12; o + 8 <= b.length; ) {
    const id = tag(o);
    const size = v.getUint32(o + 4, true);
    if (id === "fmt ") rate = v.getUint32(o + 12, true);
    if (id === "data") return rate ? { rate, data: o + 8, len: Math.min(size, b.length - o - 8) } : null;
    o += 8 + size + (size & 1);
  }
  return null;
}

export class PhoneAudio implements AudioOut {
  private seq = 0;
  private waiting = new Map<number, Waiter>();
  constructor(
    private sink: PhoneSink,
    private opts: PhoneAudioOpts = {},
  ) {}

  // 폰이 보낸 play 알림
  onPlay(clip: number, state: "start" | "end", gaps?: number, gapMs?: number) {
    if (state === "end" && typeof gaps === "number") this.opts.trace?.("clip_gaps", { clip, gaps, gapMs: typeof gapMs === "number" ? gapMs : 0 }); // 폰에서 소리가 빈 것 (작업자 회의 요약)
    const w = this.waiting.get(clip);
    if (!w) return;
    if (state === "start") {
      this.opts.trace?.("clip_play", { clip }); // 홉 phone (hops.ts)
      w.start();
    }
    else w.end();
  }

  play(wav: Blob): Clip {
    const body = new ReadableStream<Uint8Array>({
      async start(c) {
        const b = new Uint8Array(await wav.arrayBuffer());
        const info = wavInfo(b);
        if (info) c.enqueue(b.subarray(info.data, info.data + info.len));
        c.close();
      },
    });
    // 표본율은 머리를 읽어야 알아서, 먼저 읽고 흘린다
    let inner: Clip | null = null;
    let stopped = false;
    const ready = wav
      .slice(0, 256)
      .arrayBuffer()
      .then((h) => wavInfo(new Uint8Array(h))?.rate ?? 16000)
      .then((rate) => {
        inner = this.stream(body, rate);
        if (stopped) inner.stop();
        return inner;
      });
    return {
      first: ready.then((c) => c.first),
      loaded: ready.then((c) => c.loaded),
      done: ready.then((c) => c.done),
      stop: () => {
        stopped = true;
        inner?.stop();
      },
    };
  }

  stream(body: ReadableStream<Uint8Array>, rate: number): Clip {
    const id = ++this.seq;
    const { trace } = this.opts;
    const frame = this.opts.frameBytes ?? 4800;
    const reader = body.getReader();
    let stopped = false;
    let bytes = 0;
    let firstAt = 0;
    let firstR!: () => void;
    const first = new Promise<void>((r) => (firstR = r));
    let loadedR!: () => void;
    const loaded = new Promise<void>((r) => (loadedR = r));
    let doneR!: (ok: boolean) => void;
    const done = new Promise<boolean>((r) => (doneR = r));
    const timers: ReturnType<typeof setTimeout>[] = [];
    let started = false;
    let finished = false;
    const finish = (ok: boolean) => {
      if (finished) return;
      finished = true;
      for (const t of timers) clearTimeout(t);
      this.waiting.delete(id);
      firstR();
      loadedR();
      doneR(ok);
    };
    const start = () => {
      if (started) return;
      started = true;
      firstR();
    };
    this.waiting.set(id, { start, end: () => (start(), finish(!stopped)) });
    this.sink.json({ type: "clip", clip: id, rate });

    void (async () => {
      try {
        for (;;) {
          const { value, done: end } = await reader.read();
          if (end || stopped) break;
          for (let o = 0; o < value.length && !stopped; o += frame) {
            const part = value.subarray(o, o + frame);
            this.sink.bin(encodeAudio(id, part));
            bytes += part.length;
            if (!firstAt) {
              firstAt = Date.now();
              trace?.("clip_first_sent", { clip: id });
              // 소리 폰이 없으면 보낸 때를 시작으로, 있으면 알림을 기다리되 너무 늦으면 그냥
              if (!this.sink.hasAudio()) start();
              else timers.push(setTimeout(() => (started ? null : (trace?.("play_ack_timeout", { clip: id }), start())), this.opts.ackMs ?? 1500));
            }
          }
        }
      } catch {
        /* 끊겼으면 받은 데까지 */
      }
      if (stopped) return;
      this.sink.json({ type: "clip_end", clip: id });
      loadedR();
      if (!firstAt) return finish(true); // 소리가 하나도 없었다
      const durMs = ((bytes >> 1) / rate) * 1000;
      const tail = this.sink.hasAudio() ? (this.opts.tailMs ?? 1000) : 0;
      timers.push(setTimeout(() => (trace?.(tail ? "play_end_timeout" : "play_end_est", { clip: id }), finish(true)), Math.max(0, firstAt + durMs + tail - Date.now())));
    })();

    return {
      first,
      loaded,
      done,
      stop: () => {
        if (finished) return;
        stopped = true;
        reader.cancel().catch(() => {});
        this.sink.json({ type: "flush", clip: id });
        finish(false);
      },
    };
  }
}
