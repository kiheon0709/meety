// 사건 기록 저장 (터, docs/pipeline/target.md 6절 "저장 자리는 0단계에서 정한다", 10절 S0).
// 스위치 MEETY_TRAIL_STORE=off|on, 기본 끔. MEETY_TRAIL=on일 때만 뭔가 한다 (기록이 없으면 저장할 것도 없다).
// MEETY_EPHEMERAL=1(베타 판 지우기)에서는 켜지지 않는다. 지우기 훑기(retention.ts)가 이 파일을 모르기 때문이다.
//
// 저장 자리: 회의마다 폴더 하나, 범위마다 파일 하나 (JSON 한 줄에 사건 하나).
//   <dir>/<회의>/team.jsonl            범위 team
//   <dir>/<회의>/private-<해시>.jsonl   범위 private:<사용자>. 사용자마다 따로
//   <dir>/<회의>/unscoped.jsonl        범위가 없거나 깨진 것. 어느 읽는 쪽에도 안 준다 (가장 좁게 읽기)
//   dir은 MEETY_TRAIL_DIR, 없으면 data/meeting-logs/trail (git이 안 보는 자리)
// live_events에 넣지 않은 까닭은 tests/live/trail-store-place.test.ts가 세 시험으로 보인다.
//   dir="out"이면 다시 붙는 폰의 backlog(outAfter)로 나가고, seq를 나눠 쓰면 이어받을 때의 순번(maxSeq)과 되살리기 기록이 갈린다.
//
// 지키는 것
// - 두뇌 길은 저장을 기다리지 않는다. trail.ts가 다음 매크로태스크에 묶음을 넘기고(setTrailSink), 여기 sink는
//   줄을 대기열에 넣고 곧바로 돌아온다. 약속을 돌려주지 않는다. 파일 쓰기는 따로 도는 타이머에서 한 번에 하나만 한다.
// - 실패는 세기만 하고 조용하다. 던지지 않고, 거절된 약속을 남기지 않고, 스스로 콘솔에 안 쓴다.
//   부르는 쪽이 log를 주면(작업자) 쓰기 실패를 처음 한 번, 그 뒤로는 logEveryMs에 한 번만 한 줄로 알린다.
//   그 줄에는 센 수와 오류 코드만 적는다. 경로, 회의 id, 사건 글은 적지 않는다.
// - 센 수는 stats()로 읽는다. 작업자는 /metrics의 trailStore 칸으로 꺼낸다 (services/realtime/worker.ts).
// - 내릴 때는 close(ms)로 남은 줄을 마저 쓴다. 저장이 멈춰 있어도 ms가 지나면 기다리지 않고 돌아온다.
// - 크기에 상한이 있다. 회의마다 사건 수와 바이트, 아직 못 쓴 대기열 바이트. 넘친 것은 버리고 갈래별로 센다.
//   저장이 멈추면 대기열이 상한까지 찬 뒤 새 사건을 버린다 (메모리가 끝없이 늘지 않는다).
// - 상한의 몫은 셋이다 (trail.ts의 floorMax, groundMax와 같은 가름). 발언권 문 그림자 사건(kind "floor")과
//   근거 검사 그림자 사건(kind "ground")은 사건 수, 바이트, 대기열 바이트를 저마다 따로 세고, 나머지(판정, 단계 등)는
//   원래 상한(maxEvents, maxBytes, maxPendingBytes)을 저희끼리 쓴다. 그래서 그림자 사건이 아무리 많아도 판정과 단계 줄을 밀어내지 못한다.
//   이미 있던 파일 크기도 줄마다 kind를 보고 몫을 갈라 센다. 그래서 회의 하나의 폴더는 많아야 세 몫의 바이트 합까지 큰다.
//   넘친 수(dropped.events, bytes, pending)는 예전처럼 모든 사건의 합이고, 그 가운데 floor와 ground 몫은 따로 더 센다 (dropped.floor*, ground*).
// - 이 모듈 맨 위에는 바뀌는 값이 없다. 상태는 createTrailStore가 돌려주는 손잡이 안에만 있다.
// - 화면, 폰, 모델, live_events로 가는 길이 없다. 읽기는 readTrail 하나이고 범위로 거른다.
import crypto from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";
import { TRAIL, setTrailSink, unsetTrailSink, type TrailEvent, type TrailScope, type TrailSink } from "./trail";

export const TRAIL_STORE_LIMITS = {
  maxEvents: 20_000, // 회의 하나, 쓰는 손잡이 하나가 쓰는 사건 수 (trail.ts TRAIL.max와 같게)
  maxBytes: 8 << 20, // 회의 하나의 파일 합 (이미 있던 파일 크기도 센다)
  maxPendingBytes: 4 << 20, // 아직 못 쓴 줄의 합. 저장이 멈추면 여기까지만 쌓인다
  // 위 셋은 floor와 ground 말고 나머지 사건의 몫이다. floor와 ground는 아래 몫을 저마다 따로 쓴다
  floorMaxEvents: 20_000, // trail.ts TRAIL.floorMax와 같게
  floorMaxBytes: 8 << 20,
  floorMaxPendingBytes: 4 << 20,
  groundMaxEvents: 20_000, // trail.ts TRAIL.groundMax와 같게
  groundMaxBytes: 8 << 20,
  groundMaxPendingBytes: 4 << 20,
  maxMeetings: 512, // 회의마다 세는 표의 크기 (넘치면 가장 먼저 든 회의를 표에서 뺀다)
  flushMs: 200, // 줄을 모아 쓰는 간격 (services/realtime/store.ts EventWriter와 같게)
  closeMs: 1000, // 내릴 때 남은 줄을 마저 쓰는 데 기다리는 가장 긴 시간 (디스크가 멈춰도 내리기가 이보다 늦어지지 않게)
  logEveryMs: 60_000, // 쓰기 실패 알림 줄의 간격 (처음 실패에 한 줄, 그 뒤로는 이 간격에 한 줄까지)
};
export type TrailStoreLimits = typeof TRAIL_STORE_LIMITS;

// 켤지: MEETY_TRAIL_STORE=on이고, 기록(MEETY_TRAIL)이 실제로 켜져 있고, 베타 판 지우기가 아닐 때만
export function trailStoreWanted(env: Record<string, string | undefined> = process.env): boolean {
  return env.MEETY_TRAIL_STORE === "on" && TRAIL.on && env.MEETY_EPHEMERAL !== "1";
}

export function trailStoreDir(env: Record<string, string | undefined> = process.env): string {
  return env.MEETY_TRAIL_DIR || path.join(process.cwd(), "data", "meeting-logs", "trail");
}

// 파일 이름. 회의 id는 그대로 쓸 수 있으면 그대로, 아니면 해시
const hash = (s: string, n: number) => crypto.createHash("sha256").update(s).digest("hex").slice(0, n);
export function meetingKey(meetingId: string): string {
  return /^[A-Za-z0-9_-]{1,80}$/.test(meetingId) ? meetingId : `h_${hash(meetingId, 24)}`;
}
const PRIVATE = /^private:(.+)$/;
export function scopeFile(scope: unknown): string {
  if (scope === "team") return "team.jsonl";
  const p = typeof scope === "string" ? PRIVATE.exec(scope) : null;
  if (p && p[1].trim()) return `private-${hash(p[1], 16)}.jsonl`;
  return "unscoped.jsonl";
}

// 파일을 다루는 함수 (시험은 멈추는, 던지는, 느린 것을 끼운다)
export interface TrailStoreIo {
  mkdir(p: string, o: { recursive: true; mode?: number }): Promise<unknown>;
  appendFile(p: string, data: string, o: { mode?: number }): Promise<unknown>;
  readdir(p: string): Promise<string[]>;
  stat(p: string): Promise<{ size: number }>;
  readFile(p: string, enc: "utf8"): Promise<string>;
}
const realIo: TrailStoreIo = {
  mkdir: (p, o) => fsp.mkdir(p, o),
  appendFile: (p, d, o) => fsp.appendFile(p, d, o),
  readdir: (p) => fsp.readdir(p),
  stat: (p) => fsp.stat(p),
  readFile: (p, e) => fsp.readFile(p, e),
};

export interface TrailStoreStats {
  accepted: number; // 대기열에 든 사건
  written: number; // 파일에 쓴 사건
  pendingBytes: number; // 아직 못 쓴 바이트
  errors: number; // 파일 오류와 줄 만들기 오류 수
  lost: number; // 쓰다가 실패해 잃은 사건
  // events, bytes, pending은 모든 사건의 합. floor*, ground*는 그 가운데 그 몫이 넘쳐 버린 수 (덧붙인 칸)
  dropped: {
    noMeeting: number;
    events: number;
    bytes: number;
    pending: number;
    stopped: number;
    floorEvents: number;
    floorBytes: number;
    floorPending: number;
    groundEvents: number;
    groundBytes: number;
    groundPending: number;
  };
  meetings: number; // 지금 세는 회의 수
}

export interface TrailStore {
  readonly dir: string;
  readonly writer: string; // 이 손잡이의 id. 줄마다 w로 붙는다 (이어받은 작업자의 seq가 1부터 다시 시작해도 가를 수 있게)
  readonly sink: TrailSink;
  stats(): TrailStoreStats;
  flush(): Promise<void>; // 지금까지 받은 것을 마저 쓴다 (시험과 내릴 때). 저장이 멈춰 있으면 안 끝날 수 있다
  stop(): void; // 더 받지 않는다. startTrailStore로 달았으면 제 sink가 아직 달려 있을 때 뗀다
  // 내릴 때: 남은 줄을 ms(기본 closeMs) 안에 마저 쓰고 멈춘다. 다 썼으면 true, 시간이 지났으면 false. 던지지 않는다
  close(ms?: number): Promise<boolean>;
}

export interface TrailStoreOpts {
  dir: string;
  io?: TrailStoreIo;
  limits?: Partial<TrailStoreLimits>;
  writer?: string;
  log?: (line: string) => void; // 쓰기 실패 알림 한 줄 (없으면 조용하다)
  now?: () => number; // 알림 간격을 재는 시계 (시험이 바꿔 끼운다)
}

// 오류 코드만 꺼낸다 (EACCES, ENOSPC 같은 것). 메시지에는 경로가 들어 있어서 쓰지 않는다
function errCode(e: unknown): string {
  try {
    const c = (e as { code?: unknown } | null)?.code;
    return typeof c === "string" && /^[A-Z][A-Z0-9_]{0,31}$/.test(c) ? c : "unknown";
  } catch {
    return "unknown";
  }
}

// 상한의 몫: floor, ground, 그리고 나머지 (판정, 단계 등)
type Share = "rest" | "floor" | "ground";
const shareOf = (kind: unknown): Share => (kind === "floor" ? "floor" : kind === "ground" ? "ground" : "rest");
interface ShareLimit {
  events: number;
  bytes: number;
  pending: number;
}
const shareLimits = (lim: TrailStoreLimits): Record<Share, ShareLimit> => ({
  rest: { events: lim.maxEvents, bytes: lim.maxBytes, pending: lim.maxPendingBytes },
  floor: { events: lim.floorMaxEvents, bytes: lim.floorMaxBytes, pending: lim.floorMaxPendingBytes },
  ground: { events: lim.groundMaxEvents, bytes: lim.groundMaxBytes, pending: lim.groundMaxPendingBytes },
});
const SHARES: readonly Share[] = Object.freeze(["rest", "floor", "ground"] as const);
const zeroShares = (): Record<Share, number> => ({ rest: 0, floor: 0, ground: 0 });

// 이미 있던 파일의 줄을 몫마다 바이트로 센다. 줄의 맨 위 kind 칸은 body보다 앞에 있고(trail.ts가 그 차례로 만든다),
// 그 앞의 칸은 모두 글이나 수라 따옴표가 이스케이프된다. 그래서 줄에서 처음 나오는 "kind":"가 맨 위 칸이다. 못 찾으면 나머지 몫
const KIND_KEY = '"kind":"';
function bytesByShare(text: string, into: Record<Share, number>) {
  let at = 0;
  while (at < text.length) {
    const nl = text.indexOf("\n", at);
    const end = nl < 0 ? text.length : nl + 1;
    const k = text.indexOf(KIND_KEY, at);
    const v = k >= 0 && k < end ? k + KIND_KEY.length : -1;
    const share: Share = v < 0 ? "rest" : text.startsWith('floor"', v) ? "floor" : text.startsWith('ground"', v) ? "ground" : "rest";
    into[share] += Buffer.byteLength(text.slice(at, end));
    at = end;
  }
}

interface Group {
  meeting: string; // 폴더 이름
  lines: string[];
  shares: Share[]; // 줄마다의 몫 (lines와 같은 차례)
  bytes: number;
  bytesBy: Record<Share, number>; // bytes를 몫마다
}
interface MeetingCount {
  events: Record<Share, number>;
  bytes: Record<Share, number>;
  seeded: boolean;
}

export function createTrailStore(o: TrailStoreOpts): TrailStore {
  const io = o.io ?? realIo;
  const lim: TrailStoreLimits = { ...TRAIL_STORE_LIMITS, ...o.limits };
  const writer = o.writer ?? crypto.randomBytes(4).toString("hex");
  const dir = o.dir;
  const shareLim = shareLimits(lim);
  const st = {
    accepted: 0,
    written: 0,
    pendingBytes: 0,
    errors: 0,
    lost: 0,
    dropped: { noMeeting: 0, events: 0, bytes: 0, pending: 0, stopped: 0, floorEvents: 0, floorBytes: 0, floorPending: 0, groundEvents: 0, groundBytes: 0, groundPending: 0 },
  };
  // 아직 못 쓴 바이트를 몫마다 (합은 st.pendingBytes)
  const pendingBy = zeroShares();
  // 몫마다 넘친 수를 센다. 합(events, bytes, pending)에도 같이 센다
  const drop = (what: "events" | "bytes" | "pending", share: Share) => {
    st.dropped[what]++;
    if (share === "floor") st.dropped[what === "events" ? "floorEvents" : what === "bytes" ? "floorBytes" : "floorPending"]++;
    else if (share === "ground") st.dropped[what === "events" ? "groundEvents" : what === "bytes" ? "groundBytes" : "groundPending"]++;
  };
  const counts = new Map<string, MeetingCount>();
  const made = new Set<string>();
  let queue = new Map<string, Group>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> | undefined;
  let stopped = false;
  const now = o.now ?? Date.now;
  let loggedAt: number | undefined;

  // 쓰기 실패 알림: 처음 한 번, 그 뒤로는 logEveryMs에 한 번만. 센 수(이번 실패까지)와 오류 코드만 적는다
  const failed = (e: unknown) => {
    if (!o.log) return;
    try {
      const t = now();
      if (loggedAt !== undefined && t - loggedAt < lim.logEveryMs) return;
      loggedAt = t;
      o.log(`[trail-store] 기록 쓰기 실패 errors=${st.errors} lost=${st.lost} code=${errCode(e)}`);
    } catch {
      /* 알림이 던져도 저장 길로 안 간다 */
    }
  };

  const countOf = (meeting: string): MeetingCount => {
    let c = counts.get(meeting);
    if (!c) {
      if (counts.size >= lim.maxMeetings) {
        const first = counts.keys().next().value;
        if (first !== undefined) counts.delete(first);
      }
      c = { events: zeroShares(), bytes: zeroShares(), seeded: false };
      counts.set(meeting, c);
    }
    return c;
  };

  // 이미 있던 파일 크기를 몫마다 (이어받은 작업자나 다시 켠 프로세스가 상한을 처음부터 세지 않게)
  const existingBytes = async (meetingDir: string): Promise<Record<Share, number>> => {
    const n = zeroShares();
    try {
      for (const f of await io.readdir(meetingDir)) bytesByShare(await io.readFile(path.join(meetingDir, f), "utf8"), n);
      return n;
    } catch {
      return zeroShares(); // 폴더가 아직 없음
    }
  };

  const writeGroup = async (file: string, g: Group) => {
    const meetingDir = path.join(dir, g.meeting);
    const c = countOf(g.meeting);
    if (!c.seeded) {
      c.seeded = true;
      const had = await existingBytes(meetingDir);
      for (const k of SHARES) c.bytes[k] += had[k];
    }
    const keep: string[] = [];
    const keepEvents = zeroShares();
    const keepBytes = zeroShares();
    g.lines.forEach((line, i) => {
      const share = g.shares[i] ?? "rest";
      const cap = shareLim[share];
      const b = Buffer.byteLength(line);
      if (c.events[share] >= cap.events) drop("events", share);
      else if (c.bytes[share] + b > cap.bytes) drop("bytes", share);
      else {
        keep.push(line);
        keepEvents[share]++;
        keepBytes[share] += b;
        c.events[share]++;
        c.bytes[share] += b;
      }
    });
    if (!keep.length) return;
    try {
      if (!made.has(meetingDir)) {
        await io.mkdir(meetingDir, { recursive: true, mode: 0o700 });
        if (made.size >= lim.maxMeetings * 4) made.clear();
        made.add(meetingDir);
      }
      await io.appendFile(file, keep.join(""), { mode: 0o600 });
      st.written += keep.length;
    } catch (e) {
      st.errors++;
      st.lost += keep.length;
      // 못 쓴 줄은 회의 상한에서 몫마다 되돌린다 (잠깐의 실패가 상한을 갉아먹어 뒤의 줄까지 버리지 않게)
      for (const k of SHARES) {
        c.events[k] -= keepEvents[k];
        c.bytes[k] -= keepBytes[k];
      }
      failed(e);
    }
  };

  // 한 번에 하나만 돈다. 절대 거절되지 않는다
  const drain = async () => {
    const q = queue;
    queue = new Map();
    for (const [file, g] of q) {
      try {
        await writeGroup(file, g);
      } catch (e) {
        st.errors++;
        st.lost += g.lines.length;
        failed(e);
      } finally {
        st.pendingBytes -= g.bytes;
        for (const k of SHARES) pendingBy[k] -= g.bytesBy[k];
      }
    }
  };
  const kick = () => {
    timer = undefined;
    if (running || !queue.size) return;
    const r = drain().then(
      () => undefined,
      () => void st.errors++,
    );
    running = r;
    void r.then(() => {
      if (running === r) running = undefined;
      schedule();
    });
  };
  const schedule = () => {
    if (timer || running || !queue.size || stopped) return;
    timer = setTimeout(kick, lim.flushMs);
    (timer as { unref?: () => void }).unref?.();
  };

  // trail.ts가 다음 매크로태스크에 부른다. 줄을 대기열에 넣고 바로 돌아온다 (약속을 돌려주지 않는다)
  const sink: TrailSink = (batch) => {
    try {
      if (stopped) {
        st.dropped.stopped += batch.length;
        return undefined;
      }
      for (const ev of batch) {
        const id = ev?.meetingId;
        if (typeof id !== "string" || !id) {
          st.dropped.noMeeting++;
          continue;
        }
        let line: string;
        try {
          line = `${JSON.stringify({ w: writer, ...ev })}\n`;
        } catch {
          st.errors++;
          continue;
        }
        const bytes = Buffer.byteLength(line);
        const share = shareOf(ev.kind);
        if (pendingBy[share] + bytes > shareLim[share].pending) {
          drop("pending", share);
          continue;
        }
        const meeting = meetingKey(id);
        const file = path.join(dir, meeting, scopeFile(ev.scope));
        let g = queue.get(file);
        if (!g) {
          g = { meeting, lines: [], shares: [], bytes: 0, bytesBy: zeroShares() };
          queue.set(file, g);
        }
        g.lines.push(line);
        g.shares.push(share);
        g.bytes += bytes;
        g.bytesBy[share] += bytes;
        st.pendingBytes += bytes;
        pendingBy[share] += bytes;
        st.accepted++;
      }
      schedule();
    } catch {
      st.errors++;
    }
    return undefined;
  };

  const flush = async () => {
    for (;;) {
      if (timer) {
        clearTimeout(timer);
        kick();
      }
      if (running) await running;
      else if (queue.size) kick();
      else return;
    }
  };
  const stop = () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    timer = undefined;
  };
  // 남은 줄을 ms 안에 마저 쓰고 멈춘다. 저장이 멈춰 있으면 ms 뒤에 그냥 돌아온다 (멈춘 쓰기는 버려 둔다)
  const close = async (ms: number = lim.closeMs): Promise<boolean> => {
    let t: ReturnType<typeof setTimeout> | undefined;
    let done = false;
    try {
      done = await Promise.race([
        flush().then(
          () => true,
          () => false,
        ),
        new Promise<boolean>((r) => {
          t = setTimeout(() => r(false), ms);
        }),
      ]);
    } catch {
      done = false;
    } finally {
      if (t) clearTimeout(t);
      stop();
    }
    if (!done && o.log) {
      try {
        o.log(`[trail-store] 내릴 때 마저 쓰기를 ${ms}ms 안에 못 끝냄 pendingBytes=${st.pendingBytes} errors=${st.errors} lost=${st.lost}`);
      } catch {
        /* 알림이 던져도 내리기를 막지 않는다 */
      }
    }
    return done;
  };

  return {
    dir,
    writer,
    sink,
    stats: () => ({ ...st, dropped: { ...st.dropped }, meetings: counts.size }),
    flush,
    stop,
    close,
  };
}

// 서버가 부른다. 스위치가 꺼져 있으면 아무것도 안 만들고 undefined
// sink는 프로세스에 하나다. 이 손잡이를 멈추거나 닫으면 지금 달린 sink가 제 것일 때만 뗀다
// (나중에 다른 손잡이가 sink를 달았으면 그대로 둔다. 한 프로세스에 작업자를 둘 띄우는 시험에서 생긴다)
export function startTrailStore(env: Record<string, string | undefined> = process.env, o: Partial<TrailStoreOpts> = {}): TrailStore | undefined {
  if (!trailStoreWanted(env)) return undefined;
  const s = createTrailStore({ dir: trailStoreDir(env), ...o });
  setTrailSink(s.sink);
  const stop = s.stop;
  const close = s.close;
  return {
    ...s,
    stop: () => {
      stop();
      unsetTrailSink(s.sink);
    },
    // trail.ts는 사건을 다음 매크로태스크에 묶어 넘긴다. 그 마지막 묶음을 받은 뒤 마저 쓰고, 제 sink를 뗀다
    close: async (ms?: number) => {
      try {
        await new Promise<void>((r) => setTimeout(r, 0));
        return await close(ms);
      } catch {
        return false;
      } finally {
        unsetTrailSink(s.sink);
      }
    },
  };
}

// ── 읽기 (나중의 재생과 채점) ─────────────────────────────────────
// 읽는 쪽의 범위가 team이면 team 파일만, private:<사용자>면 그 사람 파일만. 그 밖의 범위는 아무것도 안 준다.
// 파일 안에서도 범위가 읽는 쪽과 같은 줄만 남긴다 (사설이 team 읽기로 새지 않게 두 번 거른다)
export type StoredTrailEvent = TrailEvent & { readonly w: string };
export async function readTrail(dir: string, meetingId: string, reader: TrailScope | string, io: TrailStoreIo = realIo): Promise<StoredTrailEvent[]> {
  const file = reader === "team" || (typeof reader === "string" && PRIVATE.test(reader) && scopeFile(reader) !== "unscoped.jsonl") ? scopeFile(reader) : null;
  if (!file) return [];
  let text: string;
  try {
    text = await io.readFile(path.join(dir, meetingKey(meetingId), file), "utf8");
  } catch {
    return [];
  }
  const out: StoredTrailEvent[] = [];
  for (const line of text.split("\n")) {
    if (!line) continue;
    try {
      const e = JSON.parse(line) as StoredTrailEvent;
      if (e && e.scope === reader && e.meetingId === meetingId) out.push(e);
    } catch {
      /* 깨진 줄 (쓰다 멈춘 끝줄 등)은 건너뛴다 */
    }
  }
  return out;
}
