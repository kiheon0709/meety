// 베타 판 "끝나면 지우기" (MEETY_EPHEMERAL=1, src/server/retention.ts).
// 받아쓰기는 정리가 끝나면, 회의 정리는 24시간 뒤, 팀 자료는 마지막 활동 24시간 뒤, "전부 지우기"는 바로. 지운 뒤 DB 표와 디스크에 그 팀 것이 0인지 본다.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call, pgReady, resetDb, signUp } from "./pg";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "retention-pg-"));
process.env.MEETY_UPLOAD_DIR = path.join(tmp, "uploads");
process.env.GALPI_INGEST_DIR = path.join(tmp, "ingest");

const ON = { on: true, transcriptMinutes: 0, resultHours: 24, teamHours: 24, sweepSeconds: 60 };
const H = 3600_000;
let seqN = 0;

// 이 팀 것이 표마다 몇 줄 남았나 (0이어야 하는 표만)
async function teamRows(teamId: string): Promise<Record<string, number>> {
  const { getDb } = await import("@/server/db");
  const { sql } = await import("drizzle-orm");
  const r = await getDb().execute<Record<string, string>>(sql`
    select
      (select count(*) from meetings where team_id = ${teamId}) as meetings,
      (select count(*) from sources where team_id = ${teamId}) as sources,
      (select count(*) from live_events e join meetings m on m.id = e.meeting_id where m.team_id = ${teamId}) as live_events,
      (select count(*) from commits where team_id = ${teamId}) as commits,
      (select count(*) from nodes where team_id = ${teamId}) as nodes,
      (select count(*) from docs where team_id = ${teamId}) as docs,
      (select count(*) from doc_facts where team_id = ${teamId}) as doc_facts,
      (select count(*) from voice_prints where team_id = ${teamId}) as voice_prints,
      (select count(*) from events where team_id = ${teamId}) as events,
      (select count(*) from comments where team_id = ${teamId}) as comments,
      (select count(*) from briefings where team_id = ${teamId}) as briefings`);
  return Object.fromEntries(Object.entries(r.rows[0]).map(([k, v]) => [k, Number(v)]));
}

// 디스크: 올린 원본 폴더와 사실 캐시(목록, 사실 파일, 뽑기 캐시)에 이 파일들 흔적이 남았나
function diskLeft(teamId: string): string[] {
  const left: string[] = [];
  const up = path.join(tmp, "uploads", teamId);
  if (fs.existsSync(up)) left.push(...fs.readdirSync(up).map((f) => `uploads/${teamId}/${f}`));
  const idx = path.join(tmp, "ingest", "index.json");
  if (fs.existsSync(idx)) {
    const docs = JSON.parse(fs.readFileSync(idx, "utf8")).docs as Record<string, { path: string }>;
    for (const [id, d] of Object.entries(docs)) if (d.path.includes(teamId)) left.push(`index:${id}`);
  }
  for (const sub of ["docs", "cache"]) {
    const dir = path.join(tmp, "ingest", sub);
    if (fs.existsSync(dir)) left.push(...fs.readdirSync(dir).map((f) => `${sub}/${f}`));
  }
  return left;
}

describe.skipIf(!pgReady)("베타 판 끝나면 지우기", () => {
  let owner: { cookie: string };
  let member: { cookie: string };
  let teamId: string;

  beforeAll(async () => {
    await resetDb();
    const { setDocExtractor } = await import("@/server/docs");
    setDocExtractor(async () => ({
      facts: [{ chunk: 0, kind: "plan", text: "베타는 팀 10개로 연다", quote: "베타는 팀 10개", keys: [] }] as never,
      usage: { model: "fake", input_tokens: 10, output_tokens: 5, cost_usd: 0.01, ms: 1, calls: 1 },
    }));
    owner = await signUp("ret-owner@example.com", "기헌");
    const t = await call((await import("@/app/api/v1/teams/route")).POST, { cookie: owner.cookie, body: { name: "지우기팀" } });
    teamId = t.json.id;
    member = await signUp("ret-member@example.com", "준영");
    const inv = await call((await import("@/app/api/v1/teams/[teamId]/invites/route")).POST, { cookie: owner.cookie, params: { teamId }, body: {} });
    await call((await import("@/app/api/v1/invites/[token]/accept/route")).POST, { cookie: member.cookie, params: { token: inv.json.token }, body: {} });
  });
  afterAll(async () => {
    (await import("@/server/docs")).setDocExtractor(undefined);
    await (await import("@/server/db")).closeDb();
  });

  // 자료 하나 올리고, 끝난 회의 하나(발화, 실시간 이벤트, 결정 하나, 소식, 브리핑)와 목소리 지문을 만든다
  async function seed(endedAt: Date, status = "done") {
    const { docJobs } = await import("@/server/docs");
    const f = new FormData();
    f.set("file", new File([`# 계획 ${endedAt.getTime()}\n\n베타는 팀 10개로 연다.\n`], "계획.md", { type: "text/markdown" }));
    const up = await call((await import("@/app/api/v1/teams/[teamId]/docs/route")).POST, { cookie: owner.cookie, params: { teamId }, body: f });
    await Promise.all(docJobs.values());
    const { getDb, schema } = await import("@/server/db");
    const { rebuildHead } = await import("@/server/ledger");
    const { genId } = await import("@/server/teams");
    const { eq } = await import("drizzle-orm");
    const db = getDb();
    const meetingId = genId("mt");
    await db.insert(schema.meetings).values({
      id: meetingId,
      teamId,
      title: "베타 회의",
      status,
      startedAt: endedAt,
      endedAt,
      heldAt: endedAt,
      transcript: "기헌: 베타는 팀 10개로 해요",
      liveRecord: { agenda: [], checklist: [], participants: ["기헌"], meety: [{ kind: "conflict", channel: "speak", text: "자료와 달라요" }], digest: { summary: "원문 요약", cards: [], conflicts: [{ said: "베타는 다섯 팀", against: "10개", idxs: [1] }] } },
      snapshot: { utts: ["기헌: 베타는 팀 10개로 해요"] },
      topics: { topics: ["베타"], one_line: "베타는 10팀" },
    });
    const [src] = await db.insert(schema.sources).values({ teamId, meetingId, kind: "utterance", idx: 1, speaker: "기헌", text: "베타는 팀 10개로 해요" }).returning({ id: schema.sources.id });
    await db.insert(schema.liveEvents).values({ meetingId, seq: 1, dir: "in", type: "utterance", body: { text: "베타는 팀 10개로 해요" } });
    const commitId = genId("c");
    const nodeId = genId("n");
    await db.transaction(async (tx) => {
      await tx.insert(schema.commits).values({ id: commitId, teamId, meetingId, seq: ++seqN, message: "베타는 10팀", status: "applied", changes: [{ op: "add", node_id: nodeId, node: { type: "decision", title: "베타는 10팀", body: "", topic: "베타", owner: null, status: "agreed" }, source_ids: [src.id], reason: "합의" }] });
      await rebuildHead(tx, teamId);
    });
    const { logEvent } = await import("@/server/ledger");
    await db.transaction((tx) => logEvent(tx, { teamId, kind: "applied", refType: "session", refId: meetingId, title: "업데이트 1개를 맥락에 반영했어요", detail: "베타는 10팀" }));
    await db.insert(schema.briefings).values({ teamId, content: "- 베타는 10팀" }).onConflictDoNothing();
    const [m] = await db.select({ id: schema.members.id }).from(schema.members).where(eq(schema.members.teamId, teamId)).limit(1);
    const { saveVoicePrint } = await import("@/server/voices");
    await saveVoicePrint({ teamId, memberId: m.id, name: "기헌", model: "ecapa", embedding: Buffer.from([1, 2, 3, 4]), seconds: 5, consentAt: endedAt });
    return { meetingId, docId: up.json.id as string, nodeId };
  }

  it("꺼져 있으면 아무것도 안 지운다", async () => {
    const { sweep } = await import("@/server/retention");
    await seed(new Date(Date.now() - 48 * H));
    const before = await teamRows(teamId);
    expect(await sweep(new Date(), { ...ON, on: false })).toEqual({ transcripts: 0, results: 0, teams: 0 });
    expect(await teamRows(teamId)).toEqual(before);
    await (await import("@/server/retention")).purgeTeamData(teamId);
  });

  it("정리가 끝나면 받아쓰기 원문과 실시간 이벤트만 지우고, 정리는 남긴다. 정리 중인 회의는 그대로", async () => {
    const { sweep } = await import("@/server/retention");
    const now = new Date();
    const done = await seed(new Date(now.getTime() - 60_000));
    const busy = await seed(new Date(now.getTime() - 60_000), "processing");
    const r = await sweep(now, ON);
    expect(r).toEqual({ transcripts: 1, results: 0, teams: 0 });
    const { getDb, schema } = await import("@/server/db");
    const { eq, and } = await import("drizzle-orm");
    const db = getDb();
    const [m] = await db.select().from(schema.meetings).where(eq(schema.meetings.id, done.meetingId));
    expect(m.transcript).toBe("");
    expect(m.snapshot).toBeNull();
    expect(m.liveRecord).not.toHaveProperty("digest");
    expect((m.liveRecord as { meety: unknown[] }).meety).toHaveLength(1); // 미티가 한 말은 정리로 남는다
    expect(m.topics).toEqual({ topics: ["베타"], one_line: "베타는 10팀" });
    expect(await db.select().from(schema.sources).where(and(eq(schema.sources.meetingId, done.meetingId), eq(schema.sources.kind, "utterance")))).toHaveLength(0);
    expect(await db.select().from(schema.liveEvents).where(eq(schema.liveEvents.meetingId, done.meetingId))).toHaveLength(0);
    expect((await db.select().from(schema.nodes).where(eq(schema.nodes.id, done.nodeId))).length).toBe(1);
    // 정리 중인 회의는 받아쓰기가 그대로
    const [b] = await db.select().from(schema.meetings).where(eq(schema.meetings.id, busy.meetingId));
    expect(b.transcript).not.toBe("");
    expect(await db.select().from(schema.liveEvents).where(eq(schema.liveEvents.meetingId, busy.meetingId))).toHaveLength(1);
    // 두 번 훑어도 같은 것을 또 지우지 않는다
    expect((await sweep(now, ON)).transcripts).toBe(0);
    await (await import("@/server/retention")).purgeTeamData(teamId);
  });

  it("24시간 지나면 회의 정리를 지우고 결정 기록을 다시 만든다. 팀 마지막 활동 24시간 뒤엔 자료, 목소리까지 0", async () => {
    const { sweep } = await import("@/server/retention");
    const ended = new Date(Date.now() - 60_000);
    await seed(ended);
    await sweep(ended, ON);
    // 23시간 뒤: 아직 정리가 보인다
    expect((await sweep(new Date(ended.getTime() + 23 * H), ON)).results).toBe(0);
    const later = new Date(Date.now() + 25 * H);
    const r = await sweep(later, ON);
    expect(r.results).toBe(1);
    expect(r.teams).toBe(1);
    expect(await teamRows(teamId)).toEqual({ meetings: 0, sources: 0, live_events: 0, commits: 0, nodes: 0, docs: 0, doc_facts: 0, voice_prints: 0, events: 0, comments: 0, briefings: 0 });
    expect(diskLeft(teamId)).toEqual([]);
    // 팀과 멤버, 계정은 남아 다시 쓸 수 있다
    const me = await call((await import("@/app/api/v1/teams/[teamId]/route")).GET, { cookie: owner.cookie, params: { teamId } });
    expect(me.status).toBe(200);
  });

  it("회의 정리만 지울 때: 남은 회의의 결정은 그대로", async () => {
    const { sweep, purgeTeamData } = await import("@/server/retention");
    const old = await seed(new Date(Date.now() - 30 * H));
    const fresh = await seed(new Date(Date.now() - 60_000));
    const r = await sweep(new Date(), ON);
    expect(r).toMatchObject({ results: 1, teams: 0 });
    const { getDb, schema } = await import("@/server/db");
    const { eq } = await import("drizzle-orm");
    const ns = await getDb().select({ id: schema.nodes.id }).from(schema.nodes).where(eq(schema.nodes.teamId, teamId));
    expect(ns.map((n) => n.id)).toEqual([fresh.nodeId]);
    expect(await getDb().select().from(schema.meetings).where(eq(schema.meetings.id, old.meetingId))).toHaveLength(0);
    // 자료는 마지막 활동(새 회의)이 24시간 안이라 남는다
    expect((await teamRows(teamId)).docs).toBe(2);
    await purgeTeamData(teamId);
  });

  it("회의 중인 팀은 오래된 자료도 지우지 않는다. 끝내기 없이 12시간 넘게 live인 회의는 막지 않는다", async () => {
    const { sweep, purgeTeamData } = await import("@/server/retention");
    const { getDb, schema } = await import("@/server/db");
    const { eq } = await import("drizzle-orm");
    const later = new Date(Date.now() + 30 * H);
    const s = await seed(new Date(Date.now() - 30 * H), "live");
    // 막 시작한 회의 (sweep 시각 기준 1시간 전)
    await getDb().update(schema.meetings).set({ startedAt: new Date(later.getTime() - H), endedAt: null }).where(eq(schema.meetings.id, s.meetingId));
    expect((await sweep(later, ON)).teams).toBe(0);
    expect((await teamRows(teamId)).docs).toBe(1);
    // 시작한 지 25시간(12시간 넘음, 마지막 활동도 24시간 넘음): 끊긴 회의로 보고 팀 데이터를 지운다
    await getDb().update(schema.meetings).set({ startedAt: new Date(later.getTime() - 25 * H) }).where(eq(schema.meetings.id, s.meetingId));
    expect((await sweep(later, ON)).teams).toBe(1);
    expect((await teamRows(teamId)).meetings).toBe(0);
    await purgeTeamData(teamId);
  });

  it("전부 지우기: 팀장만, 확인 값이 있어야. 지운 뒤 DB와 디스크에 0", async () => {
    await seed(new Date());
    const R = (await import("@/app/api/v1/teams/[teamId]/data/route")).DELETE;
    expect((await call(R, { method: "DELETE", cookie: member.cookie, params: { teamId }, body: { confirm: true } })).status).toBe(403);
    expect((await call(R, { method: "DELETE", cookie: owner.cookie, params: { teamId }, body: {} })).status).toBe(400);
    expect((await teamRows(teamId)).docs).toBe(1);
    expect((await call(R, { method: "DELETE", cookie: owner.cookie, params: { teamId }, body: { confirm: true } })).status).toBe(204);
    expect(await teamRows(teamId)).toEqual({ meetings: 0, sources: 0, live_events: 0, commits: 0, nodes: 0, docs: 0, doc_facts: 0, voice_prints: 0, events: 0, comments: 0, briefings: 0 });
    expect(diskLeft(teamId)).toEqual([]);
    const ms = await call((await import("@/app/api/v1/teams/[teamId]/members/route")).GET, { cookie: owner.cookie, params: { teamId } });
    expect(ms.json.items.length).toBeGreaterThanOrEqual(2);
  });
});
