// 옛 경로와 새 경로 지연 비교 (설계 9장 6단계). 같은 녹음, 같은 두뇌 코드, 같은 음성 서버로 길만 바꿔 잰다.
//   옛 경로: 폰(LiveClient) ─WS─ 음성 서버, 폰 ─HTTP/SSE─ 두뇌, 폰 ─HTTP─ /tts/stream   (폰을 세 번 오간다)
//   새 경로: 폰(RtPhone) ─WS 하나─ 작업자(LiveClient + 두뇌 함수 호출) ─내부─ 음성 서버
// 폰과 서버 사이 한쪽 지연(--delay ms)을 폰 쪽 송수신에 똑같이 넣는다. 두뇌는 이 프로세스 안 meeting.ts (옛 경로는
// 라우트 함수를 HTTP로 감싼 작은 서버로, Next 개발 서버의 느림은 빼고 길 차이만 본다). 모든 시각은 같은 시계.
//
//   GALPI_DB_PATH=data/rt-bench.db npx tsx services/realtime/bench.ts --path old|new --delay 40 --wav …/wake.wav
//   음성 서버: RT_VOICE_URL(기본 ws://127.0.0.1:8804/ws), VOICE_INTERNAL_TOKEN
//   결과: tests/realtime/results/bench-{path}-d{delay}-{시각}.json
import "../../scripts/env";
import fs from "node:fs";
import { monitorEventLoopDelay } from "node:perf_hooks";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import Database from "better-sqlite3";
import { LiveClient, fetchStream, type AudioOut, type Clip, type VoiceSocket } from "../../src/components/live/client";
import { RtPhone } from "../../src/components/live/rt-client";
import type { LiveAction } from "../../src/components/live/state";
import { getMeeting, shutdownMeetings, startMeeting } from "../../src/lib/live/meeting";
import { direct, setLlm, type LlmFn } from "../../src/lib/live/llm";
import { firstPhrase } from "../../src/lib/live/brain/answer";
import { JitterSchedule, newJitterState } from "../../src/components/live/jitter";
import { ANSWER_SYSTEM, WATCH_SYSTEM } from "../../src/lib/live/prompts";
import * as streamRoute from "../../src/app/api/live/[meetingId]/stream/route";
import { localBrain, localKeyOk } from "./brain-local";
import { docsForSpace } from "../../src/lib/live/docs";
import { rolesFor } from "../../src/components/app/prep";
import { startRtServer } from "./server";
import { signTicket } from "./ticket";
import { analyze, type Mark } from "./bench-analyze";

const argv = process.argv.slice(2);
const opt = (k: string, d?: string) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : d;
};
const PATH = opt("path", "new") as "old" | "new";
const DELAY = Number(opt("delay", "0")); // 폰 ↔ 서버 한쪽 (ms)
const WAV = opt("wav")!;
if ((PATH !== "old" && PATH !== "new") || !Number.isFinite(DELAY) || DELAY < 0) throw new Error(`--path old|new, --delay 숫자 (받은 것: ${PATH}, ${opt("delay")})`);
const VOICE = process.env.RT_VOICE_URL || "ws://127.0.0.1:8804/ws";
const VTOKEN = process.env.VOICE_INTERNAL_TOKEN || "";
const TAIL_S = Number(opt("tail", "12")); // 녹음 뒤 대답을 기다리는 시간
// --fake-llm ms: 모델을 부르지 않는다. 대답(lead) 요청이 시작된 때를 적고 ms 뒤 첫 글을 낸다. 지켜보기는 "할 일 없음", 그 밖의 역할은 실패로
const FAKE_LLM = opt("fake-llm");
// --solo: 참석자 한 명 (1:1이면 부름 대답 전에 받침말 대신 생각 소리 "음…"을 낸다, 실제 부름 측정과 같게)
const SOLO = argv.includes("--solo");
// 새 팀 대본 (11/14 call-answer): --space 이름일부 --participants 지호,민수,서연 --mode brainstorm --participation 8 --docs (그 팀에 묶인 자료 모두)
// --agenda "제목|기대1,기대2". 없으면 전과 같다 (5조, 네 사람, mid)
const SPACE = opt("space");
const PEOPLE = opt("participants");
const MODE = opt("mode") as "decision" | "brainstorm" | "presentation" | undefined;
const DIAL = opt("participation");
const AGENDA = opt("agenda");
const t0 = Date.now();
const now = () => Date.now() - t0;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// 망 흔들림 흉내 (11/14): --jitter ms(한쪽 지연에 ±), --stall-every 초마다 --stall-ms만큼 멎음. 차례는 지킨다(TCP처럼 앞 묶음을 못 앞지름)
const JITTER_MS = Number(opt("jitter", "0"));
const STALL_EVERY_S = Number(opt("stall-every", "0"));
const STALL_MS = Number(opt("stall-ms", "300"));
const lanes = { up: 0, down: 0 }; // 방향마다 마지막으로 건네준 때
function laneAt(lane: "up" | "down"): number {
  const t = Date.now();
  let at = t + DELAY + (JITTER_MS ? (Math.random() * 2 - 1) * JITTER_MS : 0);
  if (STALL_EVERY_S > 0) {
    // t0부터 STALL_EVERY_S마다 STALL_MS 동안 아무것도 안 건너간다
    const period = STALL_EVERY_S * 1000;
    const inPeriod = (at - t0) % period;
    if (inPeriod > period - STALL_MS) at += period - inPeriod;
  }
  at = Math.max(at, lanes[lane]);
  lanes[lane] = at;
  return at - t;
}
const later = (fn: () => void, lane: "up" | "down" = "down") => {
  if (!DELAY && !JITTER_MS && !STALL_EVERY_S) return fn();
  const ms = laneAt(lane);
  return ms > 0 ? setTimeout(fn, ms) : fn();
};

// ── 기록 ──
const marks: Mark[] = [];
const mark = (kind: string, data?: unknown) => marks.push({ at: now(), kind, data });

// 폰 스피커 흉내: 첫 조각이 폰에 닿은 때를 적고, 소리 길이만큼 "튼다"
// 폰 스피커 흉내: 조각이 폰에 닿은 때를 적고, 새 재생기(흔들림 받이, jitter.ts)와 예전 재생기(오는 대로 지금+20ms)가
// 같은 도착 순서로 소리를 걸었을 때 소리가 빈 횟수와 시간을 같이 센다 (11/14). 첫 소리 표시(phone_first_audio)는 예전처럼 첫 조각이 닿은 때
const benchJitter = newJitterState();
function phoneSpeaker(tag: string): Required<Pick<AudioOut, "stream">> & AudioOut {
  const stream = (body: ReadableStream<Uint8Array>, rate: number): Clip => {
    const reader = body.getReader();
    let firstR!: () => void;
    const first = new Promise<void>((r) => (firstR = r));
    let loadedR!: () => void;
    const loaded = new Promise<void>((r) => (loadedR = r));
    let stopped = false;
    let got = false;
    let arrivedAt = 0;
    const now = () => Date.now() / 1000;
    const sched = new JitterSchedule(now, benchJitter);
    let firstPlay: number | null = null;
    const old = { at: 0, gaps: 0, gapMs: 0 };
    let left = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      clearTimeout(timer);
      const due = sched.dueIn();
      if (due !== null) timer = setTimeout(() => sched.flush(), due);
    };
    const done = (async () => {
      for (;;) {
        const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
        if (done || stopped) break;
        if (!got) {
          got = true;
          arrivedAt = now();
          mark("phone_first_audio", { tag });
          firstR();
        }
        const n = (value!.length + left) >> 1;
        left = (value!.length + left) & 1;
        const dur = n / rate;
        // 예전 재생기
        const t = now();
        if (old.at > 0 && old.at < t + 0.02) {
          if (old.at < t) {
            old.gaps++;
            old.gapMs += (t + 0.02 - old.at) * 1000;
          }
        }
        old.at = Math.max(old.at, t + 0.02) + dur;
        // 새 재생기
        sched.push(dur, (at) => (firstPlay ??= at));
        arm();
      }
      clearTimeout(timer);
      sched.flush();
      firstR();
      loadedR();
      if (stopped) return false;
      sched.settle();
      mark("phone_clip", { tag, gaps: sched.gaps, gapMs: Math.round(sched.gapMs), oldGaps: old.gaps, oldGapMs: Math.round(old.gapMs), startDelayMs: firstPlay !== null ? Math.round((firstPlay - arrivedAt) * 1000) : null, startMs: benchJitter.startMs });
      const rest = (sched.end - now()) * 1000;
      if (rest > 0) await sleep(rest);
      return !stopped;
    })();
    return { first, loaded, done, stop: () => ((stopped = true), clearTimeout(timer), void reader.cancel().catch(() => {})) };
  };
  return {
    stream,
    play: (wav: Blob) => {
      const body = new ReadableStream<Uint8Array>({
        async start(c) {
          c.enqueue(new Uint8Array(await wav.arrayBuffer()).subarray(44));
          c.close();
        },
      });
      return stream(body, 24000);
    },
  };
}

const WATCH_NONE = JSON.stringify({ conflict: { found: false, node_ids: [], fact_ids: [], said: "", against: "" }, agreement: { found: false, title: "", from: null, to: "", utt_ids: [] }, call: { addressed: true, want: "question", question: "" }, resolved: [] });
function fakeLlm(firstMs: number): LlmFn {
  return (async (role, input) => {
    const stat = { role, model: "fake", ms: firstMs, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
    if (input.system[0] === WATCH_SYSTEM) return { text: WATCH_NONE, out: input.schema ? input.schema.parse(JSON.parse(WATCH_NONE)) : WATCH_NONE, stat };
    // 그 밖의 역할(요약, 먼저 꺼내기 계획, 두 번째 눈 …): 할 일 없음으로. 예전처럼 오류를 내면 실패가 쌓여 두뇌가 쉬고(health down)
    // 받침말까지 안 나왔다 (11/13). 꼴이 정해진 답은 빈 값으로 읽어 보고, 안 되면 오류
    if (input.system[0] !== ANSWER_SYSTEM) {
      if (!input.schema) return { text: "NONE", out: "NONE", stat };
      const empty = input.schema.safeParse({});
      if (empty.success) return { text: "{}", out: empty.data, stat };
      throw new Error(`가짜 모델: ${role}은 안 함`);
    }
    const q = /## 질문\n[^:]*: (.*)/.exec(input.user)?.[1] ?? "";
    mark("lead_req", { q });
    await sleep(firstMs);
    const text = `네, ${q.replace(/^미티야?,?\s*/, "").slice(0, 10)} 말씀이죠.\n지금 보여 드릴게요.\n근거:`; // 질문마다 다른 글 (목소리 캐시에 없게)
    input.onText?.(text);
    mark("lead_first", { q });
    return { text, out: text, stat };
  }) as LlmFn;
}

// 폰 쪽 WebSocket에 지연을 넣는다 (보낼 때, 받을 때 각각 DELAY)
function delayedSocket(url: string): VoiceSocket {
  const ws = new WebSocket(url);
  const proxy: VoiceSocket = {
    get readyState() {
      return ws.readyState;
    },
    binaryType: "arraybuffer",
    send: (d) => later(() => ws.readyState === 1 && ws.send(d as never), "up"),
    close: () => ws.close(),
    onopen: null,
    onmessage: null,
    onerror: null,
    onclose: null,
  };
  ws.binaryType = "arraybuffer";
  ws.onopen = () => proxy.onopen?.();
  ws.onmessage = (m) => later(() => proxy.onmessage?.({ data: m.data }));
  ws.onerror = () => proxy.onerror?.();
  ws.onclose = () => later(() => proxy.onclose?.());
  return proxy;
}

// 옛 경로 폰의 HTTP: 올릴 때 DELAY, 응답 머리가 올 때 DELAY
const delayedFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  if (DELAY) await sleep(DELAY);
  const r = await fetch(input, init);
  if (DELAY) await sleep(DELAY);
  return r;
}) as typeof fetch;

// 옛 경로 두뇌: /api/live/{id}/{path} 라우트 함수를 그대로 HTTP로 (Next 대신)
async function brainHttp() {
  const routes = await import("./brain-local");
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url ?? "", "http://x");
    const m = /^\/api\/live\/([^/]+)\/([a-z]+)$/.exec(u.pathname);
    if (!m) return res.writeHead(404).end();
    const [, id, p] = m;
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
    if (p === "stream") {
      const r = await streamRoute.GET(new Request(`http://x${req.url}`, { headers }), { params: Promise.resolve({ meetingId: decodeURIComponent(id) }) });
      res.writeHead(r.status, Object.fromEntries(r.headers));
      const reader = r.body!.getReader();
      req.on("close", () => void reader.cancel().catch(() => {}));
      for (;;) {
        const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
        if (done) break;
        res.write(value);
      }
      return res.end();
    }
    let raw = "";
    for await (const c of req) raw += c;
    const port = routes.localBrain(decodeURIComponent(id), headers.get("x-live-token") ?? undefined);
    const r = (await port.post(p, raw ? JSON.parse(raw) : undefined)) as Response;
    res.writeHead(r.status, { "content-type": "application/json" });
    res.end(await r.text());
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() };
}

function pcmOf(file: string): Buffer {
  const b = fs.readFileSync(file);
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  for (let o = 12; o + 8 <= b.length; ) {
    const id = b.toString("ascii", o, o + 4);
    const size = v.getUint32(o + 4, true);
    if (id === "fmt " && (v.getUint32(o + 12, true) !== 16000 || v.getUint16(o + 10, true) !== 1)) throw new Error("16kHz 모노 wav만");
    if (id === "data") return b.subarray(o + 8, o + 8 + size);
    o += 8 + size + (size & 1);
  }
  throw new Error("wav data 없음");
}

// 이 프로세스(옛: 폰+두뇌, 새: 폰+작업자+두뇌) 이벤트 루프가 얼마나 막혔나. 새 경로는 폰 소리가 루프를 한 번 더 지나 음성 서버로 간다
const loopDelay = monitorEventLoopDelay({ resolution: 10 });
loopDelay.enable();

async function main() {
  const db = new Database(process.env.GALPI_DB_PATH!, { readonly: true, fileMustExist: true });
  const rows = db.prepare("SELECT id, name FROM spaces ORDER BY created_at").all() as { id: string; name: string }[];
  db.close();
  const spaceId = (rows.find((r) => r.name.includes(SPACE ?? "5조")) ?? rows[0]).id;
  const participants = PEOPLE ? PEOPLE.split(",") : SOLO ? ["기헌"] : ["기헌", "준영", "태은", "지호"];
  if (FAKE_LLM) setLlm(fakeLlm(Number(FAKE_LLM)));
  // 진짜 모델: 대답 첫 구 호출(speak 줄, 대답 지시문)이 언제 시작하고 첫 구가 언제 나오나 (두뇌 B를 나누려고, 11/14)
  else
    setLlm((async (role, input) => {
      if (role !== "speak" || input.system[0] !== ANSWER_SYSTEM) return direct(role, input);
      const q = /## 질문\n[^:]*: (.*)/.exec(input.user)?.[1] ?? "";
      mark("lead_req", { q, route: input.route });
      let said = false;
      const onText = (t: string) => {
        if (!said && (firstPhrase(t) || t.includes("\n"))) {
          said = true;
          mark("lead_first", { q });
        }
        input.onText?.(t);
      };
      const r = await direct(role, { ...input, onText });
      mark("lead_done", { q, ms: r.stat.ms, model: r.stat.model, firstTokenMs: r.stat.firstTokenMs });
      return r;
    }) as LlmFn);
  const dial = DIAL !== undefined ? Number(DIAL) : undefined;
  const [agTitle, agExp] = (AGENDA ?? "회의|").split("|");
  const m = startMeeting({
    spaceId,
    title: `실시간 경로 비교 (${PATH}, ${DELAY}ms)`,
    participants,
    intensity: dial === undefined ? "mid" : dial >= 7 ? "high" : dial <= 2 ? "low" : "mid",
    agenda: [{ title: agTitle, expected: agExp ? agExp.split(",") : [] }],
    ...(argv.includes("--docs") ? { docIds: docsForSpace(spaceId).map((d) => d.id) } : {}),
    ...(MODE ? { mode: MODE, roles: rolesFor(MODE) } : {}),
    ...(dial !== undefined ? { participation: dial } : {}),
    ...(SPACE ? { host: participants[0] } : {}),
  });
  await m.templatesReady;
  mark("meeting_ready");
  const dispatch = (a: LiveAction) => {
    if (a.src === "voice" && a.ev.type === "final") mark("phone_final", { id: a.ev.id, t1: a.ev.t1, text: a.ev.text });
    if (a.src === "agent" && a.ev.type === "speak") mark("phone_speak", { actionId: a.ev.actionId, kind: a.ev.kind, text: a.ev.text });
    // 소리 말고 낸 것 (생각·카드·손들기·사설) — 역할별로 무엇이 소리로 나갔나 보려고
    if (a.src === "agent" && (a.ev.type === "think" || a.ev.type === "show" || a.ev.type === "hand_raise" || a.ev.type === "private")) {
      const e = a.ev as { type: string; kind?: string; text?: string; preview?: string; canvas?: { title?: string; lines?: string[] } };
      mark("phone_agent", { type: e.type, kind: e.kind, text: e.text ?? e.preview ?? [e.canvas?.title, ...(e.canvas?.lines ?? [])].join(" / ") });
    }
  };
  const voiceUrl = VTOKEN ? `${VOICE}?token=${encodeURIComponent(VTOKEN)}` : VOICE;
  const voiceHeaders = VTOKEN ? { "x-voice-token": VTOKEN } : undefined;
  let sendPcm: (b: Uint8Array) => void;
  let begin: () => void;
  let finish: () => Promise<void>;
  // 지휘가 무엇을 언제 받았나 (옛 경로: 폰 안, 새 경로: 서버 안)
  const conductorTrace = (kind: string, data?: unknown) => {
    const d = data as { type?: string; kind?: string; actionId?: string; id?: number; t1?: number; text?: string; sentences?: string[] };
    if (kind === "voice" && d?.type === "final") mark("cond_final", { id: d.id, t1: d.t1 });
    if (kind === "voice" && (d?.type === "speech_end" || d?.type === "gap" || d?.type === "speech_start" || d?.type === "barge_in")) mark(`cond_${d.type}`, d);
    if (kind === "voice" && d?.type === "partial") mark("cond_partial", { id: d.id, text: d.text, stable: (d as { stable?: number }).stable }); // 미리 만들기가 본 글과 final을 견주려고
    if (kind === "agent" && d?.type === "speak") mark("cond_speak", { actionId: d.actionId, kind: d.kind, text: d.text, first: d.sentences?.[0] ?? d.text });
    if (kind === "first_sound") mark("cond_first_sound", d);
    if (kind === "backchannel" || kind === "blip_cut") mark(`cond_${kind}`, d);
    if (kind === "tts_ready") mark("cond_tts_ready", d);
    if (kind === "tts_hot") mark("cond_tts_hot", d);
    if (kind === "bridge") mark("cond_bridge", d);
  };

  if (PATH === "old") {
    const brain = await brainHttp();
    const c = new LiveClient({
      meetingId: m.id,
      token: m.controlToken,
      brain: brain.url,
      voiceUrl,
      voiceHeaders,
      voiceSession: m.id,
      dispatch,
      openStream: (url, h) => fetchStream(fetch)(url, { open: () => later(h.open), error: (x) => later(() => h.error(x)), message: (d, e) => later(() => h.message(d, e)) }),
      openVoice: delayedSocket,
      fetch: delayedFetch,
      audio: phoneSpeaker("old"),
      participants,
      trace: conductorTrace,
    });
    c.connectStream();
    await c.connectVoice();
    sendPcm = (b) => c.sendPcm(b);
    begin = () => c.begin({ save: false });
    finish = async () => {
      c.close();
      brain.close();
    };
  } else {
    const SECRET = "bench";
    const rt = await startRtServer({
      ticketSecret: SECRET,
      voiceUrl: VOICE,
      voiceToken: VTOKEN || undefined,
      brain: (t) => localBrain(t.m, t.k),
      authorize: (t) => localKeyOk(t.m, t.k),
      trace: conductorTrace,
    });
    const phone = new RtPhone({
      url: rt.url,
      ticket: signTicket({ m: m.id, k: m.controlToken, r: "host", p: participants }, SECRET),
      audio: true,
      dispatch,
      player: phoneSpeaker("new").stream,
      openSocket: delayedSocket,
    });
    await phone.connect();
    await sleep(500); // 작업자가 음성 서버에 붙을 때까지
    sendPcm = (b) => phone.sendPcm(b);
    begin = () => phone.cmd({ name: "begin", save: false });
    finish = async () => {
      phone.close();
      await rt.close();
    };
  }

  // 녹음을 실제 속도로 (0.064초 조각). 조각마다 "폰이 보낸 때"를 오디오 시계로 기억한다
  begin();
  await sleep(300);
  const pcm = pcmOf(WAV);
  const FRAME = 2048; // 1024표본
  const start = Date.now();
  mark("audio_start");
  for (let o = 0, k = 0; o < pcm.length; o += FRAME, k++) {
    const due = start + (k * 1024 * 1000) / 16000;
    const wait = due - Date.now();
    if (wait > 0) await sleep(wait);
    sendPcm(new Uint8Array(pcm.subarray(o, o + FRAME)));
  }
  // 녹음 뒤 조용한 소리 (말 끝 판단과 마지막 대답)
  const silence = new Uint8Array(FRAME);
  const tailEnd = Date.now() + TAIL_S * 1000;
  for (let k = 0; Date.now() < tailEnd; k++) {
    await sleep(64);
    sendPcm(silence);
  }
  const cost = getMeeting(m.id)!.stats.reduce((a, s) => a + s.cost, 0);
  // 미리 돌린 대답·받침말 기록 (버린 것 세기) + 호출마다 값 (버린 미리 만들기의 값을 가르려고)
  const partialLog = getMeeting(m.id)!.partialLog;
  const calls = getMeeting(m.id)!.stats.map((s) => ({ role: s.role, model: s.model, ms: s.ms, cost: s.cost, abandoned: (s as { abandoned?: boolean }).abandoned, ...(s.route ? { route: s.route } : {}), ...(s.text ? { text: s.text } : {}) }));
  // 역할 판단 기록 (무엇을 왜 안 냈나): 먼저 꺼내기, watch 역할 후보, 1:1·부름 대답
  const mm = getMeeting(m.id)!;
  const brainLog = { planLog: mm.planLog, roleLog: mm.roleLog, soloLog: mm.soloLog, echoLog: mm.echoLog, webLog: mm.webLog, health: mm.health, errors: mm.errors };
  await finish();
  shutdownMeetings();

  const turns = analyze(marks);
  const ms = (n: number) => Math.round(n / 1e5) / 10;
  const loop = { p50: ms(loopDelay.percentile(50)), p99: ms(loopDelay.percentile(99)), max: ms(loopDelay.max) };
  const env = Object.fromEntries(["JITTER", "RT_REPLY_QUIET_MS", "MEETY_EARLY_ACK", "MEETY_EARLY_PRE", "MEETY_DRAFT", "LIVE_PRE_CALL", "LIVE_AGENT", "MEETY_DECIDE"].map((k) => [k, process.env[k] ?? null]));
  const out = { path: PATH, delayMs: DELAY, jitterMs: JITTER_MS, stallEveryS: STALL_EVERY_S, stallMs: STALL_MS, wav: path.basename(WAV), meetingId: m.id, env, costUsd: Number(cost.toFixed(4)), loopDelayMs: loop, partialLog, calls, brainLog, turns, marks };
  const dir = path.join("tests", "realtime", "results");
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:]/g, "").slice(0, 13);
  const file = path.join(dir, `bench-${PATH}-d${DELAY}-${opt("tag", path.basename(WAV, ".wav"))}-${stamp}.json`);
  fs.writeFileSync(file, JSON.stringify(out, null, 1));
  console.log(JSON.stringify({ file, cost: out.costUsd }));
  for (const t of turns) console.log(JSON.stringify({ k: t.kind, A: t.A, B: t.B, C: t.C, D: t.D, E: t.E, text: t.text.slice(0, 20) }));
  // 회의 흐름 (녹음 시각): 받아쓴 말, 미티가 소리로 낸 말, 소리 없이 낸 것
  const a0 = marks.find((x) => x.kind === "audio_start")?.at ?? 0;
  const sec = (x: Mark) => ((x.at - a0) / 1000).toFixed(1).padStart(5);
  for (const x of marks.filter((x) => ["phone_final", "cond_first_sound", "phone_agent", "cond_speak"].includes(x.kind))) {
    const d = x.data as { text?: string; kind?: string; type?: string; actionId?: string; id?: number };
    if (x.kind === "phone_final" && d.text) console.log(`${sec(x)} 사람#${d.id}: ${d.text}`);
    if (x.kind === "cond_speak") console.log(`${sec(x)}   [말 보냄 ${d.kind}] ${(d.text ?? "").slice(0, 80)}`);
    if (x.kind === "cond_first_sound") {
      const sp = marks.find((y) => y.kind === "cond_speak" && (y.data as { actionId?: string }).actionId === d.actionId)?.data as { kind?: string; text?: string } | undefined;
      console.log(`${sec(x)}   [소리 남 ${sp?.kind ?? "?"}] ${(sp?.text ?? "").slice(0, 40)}`);
    }
    if (x.kind === "phone_agent") console.log(`${sec(x)}   [${d.type} ${d.kind ?? ""}] ${(d.text ?? "").slice(0, 80)}`);
  }
  process.exit(0);
}

if (opt("analyze")) {
  const j = JSON.parse(fs.readFileSync(opt("analyze")!, "utf8"));
  console.log(JSON.stringify(analyze(j.marks)));
  process.exit(0);
}

void main().catch((e) => {
  console.error(e);
  process.exit(1);
});
