// 7단계 저장: 이벤트 기록, 주인 임대, 다시 붙기. 작업자 A를 죽이고 같은 주소에 B를 띄우면
// 폰이 같은 resume으로 B에 붙고, 끊긴 사이 A가 낸 이벤트를 저장소에서 받아 이어 간다.
// 메모리 저장소는 늘 돌고, Postgres 저장소는 TEST_RT_DATABASE_URL(기본 meety_realtime_test)에 붙을 수 있을 때만.
import { Client } from "pg";
import { testDbUrl } from "../test-db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fetchStream, httpBrain, type VoiceSocket } from "../../src/components/live/client";
import { RtPhone } from "../../src/components/live/rt-client";
import type { LiveAction } from "../../src/components/live/state";
import type { VoiceEvent } from "../../src/lib/live/contract";
import { startRtServer, type RtServer } from "../../services/realtime/server";
import { MemoryStore, PgStore, type RtStore } from "../../services/realtime/store";
import { signTicket } from "../../services/realtime/ticket";
import { startFakeBrain } from "../e2e/fake-brain";
import { fakeVoice } from "./helpers";

const SECRET = "s";
const PG_URL = testDbUrl("meety_realtime_test", process.env.TEST_RT_DATABASE_URL); // 워크트리마다 따로 (tests/test-db.ts)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => boolean | Promise<boolean>, ms = 5000) => {
  const t = Date.now();
  while (!(await f())) {
    if (Date.now() - t > ms) throw new Error("시간 초과");
    await sleep(20);
  }
};

type Ready = { store: RtStore; teamId?: string; addMeeting?: (id: string) => Promise<void> };

async function pgStore(): Promise<(Ready & { store: PgStore }) | null> {
  const admin = new Client({ connectionString: PG_URL.replace(/\/[^/]+$/, "/postgres"), connectionTimeoutMillis: 1500 });
  try {
    await admin.connect();
    const db = PG_URL.split("/").pop()!;
    const r = await admin.query("select 1 from pg_database where datname = $1", [db]);
    if (!r.rowCount) await admin.query(`create database "${db}"`);
  } catch {
    return null;
  } finally {
    await admin.end().catch(() => {});
  }
  process.env.DATABASE_URL = PG_URL;
  const c = new Client({ connectionString: PG_URL });
  await c.connect();
  await c.query("drop schema if exists drizzle cascade; drop schema public cascade; create schema public;");
  await c.end();
  const { getDb, closeDb } = await import("../../src/server/db");
  await closeDb();
  const { runMigrations } = await import("../../src/server/db/migrate");
  await runMigrations(getDb());
  const c2 = new Client({ connectionString: PG_URL });
  await c2.connect();
  await c2.query("insert into teams (id, name) values ('team-rt', '실시간 시험')");
  await c2.end();
  // 회의 행은 Next(5번 prepareLiveStart)가 잡는다. 작업자는 행을 만들지 않으니 시험이 대신 넣는다
  const addMeeting = async (id: string) => {
    const c3 = new Client({ connectionString: PG_URL });
    await c3.connect();
    await c3.query("insert into meetings (id, team_id, title, kind, status) values ($1, 'team-rt', '넘기기', 'live', 'live')", [id]);
    await c3.end();
  };
  return { store: await PgStore.open(), teamId: "team-rt", addMeeting };
}

const SCRIPT = [{ type: "tick", t: 1, recv: 0.1 }] as (VoiceEvent & { recv: number })[];

function failover(name: string, make: () => Promise<Ready | null>) {
  describe(`작업자 죽였다 다시 붙기 (${name})`, () => {
    let ready: Ready | null = null;
    let brain: Awaited<ReturnType<typeof startFakeBrain>>;
    let voice: Awaited<ReturnType<typeof fakeVoice>>;
    let A: RtServer;
    let B: RtServer | null = null;
    const got: { seq?: number; a: LiveAction }[] = [];
    let phone: RtPhone;
    let offline = false;
    let sock: VoiceSocket | null = null;
    let meetingId = "";

    beforeAll(async () => {
      ready = await make();
      if (!ready) return;
      brain = await startFakeBrain();
      voice = await fakeVoice(SCRIPT, 1);
      const opts = (workerId: string, port?: number) => ({
        port,
        workerId,
        store: ready!.store,
        leaseMs: 500,
        renewMs: 100,
        ticketSecret: SECRET,
        voiceUrl: voice.url,
        brain: (t: { m: string; k?: string }) => httpBrain({ brain: brain.url, meetingId: t.m, token: t.k, openStream: fetchStream(fetch) }),
      });
      A = await startRtServer(opts("A"));
      const r = await fetch(`${brain.url}/api/live/start`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ spaceId: "sp", title: "넘기기", agenda: [], intensity: "high" }) });
      const { meetingId: m, controlToken } = await r.json();
      meetingId = m;
      await ready.addMeeting?.(m);
      phone = new RtPhone({
        url: A.url,
        ticket: signTicket({ m, k: controlToken, r: "host", t: ready.teamId, title: "넘기기" }, SECRET),
        audio: false,
        retryMaxMs: 100,
        dispatch: (a) => got.push({ a }),
        openSocket: (u) => {
          if (offline) {
            const dead: VoiceSocket = { readyState: 3, binaryType: "", send() {}, close() {}, onopen: null, onmessage: null, onerror: null, onclose: null };
            setTimeout(() => dead.onclose?.(), 5);
            return dead;
          }
          sock = new WebSocket(u) as unknown as VoiceSocket;
          return sock;
        },
      });
      await phone.connect();
      const s = A.sessions.get(m)!;
      s.emit({ src: "agent", ev: { type: "status", state: "ok", message: "1" } });
      await sleep(50);
      // 망이 끊긴 사이 A가 이벤트를 더 내고, 기록한 뒤 죽는다
      offline = true;
      sock!.close();
      await sleep(30);
      s.emit({ src: "agent", ev: { type: "status", state: "ok", message: "2" } });
      await sleep(300); // 기록 묶음(200ms)이 저장소에 닿게
      await A.crash();
      B = await startRtServer(opts("B", A.port));
      offline = false;
      await until(() => !!B!.sessions.get(m) && got.some((g) => g.a.src === "ui" && g.a.type === "conn" && g.a.status === "on" && got.indexOf(g) > 3));
      await sleep(200);
      B.sessions.get(m)!.emit({ src: "agent", ev: { type: "status", state: "ok", message: "3" } });
      await sleep(400);
    }, 20_000);

    afterAll(async () => {
      if (!ready) return;
      phone?.close();
      await B?.close();
      await voice?.close();
      await brain?.close();
      await ready.store.close();
    });

    it("A가 낸 것과 놓친 것, B가 낸 것을 한 번씩 차례로 받는다", ({ skip }) => {
      if (!ready) return skip();
      const msgs = got.flatMap((g) => (g.a.src === "agent" && g.a.ev.type === "status" ? [g.a.ev.message] : []));
      expect(msgs).toEqual(["1", "2", "3"]);
    });

    it("임대는 B로 넘어갔고, B는 이어진 순번으로 기록한다", async ({ skip }) => {
      if (!ready) return skip();
      const o = await ready.store.owner(meetingId);
      expect(o?.workerId).toBe("B");
      const after = await ready.store.outAfter(meetingId, 0);
      const seqs = after.map((e) => e.seq);
      expect(new Set(seqs).size).toBe(seqs.length); // 순번이 겹치지 않는다
      expect(after.some((e) => e.a.src === "agent" && e.a.ev.type === "status" && e.a.ev.message === "3")).toBe(true);
      const s3 = after.find((e) => e.a.src === "agent" && e.a.ev.type === "status" && e.a.ev.message === "3")!.seq;
      const s2 = after.find((e) => e.a.src === "agent" && e.a.ev.type === "status" && e.a.ev.message === "2")!.seq;
      expect(s3).toBeGreaterThan(s2);
    });

    it("스냅샷과 그 뒤 기록 (이어받기용)", async ({ skip }) => {
      if (!ready) return skip();
      await ready.store.saveSnapshot(meetingId, { v: 1, state: { utts: [1, 2] } }, 3);
      expect(await ready.store.loadSnapshot(meetingId)).toEqual({ snapshot: { v: 1, state: { utts: [1, 2] } }, seq: 3 });
      const after = await ready.store.eventsAfter(meetingId, 3);
      expect(after.length).toBeGreaterThan(0);
      expect(after.every((e) => e.seq > 3)).toBe(true);
      expect(after.every((e) => (e.dir === "in" || e.dir === "out") && typeof e.type === "string")).toBe(true);
      expect(await ready.store.loadSnapshot("없는-회의")).toBeNull();
    });

    it("살아 있는 작업자가 임대를 쥔 동안 다른 작업자는 그 회의를 못 연다", async ({ skip }) => {
      if (!ready) return skip();
      expect(await ready.store.acquire(meetingId, "C", 500)).toBe(false);
      expect(await ready.store.acquire(meetingId, "B", 500)).toBe(true);
    });
  });
}

failover("메모리", async () => ({ store: new MemoryStore() }));
failover("Postgres", pgStore);

describe("내리기 (close)", () => {
  it("폰에 move를 보내고 임대를 놓는다", async () => {
    const store = new MemoryStore();
    const brain = { post: async () => ({ ok: true, status: 200, json: async () => ({}) }), open: () => ({ close() {} }) };
    const rt = await startRtServer({ store, workerId: "D", ticketSecret: SECRET, voiceUrl: "ws://127.0.0.1:9/ws", brain: () => brain, session: { client: { openVoice: () => ({ readyState: 0, binaryType: "", send() {}, close() {}, onopen: null, onmessage: null, onerror: null, onclose: null }) } } });
    const msgs: string[] = [];
    const ws = new WebSocket(rt.url);
    ws.onmessage = (m) => msgs.push(JSON.parse(String(m.data)).type);
    await new Promise((r) => (ws.onopen = r));
    ws.send(JSON.stringify({ type: "hello", ticket: signTicket({ m: "q", r: "host" }, SECRET) }));
    await until(() => msgs.includes("ready"));
    expect((await store.owner("q"))?.workerId).toBe("D");
    await rt.close();
    await until(() => msgs.includes("move"));
    expect((await store.owner("q"))?.workerId).toBeNull();
    expect(store.workers.get("D")?.draining).toBe(true);
  });
});
