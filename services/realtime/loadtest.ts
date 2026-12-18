// 컨테이너 배선 시험과 부하 시험 (4번 세션 11/10). 작업자와 음성 서버는 컨테이너, 두뇌는 이 프로세스의 가짜 두뇌(회의마다 하나).
//   작업자 컨테이너는 RT_BRAIN=http, RT_BRAIN_URL=http://host.docker.internal:{--proxy-port} 로 띄운다
//   npx tsx services/realtime/loadtest.ts --worker ws://127.0.0.1:8904/rt --secret S --n 3 --wav …/A-meeting.wav --containers meety-voice,meety-rt
// 회의 n개가 1초 간격으로 시작해 녹음을 실제 속도로 흘린다. 재는 것: 회의마다 final 수, 말끝→폰 final(A), 미티 말 수, 받은 소리,
// 컨테이너 CPU·메모리(docker stats, 2초마다). 결과: tests/realtime/results/load-n{n}-{시각}.json
import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { promisify } from "node:util";
import { RtPhone } from "../../src/components/live/rt-client";
import type { Clip } from "../../src/components/live/client";
import type { LiveAction } from "../../src/components/live/state";
import { startFakeBrain } from "../../tests/e2e/fake-brain";
import { signTicket } from "./ticket";

const run = promisify(execFile);
const argv = process.argv.slice(2);
const opt = (k: string, d?: string) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : d;
};
const N = Number(opt("n", "1"));
const WORKER = opt("worker", "ws://127.0.0.1:8904/rt")!;
const SECRET = opt("secret")!;
const WAV = opt("wav")!;
const PROXY_PORT = Number(opt("proxy-port", "8990"));
const CONTAINERS = (opt("containers", "") ?? "").split(",").filter(Boolean);
const TAIL_S = Number(opt("tail", "8"));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function pcmOf(file: string): Buffer {
  const b = fs.readFileSync(file);
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  for (let o = 12; o + 8 <= b.length; ) {
    const id = b.toString("ascii", o, o + 4);
    const size = v.getUint32(o + 4, true);
    if (id === "data") return b.subarray(o + 8, o + 8 + size);
    o += 8 + size + (size & 1);
  }
  throw new Error("wav data 없음");
}

// 소리 안 내는 폰 스피커: 받은 만큼 세고, 그 길이만큼 "튼다"
function speaker(stat: { clips: number; bytes: number }) {
  return (body: ReadableStream<Uint8Array>, rate: number): Clip => {
    stat.clips++;
    const reader = body.getReader();
    let firstR!: () => void;
    const first = new Promise<void>((r) => (firstR = r));
    let n = 0;
    let stop = false;
    const done = (async () => {
      for (;;) {
        const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
        if (done || stop) break;
        n += value!.length;
        stat.bytes += value!.length;
        firstR();
      }
      firstR();
      if (stop) return false;
      await sleep(((n / 2 / rate) * 1000) / 2);
      return !stop;
    })();
    return { first, done, stop: () => ((stop = true), void reader.cancel().catch(() => {})) };
  };
}

async function main() {
  if (!SECRET || !WAV) throw new Error("--secret, --wav 필요");
  // 회의마다 가짜 두뇌 하나, 앞에 중계 하나: /api/live/m{i}/… → i번째 가짜 두뇌의 /api/live/fake-1/…
  const brains = await Promise.all(Array.from({ length: N }, () => startFakeBrain()));
  const proxy = http.createServer((req, res) => {
    const m = /^\/api\/live\/r\w+m(\d+)(\/.*)?$/.exec((req.url ?? "").split("?")[0]);
    const b = m ? brains[Number(m[1])] : undefined;
    if (!b) return res.writeHead(404).end();
    const url = new URL(req.url!, "http://x");
    const fwd = http.request({ host: "127.0.0.1", port: b.port, method: req.method, path: `/api/live/fake-1${m![2] ?? ""}${url.search}`, headers: { ...req.headers, host: `127.0.0.1:${b.port}` } }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    });
    fwd.on("error", () => res.writeHead(502).end());
    req.pipe(fwd);
  });
  await new Promise<void>((r) => proxy.listen(PROXY_PORT, "0.0.0.0", r));

  // 컨테이너 CPU·메모리 표본
  const stats: { at: number; name: string; cpu: number; memMiB: number }[] = [];
  let sampling = CONTAINERS.length > 0;
  const t0 = Date.now();
  const sampler = (async () => {
    while (sampling) {
      try {
        const { stdout } = await run("docker", ["stats", "--no-stream", "--format", "{{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}", ...CONTAINERS]);
        for (const line of stdout.trim().split("\n")) {
          const [name, cpu, mem] = line.split("\t");
          const mm = /([\d.]+)\s*(MiB|GiB|KiB)/.exec(mem ?? "");
          const memMiB = mm ? Number(mm[1]) * (mm[2] === "GiB" ? 1024 : mm[2] === "KiB" ? 1 / 1024 : 1) : NaN;
          stats.push({ at: Date.now() - t0, name, cpu: Number.parseFloat(cpu), memMiB });
        }
      } catch {
        /* docker 없음 */
      }
      await sleep(2000);
    }
  })();

  const pcm = pcmOf(WAV);
  const runId = `r${Date.now().toString(36)}`; // 회차마다 다른 회의 번호 (작업자에 앞 회차 세션이 남아 있어도 안 섞이게)
  const meetings = await Promise.all(
    brains.map(async (_b, i) => {
      await sleep(i * 1000); // 회의마다 1초씩 늦게 시작
      const st = { finals: 0, speaks: 0, clips: 0, bytes: 0, A: [] as number[], toasts: [] as string[] };
      let audioStart = 0;
      const dispatch = (a: LiveAction) => {
        if (a.src === "voice" && a.ev.type === "final" && a.ev.text) {
          st.finals++;
          if (audioStart) st.A.push(Date.now() - (audioStart + a.ev.t1 * 1000));
        }
        if (a.src === "agent" && a.ev.type === "speak") st.speaks++;
        if (a.src === "ui" && a.type === "toast") st.toasts.push(a.text);
      };
      const phone = new RtPhone({ url: WORKER, ticket: signTicket({ m: `${runId}m${i}`, k: "fake-token", r: "host", p: ["기헌", "준영", "태은", "지호"] }, SECRET), audio: true, dispatch, player: speaker(st) });
      await phone.connect();
      await sleep(800); // 작업자가 음성 서버에 붙을 때까지
      phone.cmd({ name: "begin", save: false });
      await sleep(300);
      audioStart = Date.now();
      for (let o = 0, k = 0; o < pcm.length; o += 2048, k++) {
        const wait = audioStart + (k * 1024 * 1000) / 16000 - Date.now();
        if (wait > 0) await sleep(wait);
        phone.sendPcm(new Uint8Array(pcm.subarray(o, o + 2048)));
      }
      const tail = Date.now() + TAIL_S * 1000;
      while (Date.now() < tail) {
        await sleep(64);
        phone.sendPcm(new Uint8Array(2048));
      }
      phone.cmd({ name: "end" });
      await sleep(1000);
      phone.close();
      const posts = brains[i].calls.filter((c) => c.path.endsWith("/utterance")).length;
      return { meeting: `${runId}m${i}`, ...st, brainUtterances: posts };
    }),
  );
  sampling = false;
  await sampler;
  proxy.close();
  await Promise.all(brains.map((b) => b.close()));

  const med = (a: number[]) => (a.length ? [...a].sort((x, y) => x - y)[a.length >> 1] : NaN);
  const p90 = (a: number[]) => (a.length ? [...a].sort((x, y) => x - y)[Math.floor(a.length * 0.9)] : NaN);
  const allA = meetings.flatMap((m) => m.A);
  const byName = (n: string) => stats.filter((s) => s.name === n);
  const containers = Object.fromEntries(
    CONTAINERS.map((n) => {
      const s = byName(n);
      const busy = s.filter((x) => x.at > 3000); // 처음 몇 초(붙는 중)는 뺀다
      return [n, { cpuP50: med(busy.map((x) => x.cpu)), cpuP90: p90(busy.map((x) => x.cpu)), cpuMax: Math.max(...busy.map((x) => x.cpu)), memMaxMiB: Math.round(Math.max(...s.map((x) => x.memMiB))) }];
    }),
  );
  const out = { n: N, wav: path.basename(WAV), A_p50: med(allA), A_p90: p90(allA), finals: meetings.map((m) => m.finals), speaks: meetings.map((m) => m.speaks), containers, meetings, stats };
  const dir = path.join("tests", "realtime", "results");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `load-n${N}-${new Date().toISOString().replace(/[-:]/g, "").slice(0, 13)}.json`);
  fs.writeFileSync(file, JSON.stringify(out, null, 1));
  console.log(JSON.stringify({ file, n: N, A_p50: out.A_p50, A_p90: out.A_p90, finals: out.finals, speaks: out.speaks, clips: meetings.map((m) => m.clips), utt: meetings.map((m) => m.brainUtterances), toasts: meetings.flatMap((m) => m.toasts).slice(0, 5), containers }));
  process.exit(0);
}

void main().catch((e) => {
  console.error(e);
  process.exit(1);
});
