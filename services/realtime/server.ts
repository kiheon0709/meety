// 실시간 작업자: 폰 WebSocket(/rt)을 받아 회의 세션에 붙인다. 회의 하나는 이 작업자 하나가 맡는다.
import crypto from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocketServer, type WebSocket as WsSocket, type RawData } from "ws";
import type { BrainPort } from "../../src/components/live/client";
import { parsePhoneMsg, type ServerMsg } from "./protocol";
import { RtSession, type Phone, type SessionOpts } from "./session";
import { HopWindow, MeetingHops, type HopSummary } from "./hops";
import { EventWriter, MemoryStore, type RtStore } from "./store";
import { signResume, TicketBook, verifyResume, type Ticket } from "./ticket";

export interface RtServerOpts {
  port?: number;
  busy?: () => number; // 회의 말고도 끝나기를 기다릴 일 (Discord 요약 올리기 등). /health meetings에 더한다 (npm run beta:auto가 이게 0일 때만 다시 켠다)
  host?: string;
  ticketSecret: string;
  voiceUrl: string;
  voiceToken?: string;
  brain: (t: Ticket) => BrainPort; // 입장권으로 두뇌 포트를 만든다 (HTTP 판 또는 같은 프로세스 판)
  authorize?: (t: Ticket) => boolean; // 입장권의 회의 열쇠(k)를 작업자가 볼 때 (같은 프로세스 두뇌). 없으면 두뇌가 본다
  allowedOrigins?: string[]; // 비우면 Origin을 안 본다 (입장권이 진짜 열쇠)
  session?: Partial<SessionOpts>; // 시험용 (조용함 기다림 줄이기 등)
  helloMs?: number; // 붙은 뒤 hello를 기다리는 시간 (기본 5초)
  maxBuffered?: number; // 폰으로 못 내보내고 쌓인 바이트가 이보다 많으면 소리 조각을 버린다 (기본 2MB)
  internal?: (req: http.IncomingMessage, res: http.ServerResponse) => boolean | Promise<boolean>; // 내부 HTTP (회의 시작 등). 처리했으면 true
  store?: RtStore; // 이벤트 기록, 주인 임대 (없으면 이 작업자 메모리)
  workerId?: string; // rt_workers.id (없으면 새로)
  publicUrl?: string; // rt_workers.url (폰이 붙는 주소)
  leaseMs?: number; // 회의 주인 임대 길이 (기본 15초). 작업자가 죽으면 이만큼 뒤 다른 작업자가 이어받는다
  renewMs?: number; // 임대 갱신과 심장박동 간격 (기본 5초)
  // 이어받기 (설계 4-4)
  //   snapshot: 이 작업자가 맡은 회의의 오래 남는 상태 (두뇌 durableState + 시작 설정). snapshotMs마다, 내릴 때 한 번 더 저장
  //   beforeOpen: 입장권/resume을 받은 뒤, 열쇠를 보기 전에. 이 작업자에 없는 회의면 저장소에서 되살린다
  snapshot?: (meetingId: string) => unknown | null;
  snapshotMs?: number;
  beforeOpen?: (t: Ticket) => Promise<void>;
  // 회의 세션을 처음 열 때 그 팀 목소리 지문 (Postgres voice_prints). 없으면 지문 없이
  speakersFor?: (t: Ticket) => Promise<Record<string, { model: string; embedding: number[] }> | undefined>;
  // 입장권에 팀이 없을 때 회의의 팀 (지문을 넘긴 연결에 팀을 붙여, 지문 지우기 /internal/forget이 그 팀 연결만 찾게)
  teamOf?: (t: Ticket) => string | undefined;
  voiceFor?: (t: Ticket) => Promise<string | undefined>; // 팀이 고른 미티 목소리 (없으면 음성 서버 기본)
  // 세션을 닫을 때 (회의 끝, 비어서 닫힘, 내리기). 사용량 기록용: 이 작업자가 넘긴 소리 길이, 회의가 끝났는지
  onMeetingClosed?: (m: { meetingId: string; teamId?: string; sttSeconds: number; ended: boolean; hops: HopSummary; sttDown: number; sttLimit: number }) => void;
  // 동시 회의 한도 (모든 작업자 합, Soniox 동시 연결 한도보다 조금 낮게). 새 입장권만 막고 다시 붙기와 이어받기는 막지 않는다
  maxMeetings?: number;
  trace?: (kind: string, data?: unknown) => void;
  // /metrics에 덧붙일 칸 (사건 기록 저장의 센 수 등). 수만 담는다. 없으면 /metrics는 그대로다
  metrics?: () => Record<string, unknown>;
}

export interface RtServer {
  url: string; // ws://host:port/rt
  port: number;
  workerId: string;
  sessions: Map<string, RtSession>;
  close(): Promise<void>; // 내리기: 폰에 move를 보내고 임대를 놓는다
  crash(): Promise<void>; // 시험: 죽은 것처럼 (임대도 기록도 그대로 두고 연결만 끊음)
}

export async function startRtServer(o: RtServerOpts): Promise<RtServer> {
  const tickets = new TicketBook(o.ticketSecret);
  const store = o.store ?? new MemoryStore();
  const workerId = o.workerId ?? `rt-${crypto.randomBytes(6).toString("hex")}`;
  const leaseMs = o.leaseMs ?? 15_000;
  const sessions = new Map<string, RtSession>();
  const writers = new Map<string, EventWriter>();
  const opening = new Map<string, Promise<RtSession | "busy" | "full">>();
  const trace = o.trace;
  let draining = false;
  let dead = false;
  const started = Date.now();
  const hopsAll = new HopWindow(15 * 60_000); // /metrics: 최근 15분
  const counters = { sttDown: 0, sttLimit: 0, full: 0 };
  const FULL_MSG = "지금 사람이 많아요. 잠시 뒤에 다시 시작해 주세요";

  const server = http.createServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ ok: true, worker: workerId, meetings: sessions.size + (o.busy?.() ?? 0), draining }));
    }
    // 운영 지표 (내부망에서만 열 것: 앞단에서 /rt 말고는 막는다). 홉은 최근 15분 ms
    if (req.method === "GET" && req.url === "/metrics") {
      const mem = process.memoryUsage();
      const active = o.maxMeetings ? await store.activeMeetings().catch(() => null) : null;
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(
        JSON.stringify({
          worker: workerId,
          meetings: sessions.size,
          phones: [...sessions.values()].reduce((a, s) => a + s.phoneCount(), 0),
          draining,
          uptimeS: Math.round((Date.now() - started) / 1000),
          rssMb: Math.round(mem.rss / 1048576),
          heapMb: Math.round(mem.heapUsed / 1048576),
          hops: hopsAll.summary(),
          stt: { down: counters.sttDown, limit: counters.sttLimit },
          capacity: o.maxMeetings ? { active, max: o.maxMeetings, refused: counters.full } : null,
          ...(o.metrics ? extraMetrics(o.metrics) : {}),
        }),
      );
    }
    if (o.internal && (await o.internal(req, res))) return;
    res.writeHead(404).end();
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1 << 20 });
  server.on("upgrade", (req, sock, head) => {
    const path = (req.url ?? "").split("?")[0];
    const origin = req.headers.origin;
    if (path !== "/rt" || (o.allowedOrigins?.length && origin && !o.allowedOrigins.includes(origin))) {
      sock.write("HTTP/1.1 403 Forbidden\r\n\r\n");
      return sock.destroy();
    }
    wss.handleUpgrade(req, sock, head, (ws) => onPhone(ws));
  });

  // 회의 세션 열기: 이 작업자에 있으면 그것, 없으면 주인 임대를 잡고 새로 (저장된 마지막 순번 다음부터)
  // lastSeq: 다시 붙는 폰이 받은 마지막 순번. 죽은 작업자가 저장소에 못 쓴 순번까지 폰은 받았을 수 있어, 그보다 뒤부터 센다
  function session(t: Ticket, lastSeq = 0): Promise<RtSession | "busy" | "ended" | "full"> {
    const have = sessions.get(t.m);
    // 끝난 회의(닫히기 전 몇 초)에 새 입장권으로 붙으면 거절한다. 다시 붙기(resume)는 늦게 오는 체크리스트를 받게 둔다
    if (have && !have.closed && have.ended && t.kind !== "resume") return Promise.resolve("ended");
    if (have && !have.closed) return Promise.resolve(have);
    const p0 = opening.get(t.m);
    if (p0) return p0;
    const p = (async (): Promise<RtSession | "busy" | "full"> => {
      if (draining) return "busy";
      // 새 입장권은 회의 수 한도 안에서만. 다시 붙기(resume)는 이미 센 회의라 막지 않는다 (작업자가 죽어 임대가 풀린 회의 이어받기 포함)
      const got = o.maxMeetings && t.kind !== "resume" ? await store.admit(t.m, workerId, leaseMs, o.maxMeetings) : await store.acquire(t.m, workerId, leaseMs, { teamId: t.t, title: t.title, participants: t.p });
      if (got === "full") {
        counters.full++;
        return "full";
      }
      if (!got) return "busy";
      // 폰이 이미 받은 순번을 다시 쓰면 폰이 "다시 받은 것"으로 버린다 (11/10 Docker 작업자 둘에서 찾음)
      const seq0 = Math.max(await store.maxSeq(t.m), lastSeq);
      const begin = seq0 > 0 ? await store.firstOf(t.m, "cmd:begin").catch(() => null) : null;
      // 마지막 말 번호와 음성 시계: 최근 기록의 음성 이벤트에서
      let voiceAt: { id: number; t: number } | undefined;
      if (seq0 > 0)
        for (const e of await store.eventsAfter(t.m, Math.max(0, seq0 - 500)).catch(() => [])) {
          const a = e.body as { src?: string; ev?: { id?: number; after_id?: number; t?: number; t1?: number } };
          if (e.dir !== "out" || a?.src !== "voice" || !a.ev) continue;
          voiceAt = { id: Math.max(voiceAt?.id ?? 0, a.ev.id ?? 0, a.ev.after_id ?? 0), t: Math.max(voiceAt?.t ?? 0, a.ev.t ?? 0, a.ev.t1 ?? 0) };
        }
      const speakers = await o.speakersFor?.(t).catch((e) => (trace?.("speakers_error", String(e)), undefined));
      const voice = await o.voiceFor?.(t).catch(() => undefined);
      const w = new EventWriter(store, t.m);
      writers.set(t.m, w);
      const hops = new MeetingHops(hopsAll, counters);
      const s: RtSession = new RtSession({
        meetingId: t.m,
        brain: o.brain(t),
        voiceUrl: o.voiceUrl,
        voiceToken: o.voiceToken,
        participants: t.p,
        trace: (k, d) => (hops.observe(k, d), trace?.(k, d)),
        initialSeq: seq0,
        begun: begin ? { save: !!(begin.body as { save?: boolean }).save } : undefined,
        voiceAt,
        speakers,
        team: speakers ? (t.t ?? o.teamOf?.(t)) : undefined,
        voice,
        record: (e) => w.push(e),
        ...o.session,
        onClose: () => {
          if (sessions.get(t.m) === s) sessions.delete(t.m);
          writers.delete(t.m);
          if (dead) return;
          try {
            o.onMeetingClosed?.({ meetingId: t.m, teamId: t.t, sttSeconds: s.pcmBytes / 32000, ended: s.ended, hops: hops.hops.summary(), sttDown: hops.sttDown, sttLimit: hops.sttLimit });
          } catch (e) {
            trace?.("closed_hook_error", String(e));
          }
          // 회의 소리 요약 한 줄 (베타에서 끊김·끼어듦을 서버에서 보려고, 11/14). 받아쓴 글은 안 남긴다
          const tts = hops.hops.summary().tts;
          console.log(`[rt] 회의 소리 ${JSON.stringify({ meetingId: t.m, ...hops.sound, ttsP50: tts?.p50 ?? null, ttsMax: tts?.max ?? null })}`);
          const st = { meetingId: t.m, workerId, teamId: t.t ?? o.teamOf?.(t), hops: hops.hops.summary(), sttSeconds: Math.round(s.pcmBytes / 3200) / 10, sttDown: hops.sttDown, sttLimit: hops.sttLimit, ended: s.ended };
          void w.flush().then(() => store.release(t.m, workerId)).catch(() => {});
          void store.saveMeetingStats(st).catch((e) => trace?.("store_error", String(e)));
        },
      });
      sessions.set(t.m, s);
      trace?.("session_open", { meeting: t.m, worker: workerId, seq0 });
      return s;
    })().finally(() => opening.delete(t.m));
    opening.set(t.m, p);
    return p;
  }

  function onPhone(ws: WsSocket) {
    const maxBuf = o.maxBuffered ?? 2 << 20;
    let phone: Phone | null = null;
    let sess: RtSession | null = null;
    let greeted = false;
    const send = (m: ServerMsg) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(m));
    const refuse = (code: "ticket" | "resume" | "busy" | "full", message: string) => {
      send({ type: "error", code, message });
      ws.close(code === "busy" ? 4009 : code === "full" ? 4029 : 4003, code);
    };
    const hello = setTimeout(() => !phone && ws.close(4001, "hello 없음"), o.helloMs ?? 5000);
    ws.on("message", async (data: RawData, isBinary: boolean) => {
      const buf = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer);
      if (isBinary) {
        if (phone && sess) sess.pcm(phone, new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
        return;
      }
      const m = parsePhoneMsg(buf.toString("utf8"));
      if (!m) return send({ type: "error", code: "bad", message: "모르는 메시지예요" });
      if (m.type !== "hello") {
        if (phone && sess) sess.text(phone, m);
        return;
      }
      if (greeted) return;
      greeted = true;
      clearTimeout(hello);
      // 처음: 입장권(한 번만). 다시 붙기: 서명된 resume (어느 작업자든 받는다, 역할은 처음 입장권 것 그대로)
      let t = m.resume ? verifyResume(m.resume, o.ticketSecret) : tickets.verify(m.ticket);
      // 입장권 한 번만: 이 작업자 메모리(TicketBook)에 더해 저장소에서 (작업자 여럿이면 다른 작업자에 같은 입장권을 못 쓰게)
      if (t && !m.resume && !(await store.useTicket(t.n, t.m, t.exp).catch(() => false))) t = null;
      if (t && o.beforeOpen) await o.beforeOpen(t).catch((e) => trace?.("before_open_error", String(e)));
      if (!t || (o.authorize && !o.authorize(t))) return m.resume ? refuse("resume", "회의를 찾지 못했어요. 다시 들어와 주세요") : refuse("ticket", "입장권이 맞지 않거나 지났어요");
      const s = await session(t, m.resume ? (m.lastSeq ?? 0) : 0).catch((e) => (trace?.("session_error", String(e)), "busy" as const));
      if (s === "busy") return refuse("busy", "회의를 옮기는 중이에요. 잠깐 뒤 다시 붙어요");
      if (s === "full") return refuse("full", FULL_MSG);
      if (s === "ended") return refuse("ticket", "이 회의는 이미 끝났어요");
      if (ws.readyState !== ws.OPEN) return;
      sess = s;
      const resume = m.resume ?? signResume(t, o.ticketSecret);
      // 이 작업자 메모리보다 앞에서 놓친 것은 저장소에서
      const backlog = m.lastSeq !== undefined && m.lastSeq + 1 < s.oldestSeq() ? await store.outAfter(t.m, m.lastSeq).catch(() => []) : [];
      phone = {
        role: t.r,
        me: t.me,
        audio: t.r === "host" ? (m.audio ?? true) : false, // 마이크와 미티 소리는 호스트 폰만 (멤버 폰이 audio: true를 보내도)
        send,
        sendBin: (b) => {
          if (ws.readyState !== ws.OPEN) return;
          if (ws.bufferedAmount > maxBuf) return trace?.("audio_dropped", { bytes: b.length });
          ws.send(b);
        },
        close: (code, why) => ws.close(code, why),
      };
      s.attach(phone, resume, m.lastSeq, backlog);
      s.start().catch((e) => trace?.("start_error", String(e)));
    });
    ws.on("close", () => {
      clearTimeout(hello);
      if (phone && sess) sess.detach(phone);
    });
    ws.on("error", () => {});
  }

  // 임대 갱신과 심장박동
  await new Promise<void>((r) => server.listen(o.port ?? 0, o.host ?? "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  const url = `ws://${o.host ?? "127.0.0.1"}:${port}/rt`;
  // 스냅샷: 상태와 그때 순번을 같이 잡고, 그 순번까지 기록을 마저 쓴 뒤 저장한다
  const snapshotAll = async () => {
    if (!o.snapshot) return;
    for (const [m, s] of [...sessions]) {
      const snap = o.snapshot(m);
      if (!snap) continue;
      const seq = s.currentSeq();
      await writers.get(m)?.flush();
      await store.saveSnapshot(m, snap, seq);
      trace?.("snapshot", { meeting: m, seq });
    }
  };
  let lastSnap = Date.now();
  const beat = async () => {
    try {
      if (Date.now() - lastSnap >= (o.snapshotMs ?? 30_000)) {
        lastSnap = Date.now();
        await snapshotAll();
      }
      await store.renew([...sessions.keys()], workerId, leaseMs);
      await store.heartbeat({ id: workerId, url: o.publicUrl ?? url, meetings: sessions.size, draining });
    } catch (e) {
      trace?.("store_error", String(e));
    }
  };
  await beat();
  // 임대보다 자주 갱신해야 살아 있는 동안 임대가 풀리지 않는다 (RT_LEASE_MS=3000에 5초 갱신이면 틈이 생겼다)
  const timer = setInterval(() => void beat(), o.renewMs ?? Math.min(5000, Math.floor(leaseMs / 3)));

  const stop = () =>
    new Promise<void>((r) => {
      clearInterval(timer);
      for (const c of wss.clients) c.terminate();
      wss.close();
      server.close(() => r());
    });
  return {
    url,
    port,
    workerId,
    sessions,
    close: async () => {
      draining = true;
      await snapshotAll().catch((e) => trace?.("store_error", String(e))); // 다음 작업자가 이어받게
      for (const s of [...sessions.values()]) s.drain();
      await Promise.all([...writers.values()].map((w) => w.flush()));
      await beat();
      await stop();
    },
    crash: async () => {
      dead = true;
      clearInterval(timer);
      for (const w of writers.values()) w.drop(); // 죽은 프로세스는 못 쓴 기록을 잃는다
      const all = [...sessions.values()];
      await stop(); // 연결부터 끊는다 (폰은 닫는 인사 없이 끊김을 본다)
      for (const s of all) s.close(1012);
    },
  };
}

// /metrics에 덧붙일 칸. 던져도 /metrics는 원래 칸만으로 답한다
// 덧붙인 칸은 원래 칸 뒤에 펼치므로, 원래 칸과 이름이 같은 것은 버린다 (원래 칸이 이긴다). 객체가 아니면 아무것도 안 붙인다.
// 원래 칸 이름은 위 /metrics 답의 칸과 같아야 한다 (tests/realtime/rt-metrics.test.ts가 견준다)
const BUILTIN_METRICS = new Set(["worker", "meetings", "phones", "draining", "uptimeS", "rssMb", "heapMb", "hops", "stt", "capacity"]);
function extraMetrics(f: () => Record<string, unknown>): Record<string, unknown> {
  try {
    const r: unknown = f();
    if (!r || typeof r !== "object" || Array.isArray(r)) return {};
    return Object.fromEntries(Object.entries(r).filter(([k]) => !BUILTIN_METRICS.has(k)));
  } catch {
    return {};
  }
}
