// 작업자 저장 (설계 4장): 이벤트 기록, 회의 주인 임대, 작업자 심장박동.
// 살아 있는 회의 상태는 주인 작업자 메모리에 있고, 여기는 다시 붙기와 이어받기, 회의 뒤 보기를 위한 오래 남는 기록이다.
//   RT_STORE=memory (기본, 시험, 한 대) | postgres (5번 표: meetings 주인 칸, live_events, rt_workers)
import type { LiveAction } from "../../src/components/live/state";

export interface StoredEvent {
  seq: number;
  dir: "in" | "out";
  type: string;
  body: unknown;
}

export interface MeetingInfo {
  teamId?: string; // 없으면 회의 행을 새로 만들 수 없다 (이미 있으면 괜찮다)
  title?: string;
  participants?: string[];
}

export interface MeetingStats {
  meetingId: string;
  workerId: string;
  teamId?: string;
  hops: Record<string, { n: number; p50: number; p90: number; max: number }>;
  sttSeconds: number;
  sttDown: number;
  sttLimit: number;
  ended: boolean;
}

export interface RtStore {
  readonly kind: "memory" | "postgres";
  // 회의 행이 없으면 만들고, 비었거나 내 것이거나 임대가 지난 것이면 내 것으로. 남이 쥐고 있으면 false
  acquire(meetingId: string, workerId: string, ttlMs: number, info?: MeetingInfo): Promise<boolean>;
  // 회의 수 한도 (Soniox 동시 연결): 지금 임대가 살아 있는 회의가 max보다 적을 때만 잡는다. 이미 내 것이면 그냥 갱신.
  // "full"이면 한도, false면 남이 쥐고 있음. Postgres는 작업자 여럿이 같이 세도록 잠금 안에서 센다
  admit(meetingId: string, workerId: string, ttlMs: number, max: number): Promise<boolean | "full">;
  // 지금 임대가 살아 있는 회의 수 (모든 작업자)
  activeMeetings(): Promise<number>;
  // 입장권 한 번만 쓰기 (작업자 여럿이 같이). 처음 쓰면 true
  useTicket(nonce: string, meetingId: string, exp: number): Promise<boolean>;
  // 회의를 닫을 때 홉 지연과 받아쓰기 멎음 (realtime_meeting_stats, 작업자마다 한 줄)
  saveMeetingStats(s: MeetingStats): Promise<void>;
  renew(meetingIds: string[], workerId: string, ttlMs: number): Promise<void>;
  release(meetingId: string, workerId: string): Promise<void>;
  owner(meetingId: string): Promise<{ workerId: string | null; leaseUntil: Date | null } | null>;
  append(meetingId: string, rows: StoredEvent[]): Promise<void>;
  maxSeq(meetingId: string): Promise<number>;
  // 폰에 다시 보낼 것: 나간 이벤트 중 seq 뒤 (순서대로)
  outAfter(meetingId: string, seq: number): Promise<{ seq: number; a: LiveAction }[]>;
  heartbeat(w: { id: string; url: string; meetings: number; draining: boolean }): Promise<void>;
  // 이어받기 (설계 4-4): 회의 두뇌의 오래 남는 상태와 그때 순번. 그 뒤 이벤트는 eventsAfter로
  saveSnapshot(meetingId: string, snapshot: unknown, seq: number): Promise<void>;
  loadSnapshot(meetingId: string): Promise<{ snapshot: unknown; seq: number } | null>;
  eventsAfter(meetingId: string, seq: number): Promise<StoredEvent[]>;
  // 그 종류의 첫 기록 (이어받을 때 회의를 이미 시작했는지: cmd:begin)
  firstOf(meetingId: string, type: string): Promise<StoredEvent | null>;
  close(): Promise<void>;
}

// 한 프로세스 안 (작업자 여러 개를 한 프로세스에 띄우는 시험도 이것 하나를 나눠 쓴다)
export class MemoryStore implements RtStore {
  readonly kind = "memory" as const;
  private leases = new Map<string, { workerId: string | null; until: number }>();
  private events = new Map<string, StoredEvent[]>();
  workers = new Map<string, { url: string; meetings: number; draining: boolean; at: number }>();

  async acquire(m: string, w: string, ttlMs: number) {
    const l = this.leases.get(m);
    if (l && l.workerId && l.workerId !== w && l.until > Date.now()) return false;
    this.leases.set(m, { workerId: w, until: Date.now() + ttlMs });
    return true;
  }
  private tickets = new Map<string, number>();
  stats = new Map<string, MeetingStats>();
  async useTicket(nonce: string, _m: string, exp: number) {
    const now = Date.now();
    for (const [n, e] of this.tickets) if (e < now) this.tickets.delete(n);
    if (this.tickets.has(nonce)) return false;
    this.tickets.set(nonce, exp);
    return true;
  }
  async saveMeetingStats(s: MeetingStats) {
    this.stats.set(`${s.meetingId}/${s.workerId}`, JSON.parse(JSON.stringify(s)));
  }
  async activeMeetings() {
    const now = Date.now();
    return [...this.leases.values()].filter((l) => l.workerId && l.until > now).length;
  }
  async admit(m: string, w: string, ttlMs: number, max: number) {
    const l = this.leases.get(m);
    const mine = l?.workerId === w && l.until > Date.now();
    if (!mine && (await this.activeMeetings()) >= max) return "full" as const;
    return this.acquire(m, w, ttlMs);
  }
  async renew(ms: string[], w: string, ttlMs: number) {
    for (const m of ms) {
      const l = this.leases.get(m);
      if (l?.workerId === w) l.until = Date.now() + ttlMs;
    }
  }
  async release(m: string, w: string) {
    const l = this.leases.get(m);
    if (l?.workerId === w) this.leases.set(m, { workerId: null, until: 0 });
  }
  async owner(m: string) {
    const l = this.leases.get(m);
    return l ? { workerId: l.workerId, leaseUntil: l.until ? new Date(l.until) : null } : null;
  }
  async append(m: string, rows: StoredEvent[]) {
    const list = this.events.get(m) ?? [];
    const have = new Set(list.map((e) => e.seq));
    for (const r of rows) if (!have.has(r.seq)) list.push(r);
    list.sort((a, b) => a.seq - b.seq);
    this.events.set(m, list);
  }
  async maxSeq(m: string) {
    return this.events.get(m)?.at(-1)?.seq ?? 0;
  }
  async outAfter(m: string, seq: number) {
    return (this.events.get(m) ?? []).filter((e) => e.dir === "out" && e.seq > seq).map((e) => ({ seq: e.seq, a: e.body as LiveAction }));
  }
  async heartbeat(w: { id: string; url: string; meetings: number; draining: boolean }) {
    this.workers.set(w.id, { url: w.url, meetings: w.meetings, draining: w.draining, at: Date.now() });
  }
  private snaps = new Map<string, { snapshot: unknown; seq: number }>();
  async saveSnapshot(m: string, snapshot: unknown, seq: number) {
    this.snaps.set(m, { snapshot: JSON.parse(JSON.stringify(snapshot)), seq });
  }
  async loadSnapshot(m: string) {
    return this.snaps.get(m) ?? null;
  }
  async eventsAfter(m: string, seq: number) {
    return (this.events.get(m) ?? []).filter((e) => e.seq > seq);
  }
  async firstOf(m: string, type: string) {
    return (this.events.get(m) ?? []).find((e) => e.type === type) ?? null;
  }
  async close() {}
}

// 5번 백엔드 표 (src/server/db/schema.ts). 회의 행이 없으면 team_id가 있어야 만든다 (teams 외래 키)
export class PgStore implements RtStore {
  readonly kind = "postgres" as const;
  private warned = new Set<string>();
  private constructor(
    private db: import("../../src/server/db").Db,
    private s: typeof import("../../src/server/db/schema"),
    private o: typeof import("drizzle-orm"),
  ) {}

  static async open(): Promise<PgStore> {
    const { getDb, schema } = await import("../../src/server/db");
    const orm = await import("drizzle-orm");
    return new PgStore(getDb(), schema, orm);
  }

  async acquire(m: string, w: string, ttlMs: number) {
    const { meetings } = this.s;
    const { sql, eq, and, or, isNull, lt } = this.o;
    // 회의 행은 만들지 않는다: 5번 prepareLiveStart(claimLiveMeeting)가 잡거나 만든다. 여기서 만들면 번호가 갈린 live 행이 남았다 (11/10)
    const until = sql`now() + ${`${ttlMs} milliseconds`}::interval`;
    const r = await this.db
      .update(meetings)
      .set({ workerId: w, leaseUntil: until as never })
      .where(and(eq(meetings.id, m), or(isNull(meetings.workerId), eq(meetings.workerId, w), isNull(meetings.leaseUntil), lt(meetings.leaseUntil, sql`now()`))))
      .returning({ id: meetings.id });
    if (r.length) return true;
    // 행이 아예 없으면(MEETY_STORE가 sqlite인 회의 등) 막지 않는다: 주인을 가릴 수 없으니 한 대 운영과 같게, 기록은 안 남는다
    const row = await this.db.select({ id: meetings.id }).from(meetings).where(eq(meetings.id, m)).limit(1);
    return row.length === 0;
  }

  async activeMeetings() {
    const { meetings } = this.s;
    const { sql, count, gt } = this.o;
    const [r] = await this.db.select({ n: count() }).from(meetings).where(gt(meetings.leaseUntil, sql`now()`));
    return Number(r?.n ?? 0);
  }

  async admit(m: string, w: string, ttlMs: number, max: number) {
    const { meetings } = this.s;
    const { sql, eq, and, or, isNull, lt, count, gt, ne } = this.o;
    const until = sql`now() + ${`${ttlMs} milliseconds`}::interval`;
    return this.db.transaction(async (tx) => {
      // 작업자 여럿이 동시에 세고 잡지 않게 (트랜잭션이 끝나면 풀린다)
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('realtime_admit'))`);
      const [row] = await tx.select({ workerId: meetings.workerId, leaseUntil: meetings.leaseUntil }).from(meetings).where(eq(meetings.id, m));
      const mine = row?.workerId === w && !!row.leaseUntil && row.leaseUntil.getTime() > Date.now();
      if (!mine) {
        const [c] = await tx.select({ n: count() }).from(meetings).where(and(gt(meetings.leaseUntil, sql`now()`), ne(meetings.id, m)));
        if (Number(c?.n ?? 0) >= max) return "full" as const;
      }
      if (!row) return true; // 행이 없는 회의 (acquire와 같게)
      const r = await tx
        .update(meetings)
        .set({ workerId: w, leaseUntil: until as never })
        .where(and(eq(meetings.id, m), or(isNull(meetings.workerId), eq(meetings.workerId, w), isNull(meetings.leaseUntil), lt(meetings.leaseUntil, sql`now()`))))
        .returning({ id: meetings.id });
      return r.length > 0;
    });
  }

  async renew(ms: string[], w: string, ttlMs: number) {
    if (!ms.length) return;
    const { meetings } = this.s;
    const { sql, eq, and, inArray } = this.o;
    await this.db
      .update(meetings)
      .set({ leaseUntil: sql`now() + ${`${ttlMs} milliseconds`}::interval` as never })
      .where(and(eq(meetings.workerId, w), inArray(meetings.id, ms)));
  }

  async release(m: string, w: string) {
    const { meetings } = this.s;
    const { eq, and } = this.o;
    await this.db.update(meetings).set({ workerId: null, leaseUntil: null }).where(and(eq(meetings.id, m), eq(meetings.workerId, w)));
  }

  async owner(m: string) {
    const { meetings } = this.s;
    const r = await this.db.select({ workerId: meetings.workerId, leaseUntil: meetings.leaseUntil }).from(meetings).where(this.o.eq(meetings.id, m)).limit(1);
    return r[0] ?? null;
  }

  async append(m: string, rows: StoredEvent[]) {
    if (!rows.length) return;
    try {
      await this.db
        .insert(this.s.liveEvents)
        .values(rows.map((r) => ({ meetingId: m, seq: r.seq, dir: r.dir, type: r.type, body: (r.body ?? {}) as object })))  // 몸통 없는 두뇌 부름(end 등)도: null이면 묶음째 못 쓴다
        .onConflictDoNothing();
    } catch (e) {
      // 회의 행이 없으면(외래 키) 기록하지 않는다
      if (!this.warned.has(`ev:${m}`)) console.warn(`[rt store] 이벤트 기록 못 함 ${m}: ${e instanceof Error ? e.message.slice(0, 120) : e}`);
      this.warned.add(`ev:${m}`);
    }
  }

  async maxSeq(m: string) {
    const { liveEvents } = this.s;
    const r = await this.db
      .select({ n: this.o.sql<number>`coalesce(max(${liveEvents.seq}), 0)` })
      .from(liveEvents)
      .where(this.o.eq(liveEvents.meetingId, m));
    return Number(r[0]?.n ?? 0);
  }

  async outAfter(m: string, seq: number) {
    const { liveEvents } = this.s;
    const { and, eq, gt, asc } = this.o;
    const r = await this.db
      .select({ seq: liveEvents.seq, body: liveEvents.body })
      .from(liveEvents)
      .where(and(eq(liveEvents.meetingId, m), eq(liveEvents.dir, "out"), gt(liveEvents.seq, seq)))
      .orderBy(asc(liveEvents.seq));
    return r.map((x) => ({ seq: x.seq, a: x.body as LiveAction }));
  }

  async heartbeat(w: { id: string; url: string; meetings: number; draining: boolean }) {
    const { rtWorkers, realtimeTicketUses } = this.s;
    await this.db
      .insert(rtWorkers)
      .values({ id: w.id, url: w.url, meetings: w.meetings, draining: w.draining, heartbeatAt: new Date() })
      .onConflictDoUpdate({ target: rtWorkers.id, set: { url: w.url, meetings: w.meetings, draining: w.draining, heartbeatAt: new Date() } });
    // 지난 입장권 기록 치우기 (입장권은 60초짜리)
    await this.db.delete(realtimeTicketUses).where(this.o.lt(realtimeTicketUses.expiresAt, this.o.sql`now() - interval '1 minute'`));
  }

  async useTicket(nonce: string, meetingId: string, exp: number) {
    const r = await this.db
      .insert(this.s.realtimeTicketUses)
      .values({ nonce, meetingId, expiresAt: new Date(exp) })
      .onConflictDoNothing()
      .returning({ nonce: this.s.realtimeTicketUses.nonce });
    return r.length > 0;
  }

  async saveMeetingStats(st: MeetingStats) {
    const t = this.s.realtimeMeetingStats;
    const row = { meetingId: st.meetingId, workerId: st.workerId, teamId: st.teamId ?? null, hops: st.hops, sttSeconds: st.sttSeconds, sttDown: st.sttDown, sttLimit: st.sttLimit, ended: st.ended, at: new Date() };
    try {
      await this.db
        .insert(t)
        .values(row)
        .onConflictDoUpdate({ target: [t.meetingId, t.workerId], set: { hops: row.hops, sttSeconds: row.sttSeconds, sttDown: row.sttDown, sttLimit: row.sttLimit, ended: row.ended, at: row.at } });
    } catch (e) {
      // 회의 행이 없는 회의(MEETY_STORE가 sqlite 등)는 외래 키로 못 쓴다
      console.warn(`[rt store] 회의 지연 기록 못 함 ${st.meetingId}: ${e instanceof Error ? e.message.slice(0, 120) : e}`);
    }
  }

  async saveSnapshot(m: string, snapshot: unknown, seq: number) {
    const { meetings } = this.s;
    await this.db.update(meetings).set({ snapshot: snapshot as object, snapshotSeq: seq }).where(this.o.eq(meetings.id, m));
  }

  async loadSnapshot(m: string) {
    const { meetings } = this.s;
    const r = await this.db.select({ snapshot: meetings.snapshot, seq: meetings.snapshotSeq }).from(meetings).where(this.o.eq(meetings.id, m)).limit(1);
    return r[0]?.snapshot ? { snapshot: r[0].snapshot, seq: r[0].seq ?? 0 } : null;
  }

  async eventsAfter(m: string, seq: number) {
    const { liveEvents } = this.s;
    const { and, eq, gt, asc } = this.o;
    const r = await this.db
      .select({ seq: liveEvents.seq, dir: liveEvents.dir, type: liveEvents.type, body: liveEvents.body })
      .from(liveEvents)
      .where(and(eq(liveEvents.meetingId, m), gt(liveEvents.seq, seq)))
      .orderBy(asc(liveEvents.seq));
    return r.map((x) => ({ seq: x.seq, dir: x.dir as "in" | "out", type: x.type, body: x.body }));
  }
  async firstOf(m: string, type: string) {
    const { liveEvents } = this.s;
    const { eq, and, asc } = this.o;
    const [r] = await this.db.select().from(liveEvents).where(and(eq(liveEvents.meetingId, m), eq(liveEvents.type, type))).orderBy(asc(liveEvents.seq)).limit(1);
    return r ? { seq: r.seq, dir: r.dir as "in" | "out", type: r.type, body: r.body } : null;
  }


  async close() {
    const { closeDb } = await import("../../src/server/db");
    await closeDb();
  }
}

export async function openStore(kind = process.env.RT_STORE): Promise<RtStore> {
  return kind === "postgres" ? PgStore.open() : new MemoryStore();
}

// 이벤트를 모아 조금씩 쓴다 (회의 하나에 초당 수십 개라 하나씩 쓰면 왕복이 쌓인다)
export class EventWriter {
  private buf: StoredEvent[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private chain: Promise<void> = Promise.resolve();
  constructor(
    private store: RtStore,
    private meetingId: string,
    private everyMs = 200,
  ) {}
  private dead = false;
  push(e: StoredEvent) {
    if (this.dead) return;
    this.buf.push(e);
    this.timer ??= setTimeout(() => void this.flush(), this.everyMs);
  }
  flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const rows = this.buf.splice(0);
    if (rows.length) this.chain = this.chain.then(() => this.store.append(this.meetingId, rows)).catch((e) => console.warn("[rt store] 쓰기 실패", e));
    return this.chain;
  }
  // 시험의 crash(): 프로세스가 죽은 것처럼 아직 못 쓴 것을 버리고 더 받지 않는다
  drop() {
    this.dead = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.buf = [];
  }
}
