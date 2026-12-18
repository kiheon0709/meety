// 작업자 둘 (Docker): 회의를 나눠 맡고, 하나를 죽이면 다른 쪽이 이어받는지 (4번 세션 11/10, 4차 3번)
//   docker 망 meety-ops 안에 Postgres(meety-ops-pg)와 작업자 둘(meety-rt-a :8911, meety-rt-b :8912)이 떠 있어야 한다. 띄우는 법은 docs/plan/realtime-ops.md
//   이 프로세스: 가짜 두뇌(회의마다), 가짜 음성 서버(연결마다 1.5초에 final 하나), 앞단(:8910, 살아 있는 작업자에 번갈아 붙임), 폰 n대
//   npx tsx services/realtime/multiworker.ts --secret S --pg postgres://postgres:pw@127.0.0.1:55432/meety --n 4 --kill-at 10 --run 30
// 결과: tests/realtime/results/multiworker-{시각}.json
import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { promisify } from "node:util";
import { Client } from "pg";
import WebSocket, { WebSocketServer } from "ws";
import type { VoiceSocket } from "../../src/components/live/client";
import { RtPhone } from "../../src/components/live/rt-client";
import { startFakeBrain } from "../../tests/e2e/fake-brain";
import { signTicket } from "./ticket";

const run = promisify(execFile);
const argv = process.argv.slice(2);
const opt = (k: string, d?: string) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : d;
};
const N = Number(opt("n", "4"));
const SECRET = opt("secret")!;
const PG = opt("pg")!;
const KILL_AT = Number(opt("kill-at", "10")) * 1000;
const RUN = Number(opt("run", "30")) * 1000;
const WORKERS = [
  { name: "meety-rt-a", port: 8911 },
  { name: "meety-rt-b", port: 8912 },
];
const BRAIN_PORT = Number(opt("brain-port", "8990"));
const VOICE_PORT = Number(opt("voice-port", "8991"));
const LB_PORT = Number(opt("lb-port", "8910"));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const log = (...a: unknown[]) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);

// 가짜 음성 서버: 연결마다 start를 받으면 1.5초마다 final (resume이면 그 번호 다음부터), 1초마다 tick
function fakeVoice() {
  const server = http.createServer((_q, r) => r.writeHead(200, { "content-type": "application/json" }).end("{}"));
  const wss = new WebSocketServer({ server, path: "/ws" });
  let conns = 0;
  wss.on("connection", (ws) => {
    conns++;
    let timer: ReturnType<typeof setInterval> | null = null;
    ws.on("message", (data, bin) => {
      if (bin) return;
      const m = JSON.parse(String(data));
      if (m.type !== "start" || timer) return;
      let id = (m.resume?.id as number | undefined) ?? 0;
      let t = (m.resume?.t as number | undefined) ?? 0;
      timer = setInterval(() => {
        id++;
        t += 1.5;
        if (ws.readyState !== ws.OPEN) return;
        ws.send(JSON.stringify({ type: "tick", t }));
        ws.send(JSON.stringify({ type: "final", id, t0: t - 1, t1: t - 0.2, text: `말 ${id}`, speaker: "기헌" }));
      }, 1500);
    });
    ws.on("close", () => timer && clearInterval(timer));
  });
  return new Promise<{ conns: () => number; close: () => void }>((r) => server.listen(VOICE_PORT, "0.0.0.0", () => r({ conns: () => conns, close: () => (wss.close(), server.close()) })));
}

// 앞단: 새 연결을 살아 있는 작업자에 번갈아 (실제 운영의 부하 분산기 자리). 살았는지는 /health로 1초마다
function frontDoor() {
  const alive = new Set<number>(WORKERS.map((w) => w.port));
  let rr = 0;
  const check = setInterval(() => {
    for (const w of WORKERS)
      void fetch(`http://127.0.0.1:${w.port}/health`, { signal: AbortSignal.timeout(500) }).then(
        (r) => (r.ok ? alive.add(w.port) : alive.delete(w.port)),
        () => alive.delete(w.port),
      );
  }, 1000);
  const server = net.createServer((c) => {
    const ports = WORKERS.map((w) => w.port).filter((p) => alive.has(p));
    if (!ports.length) return c.destroy();
    const port = ports[rr++ % ports.length];
    const up = net.connect(port, "127.0.0.1");
    c.pipe(up).pipe(c);
    up.on("error", () => c.destroy());
    c.on("error", () => up.destroy());
  });
  return new Promise<{ close: () => void }>((r) => server.listen(LB_PORT, "127.0.0.1", () => r({ close: () => (clearInterval(check), server.close()) })));
}

// 폰이 받은 이벤트 순번을 엿보는 소켓 (빠짐, 겹침 세기)
function spySocket(seqs: number[]) {
  return (u: string): VoiceSocket => {
    const ws = new WebSocket(u);
    // 폰(RtPhone)은 onmessage를 쓰고, 여기는 따로 듣는다
    ws.on("message", (d, bin) => {
      if (bin) return;
      const j = JSON.parse(String(d));
      if (j.type === "ev") seqs.push(j.seq);
    });
    const s = ws as unknown as VoiceSocket;
    return s;
  };
}

async function main() {
  if (!SECRET || !PG) throw new Error("--secret, --pg 필요");
  const runId = `r${Date.now().toString(36)}`;
  const ids = Array.from({ length: N }, (_, i) => `${runId}m${i}`);
  // 회의 행 (작업자는 행을 만들지 않는다: 5번 prepareLiveStart 자리)
  const pg = new Client({ connectionString: PG });
  await pg.connect();
  await pg.query("insert into teams (id, name) values ('team-ops', '운영 시험') on conflict do nothing");
  for (const id of ids) await pg.query("insert into meetings (id, team_id, title, kind, status) values ($1, 'team-ops', '작업자 둘', 'live', 'live')", [id]);

  const brains = await Promise.all(ids.map(() => startFakeBrain()));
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
  await new Promise<void>((r) => proxy.listen(BRAIN_PORT, "0.0.0.0", r));
  const voice = await fakeVoice();
  const lb = await frontDoor();
  await sleep(1200); // 앞단 첫 건강 확인

  const phones = await Promise.all(
    ids.map(async (id, i) => {
      const seqs: number[] = [];
      const st = { id, finals: [] as { at: number; text: string }[], readyAt: [] as number[], toasts: [] as string[] };
      const p = new RtPhone({
        url: `ws://127.0.0.1:${LB_PORT}/rt`,
        ticket: signTicket({ m: id, k: "fake-token", r: "host", t: "team-ops", p: ["기헌"] }, SECRET),
        audio: false,
        retryMaxMs: 1000,
        openSocket: spySocket(seqs),
        dispatch: (a) => {
          if (a.src === "voice" && a.ev.type === "final" && a.ev.text) st.finals.push({ at: Date.now() - t0, text: a.ev.text });
          if (a.src === "ui" && a.type === "conn" && a.status === "on") st.readyAt.push(Date.now() - t0);
          if (a.src === "ui" && a.type === "toast") st.toasts.push(`${((Date.now() - t0) / 1000).toFixed(1)}s ${a.text}`);
        },
      });
      await sleep(i * 200);
      await p.connect();
      p.cmd({ name: "begin", save: false });
      return { p, st, seqs, brain: brains[i] };
    }),
  );
  log("폰", N, "대 붙음");
  const owners = async () => Object.fromEntries((await pg.query("select id, worker_id from meetings where id = any($1)", [ids])).rows.map((r) => [r.id, r.worker_id]));
  await sleep(KILL_AT - (Date.now() - t0));
  const before = await owners();
  log("주인", before);
  const killed = WORKERS[0].name;
  const killAt = Date.now() - t0;
  await run("docker", ["kill", killed]);
  log("죽임", killed);
  await sleep(RUN - (Date.now() - t0));
  const after = await owners();
  log("주인", after);
  for (const x of phones) x.p.cmd({ name: "end" });
  await sleep(1500);
  for (const x of phones) x.p.close();

  await sleep(1000); // 작업자가 마지막 기록을 쓰게
  const wid = (await pg.query("select id, url from rt_workers")).rows;
  const outSeqs = new Map<string, number[]>();
  for (const id of ids) outSeqs.set(id, (await pg.query("select seq from live_events where meeting_id = $1 and dir = 'out' order by seq", [id])).rows.map((r) => r.seq as number));
  const meetings = phones.map((x) => {
    const s = [...x.seqs];
    const dup = s.length - new Set(s).size;
    const got = new Set(s);
    const top = Math.max(0, ...s);
    // 저장소에 남은 나간 이벤트 중 폰이 못 받은 것 (폰이 닫히기 전 것만). 순번은 들어온 명령과 같이 세서 원래 띄엄띄엄이다
    const missing = (outSeqs.get(x.st.id) ?? []).filter((q) => q <= top && !got.has(q)).length;
    const stored = (outSeqs.get(x.st.id) ?? []).length;
    const utts = x.brain.calls.filter((c) => c.path.endsWith("/utterance")).map((c) => (c.body as { id: number }).id);
    const movedAfterKill = x.st.readyAt.filter((t) => t > killAt);
    return {
      id: x.st.id,
      ownerBefore: before[x.st.id],
      ownerAfter: after[x.st.id],
      reconnectMs: movedAfterKill.length ? movedAfterKill[0] - killAt : null,
      finalsBefore: x.st.finals.filter((f) => f.at < killAt).length,
      finalsAfter: x.st.finals.filter((f) => f.at > killAt).length,
      seqDupSeen: dup, // 폰이 다시 받은 것 (폰이 순번으로 버린다)
      outStored: stored,
      outMissingOnPhone: missing,
      brainUtterances: utts.length,
      brainUttDup: utts.length - new Set(utts).size,
      toasts: x.st.toasts,
    };
  });
  const out = { n: N, killed, killAtMs: killAt, runMs: RUN, workers: wid, voiceConns: voice.conns(), meetings };
  const dir = path.join("tests", "realtime", "results");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `multiworker-${new Date().toISOString().replace(/[-:]/g, "").slice(0, 13)}.json`);
  fs.writeFileSync(file, JSON.stringify(out, null, 1));
  console.log(JSON.stringify({ file, ...out }, null, 1));
  lb.close();
  voice.close();
  proxy.close();
  await Promise.all(brains.map((b) => b.close()));
  await pg.end();
  process.exit(0);
}

void main().catch((e) => {
  console.error(e);
  process.exit(1);
});
