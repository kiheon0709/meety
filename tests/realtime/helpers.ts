// 실시간 작업자 시험 도구: 가짜 음성 서버, 가짜 폰 스피커
import http from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocketServer } from "ws";
import type { VoiceEvent } from "../../src/lib/live/contract";
import type { Clip } from "../../src/components/live/client";

// 가짜 음성 서버: /ws는 start를 받으면 녹화 이벤트를 시각대로, /tts/stream은 0.25초 무음 PCM, /tts/prefetch
export async function fakeVoice(script: (VoiceEvent & { recv: number })[], SCALE = 1) {
  const got: { ws: unknown[]; http: { path: string; token?: string; body: unknown }[]; wsToken: string | null; pcmBytes: number } = { ws: [], http: [], wsToken: null, pcmBytes: 0 };
  let replayed = false;
  let finish!: () => void;
  const done = new Promise<void>((r) => (finish = r));
  const server = http.createServer((req, res) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => {
      const p = (req.url ?? "").split("?")[0];
      got.http.push({ path: p, token: req.headers["x-voice-token"] as string | undefined, body: b ? JSON.parse(b) : undefined });
      if (p === "/tts/stream") {
        res.writeHead(200, { "content-type": "audio/L16;rate=24000;channels=1", "x-sample-rate": "24000" });
        // 두 조각으로 (홀수 바이트 경계도 지나가게)
        const pcm = Buffer.alloc(24000 * 0.25 * 2, 1);
        res.write(pcm.subarray(0, 4801));
        setTimeout(() => res.end(pcm.subarray(4801)), 5);
        return;
      }
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ queued: 1, cached: 0 }));
    });
  });
  const wss = new WebSocketServer({ server, path: "/ws" });
  wss.on("connection", (ws, req) => {
    got.wsToken = new URL(req.url ?? "", "http://x").searchParams.get("token");
    ws.on("message", (data, bin) => {
      if (bin) return void (got.pcmBytes += (data as Buffer).length);
      const m = JSON.parse(String(data));
      got.ws.push(m);
      if (m.type === "start" && !replayed) {
        replayed = true;
        const evs = [...script].sort((a, b) => a.recv - b.recv);
        for (const e of evs) {
          // eslint-disable-next-line @typescript-eslint/no-unused-vars
          const { recv, audio, ...ev } = e as typeof e & { audio?: number };
          setTimeout(() => ws.readyState === ws.OPEN && ws.send(JSON.stringify(ev)), recv * 1000 * SCALE);
        }
        setTimeout(finish, (evs.at(-1)!.recv + 1) * 1000 * SCALE);
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  return { url: `ws://127.0.0.1:${port}/ws`, got, done, close: () => new Promise<void>((r) => (wss.close(), server.close(() => r()))) };
}

// 폰 스피커 흉내: 조각을 다 받으면 그 길이(빠르게)만큼 "틀고" 끝. 첫 조각에 시작
export function fakePlayer(log: { rate: number; bytes: number; stopped: boolean }[]) {
  return (body: ReadableStream<Uint8Array>, rate: number): Clip => {
    const rec = { rate, bytes: 0, stopped: false };
    log.push(rec);
    const reader = body.getReader();
    let stop!: () => void;
    const stopped = new Promise<false>((r) => (stop = () => r(false)));
    let firstR!: () => void;
    const first = new Promise<void>((r) => (firstR = r));
    const done = (async () => {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        rec.bytes += value.length;
        firstR();
      }
      firstR();
      return Promise.race([new Promise<true>((r) => setTimeout(() => r(true), ((rec.bytes / 2 / rate) * 1000) / 4)), stopped]);
    })();
    return { first, done, stop: () => ((rec.stopped = true), reader.cancel().catch(() => {}), stop()) };
  };
}

