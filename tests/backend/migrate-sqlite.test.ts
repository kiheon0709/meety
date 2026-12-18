// SQLite → Postgres 옮기기 시험. 작은 SQLite를 옛 꼴(sources에 kind 없음)로 만들고 옮긴 뒤 건수와 내용을 맞춰 본다.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { authCall, call, cookieFrom, pgReady, resetDb } from "./pg";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "meety-mig-"));
const SRC = path.join(tmp, "src.db");
const INGEST = path.join(tmp, "ingest");

function buildSqlite(hashPassword: (pw: string) => string) {
  const db = new Database(SRC);
  // 옛 꼴: sources에 kind, space_id 없음 (data/ctxgit.db 11/10 복사본과 같음). 나머지 표는 upgradeSchema가 만든다
  db.exec(`CREATE TABLE spaces (id TEXT PRIMARY KEY, name TEXT NOT NULL, next_node_seq INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL);
    CREATE TABLE sessions (id TEXT PRIMARY KEY, space_id TEXT NOT NULL REFERENCES spaces(id), title TEXT NOT NULL, held_at TEXT NOT NULL, participants TEXT NOT NULL DEFAULT '', transcript TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', error TEXT, usage_json TEXT, created_at TEXT NOT NULL);
    CREATE TABLE sources (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL REFERENCES sessions(id), idx INTEGER NOT NULL, speaker TEXT NOT NULL, text TEXT NOT NULL, created_at TEXT);`);
  db.prepare(`INSERT INTO spaces VALUES ('sp_one', '첫 팀', 3, '2026-10-18T08:00:00.000Z'), ('sp_two', '둘째 팀 · 갈피 프로젝트', 1, '2026-10-19T08:00:00.000Z')`).run();
  db.prepare(`INSERT INTO sessions VALUES ('se_1', 'sp_one', '회의 1 — 주제', '2026-09-22', '기헌, 준영', '기헌: 출시는 12월\n준영: 좋아요', 'done', NULL, NULL, '2026-10-18T08:38:23.891Z')`).run();
  db.prepare(`INSERT INTO sessions VALUES ('se_2', 'sp_one', '올리기만 한 회의', '2026-10-01T10:00:00.000Z', '', '기헌: 안녕', 'pending', NULL, NULL, '2026-10-18T09:00:00.000Z')`).run();
  db.prepare(`INSERT INTO sessions VALUES ('se_b', 'sp_two', 'B 회의 — 갈피 이름', '2026-10-02', '', '', 'done', NULL, NULL, '2026-10-19T09:00:00.000Z')`).run();
  db.prepare(`INSERT INTO sources (id, session_id, idx, speaker, text, created_at) VALUES (127, 'se_1', 0, '기헌', '출시는 12월', NULL), (128, 'se_1', 1, '준영', '좋아요', NULL), (200, 'se_b', 0, '태은', '"갈피"로 해요, 책갈피처럼', NULL)`).run();
  db.close();

  // 지금 꼴로 올린 뒤 나머지 넣기 (upgradeSchema는 옮기기와 같은 함수)
  return import("@/lib/db").then(({ upgradeSchema }) => {
    const d = new Database(SRC);
    upgradeSchema(d);
    d.pragma("foreign_keys = OFF");
    const now = "2026-10-20T00:00:00.000Z";
    d.prepare(`INSERT INTO users VALUES ('u_ki', 'Ki@Example.com', '기헌', ?, ?)`).run(hashPassword("oldpass123"), now);
    d.prepare(`INSERT INTO members (id, space_id, user_id, name, role, color, created_at) VALUES ('m_ki', 'sp_one', 'u_ki', '기헌', 'owner', 'sky', ?), ('m_jy', 'sp_one', NULL, '준영', 'member', 'violet', ?), ('m_b', 'sp_two', 'u_gone', '태은', 'owner', 'sky', ?), ('m_orphan', 'sp_none', NULL, '유령', 'member', 'sky', ?)`).run(now, now, now, now);
    d.prepare(`INSERT INTO invites VALUES ('inv_oldtoken123', 'sp_one', 'm_ki', ?)`).run(now);
    d.prepare(`UPDATE sessions SET live_json = ?, topics_json = ?, usage_json = ? WHERE id = 'se_1'`).run(
      JSON.stringify({ agenda: [{ title: "출시", expected: ["날짜"] }], checklist: [], participants: ["기헌", "준영"], meety: [] }),
      JSON.stringify({ topics: ["출시"], one_line: "12월 출시" }),
      JSON.stringify({ cost_usd: 0.12, model: "x" }),
    );
    d.prepare(`INSERT INTO sources (id, session_id, idx, speaker, text, kind, space_id, doc_id, loc, content_hash) VALUES (300, NULL, 0, '', '기획서 1절', 'doc_chunk', 'sp_one', 'doc_plan', '1절', 'h1')`).run();
    d.prepare(`INSERT INTO sources (id, session_id, idx, speaker, text) VALUES (301, 'se_missing', 0, '?', '회의가 없는 발화')`).run();
    const changes = JSON.stringify([{ op: "add", node_id: "D1", node: { type: "decision", title: "12월 출시", body: "", topic: "출시", owner: null, status: "agreed" }, source_ids: [127, 128], reason: "합의" }]);
    d.prepare(`INSERT INTO commits (id, space_id, session_id, seq, message, status, needs_review, reverted, changes_json, author_member_id, created_at, review_deadline) VALUES ('c_1', 'sp_one', 'se_1', 1, '출시 결정', 'pending', 1, 0, ?, NULL, ?, '2026-10-22T00:00:00.000Z')`).run(changes, now);
    d.prepare(`INSERT INTO commits (id, space_id, session_id, seq, message, status, needs_review, reverted, changes_json, author_member_id, created_at) VALUES ('c_b', 'sp_two', 'se_b', 1, '이름을 갈피로 결정', 'applied', 0, 0, '[]', 'm_b', ?)`).run(now);
    d.prepare(`INSERT INTO approvals VALUES ('ap_1', 'c_1', 'm_ki', 'approve', NULL, ?)`).run(now);
    d.prepare(`INSERT INTO nodes (id, space_id, type, title, body, topic, owner, status, source_ids_json, created_commit_id, updated_commit_id, sort_order, review_pending) VALUES ('D1', 'sp_one', 'decision', '12월 출시', '', '출시', NULL, 'agreed', '[127,128]', 'c_1', 'c_1', 1, 1), ('D1', 'sp_two', 'decision', '이름은 갈피', '', '', NULL, 'agreed', '[]', 'c_b', 'c_b', 1, 0)`).run();
    d.prepare(`INSERT INTO comments VALUES ('cm_1', 'sp_one', 'D1', 'm_jy', NULL, '좋네요', NULL, ?)`).run(now);
    d.prepare(`INSERT INTO briefings VALUES ('sp_one', 'c_1', '# 브리핑', NULL, 0, ?)`).run(now);
    d.prepare(`INSERT INTO events VALUES ('ev_1', 'sp_one', 'applied', 'agent', 'commit', 'c_1', '반영', NULL, ?)`).run(now);
    d.prepare(`INSERT INTO events VALUES ('ev_b', 'sp_two', 'read', 'agent', 'session', 'se_b', '"B 회의 — 갈피 이름" 1마디를 읽었어요', 'add 갈피 — 근거 있음', ?)`).run(now);
    d.prepare(`INSERT INTO notifications VALUES ('nt_1', 'sp_one', 'm_ki', 'ev_1', NULL, ?)`).run(now);
    d.prepare(`INSERT INTO connections VALUES ('cn_1', 'sp_one', 'notion', 'm_ki', 'read', 'v1:abc:def', '{"pages":["p1"]}', 'ok', ?, ?)`).run(now, now);
    d.prepare(`INSERT INTO docs (space_id, id, kind, connector, title, fetched_at) VALUES ('sp_one', 'doc_plan', 'doc', 'upload', '기획서', ?)`).run(now);
    d.close();
    fs.mkdirSync(path.join(INGEST, "docs"), { recursive: true });
    fs.writeFileSync(path.join(INGEST, "docs", "doc_plan.json"), JSON.stringify({ facts: [{ id: "doc_plan#1", docId: "doc_plan", text: "출시는 12월", kind: "plan", loc: "1절", quote: "12월" }] }));
  });
}

describe.skipIf(!pgReady)("SQLite → Postgres 옮기기", () => {
  let report: Awaited<ReturnType<typeof import("@/server/migrate-sqlite").importSqlite>>;

  beforeAll(async () => {
    await resetDb();
    const { hashPassword } = await import("@/lib/auth");
    await buildSqlite(hashPassword);
  });
  afterAll(async () => {
    await (await import("@/server/db")).closeDb();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("원본은 바뀌지 않고, 옮긴 뒤 건수와 내용이 맞는다", async () => {
    const before = fs.readFileSync(SRC);
    const { importSqlite, verifyImport } = await import("@/server/migrate-sqlite");
    report = await importSqlite(SRC, { ingestDir: INGEST, workDir: tmp });
    expect(fs.readFileSync(SRC).equals(before)).toBe(true);
    expect(report.copyPath).not.toBe(SRC);
    expect(report.teams.sort()).toEqual(["sp_one", "sp_two"]);
    const t = Object.fromEntries(report.tables.map((x) => [x.table, x]));
    expect(t["sources"]).toMatchObject({ sqlite: 5, imported: 4, skipped: 1 });
    expect(t["members"]).toMatchObject({ sqlite: 4, imported: 3 });
    expect(report.skipped.map((s) => `${s.table}:${s.id}`).sort()).toEqual(["members:m_orphan", "sources:301"]);
    const v = await verifyImport(report.copyPath, report);
    expect(v.tables.filter((x) => x.mismatched.length || x.expected !== x.actual)).toEqual([]);
    expect(v.ok).toBe(true);
    expect(v.tables.find((x) => x.table === "sources")).toMatchObject({ expected: 4, actual: 4 });
  });

  it("값 바꾸기: 날짜만 있는 회의 시각은 서울 자정, pending은 error, 없는 계정은 계정 없는 멤버", async () => {
    const { getDb, schema } = await import("@/server/db");
    const { eq } = await import("drizzle-orm");
    const db = getDb();
    const [m1] = await db.select().from(schema.meetings).where(eq(schema.meetings.id, "se_1"));
    expect(m1.heldAt.toISOString()).toBe("2026-09-21T15:00:00.000Z");
    expect(m1).toMatchObject({ kind: "live", status: "done", participants: ["기헌", "준영"], topics: { one_line: "12월 출시" } });
    const [m2] = await db.select().from(schema.meetings).where(eq(schema.meetings.id, "se_2"));
    expect(m2).toMatchObject({ kind: "upload", status: "error", error: "정리하지 않은 회의예요" });
    const [mb] = await db.select().from(schema.members).where(eq(schema.members.id, "m_b"));
    expect(mb.userId).toBeNull();
    expect(report.notes.join("\n")).toContain("m_b");
    const facts = await db.select().from(schema.docFacts);
    expect(facts.map((f) => f.text)).toEqual(["출시는 12월"]);
    // 새 발화 id는 옮긴 것 뒤로
    const [n] = await db.insert(schema.sources).values({ teamId: "sp_one", meetingId: "se_1", idx: 2, text: "새 말" }).returning({ id: schema.sources.id });
    expect(n.id).toBeGreaterThan(300);
  });

  it("화면 이름: 갈피는 미티로, 팀 이름과 회의 제목의 줄표와 가운뎃점은 평범하게. 사람이 한 말은 그대로", async () => {
    const { getDb, schema } = await import("@/server/db");
    const { eq } = await import("drizzle-orm");
    const db = getDb();
    const [t] = await db.select().from(schema.teams).where(eq(schema.teams.id, "sp_two"));
    expect(t.name).toBe("둘째 팀 미티 프로젝트");
    const [m] = await db.select().from(schema.meetings).where(eq(schema.meetings.id, "se_b"));
    expect(m.title).toBe("B 회의: 미티 이름");
    const [c] = await db.select().from(schema.commits).where(eq(schema.commits.id, "c_b"));
    expect(c.message).toBe("이름을 미티로 결정");
    const [n] = await db.select().from(schema.nodes).where(eq(schema.nodes.teamId, "sp_two"));
    expect(n.title).toBe("이름은 미티");
    const [e] = await db.select().from(schema.events).where(eq(schema.events.id, "ev_b"));
    expect(e).toMatchObject({ title: '"B 회의: 미티 이름" 1마디를 읽었어요', detail: "add 미티 — 근거 있음" });
    const [u] = await db.select().from(schema.sources).where(eq(schema.sources.id, 200));
    expect(u.text).toBe('"갈피"로 해요, 책갈피처럼');
    const { renameText, titleText } = await import("@/server/migrate-sqlite");
    expect(renameText("책갈피와 갈피가")).toBe("책갈피와 미티가");
    expect(titleText("심화프로젝트랩 5조 · 갈피 프로젝트")).toBe("심화프로젝트랩 5조 미티 프로젝트");
    expect(titleText("회의 3 — 입구와 결정권, 발표 준비")).toBe("회의 3: 입구와 결정권, 발표 준비");
  });

  it("옛 비밀번호로 로그인되고, 옮긴 팀을 API로 읽는다. 옛 초대 링크도 산다", async () => {
    const r = await authCall("/sign-in/email", { email: "ki@example.com", password: "oldpass123" });
    expect(r.status).toBe(200);
    const cookie = cookieFrom(r);
    const me = await call((await import("@/app/api/v1/me/route")).GET, { cookie });
    expect(me.json.teams.map((x: { id: string }) => x.id)).toEqual(["sp_one"]);
    const d = await call((await import("@/app/api/v1/teams/[teamId]/decisions/[nodeId]/route")).GET, { cookie, params: { teamId: "sp_one", nodeId: "D1" } });
    expect(d.json.node.title).toBe("12월 출시");
    expect(d.json.evidence.map((e: { quote: string }) => e.quote)).toEqual(["출시는 12월", "좋아요"]);
    expect(d.json.history[0].votes).toEqual([{ memberId: "m_ki", name: "기헌", vote: "approve", note: null }]);
    expect((await call((await import("@/app/api/v1/teams/[teamId]/decisions/[nodeId]/route")).GET, { cookie, params: { teamId: "sp_two", nodeId: "D1" } })).status).toBe(404);
    const res = await call((await import("@/app/api/v1/teams/[teamId]/meetings/[meetingId]/result/route")).GET, { cookie, params: { teamId: "sp_one", meetingId: "se_1" } });
    expect(res.json.usage).toEqual({ minutes: 0, modelCostUsd: 0.12, speechCostUsd: 0, totalCostUsd: 0.12 });
    const pv = await call((await import("@/app/api/v1/invites/[token]/route")).GET, { params: { token: "inv_oldtoken123" } });
    expect(pv.json).toMatchObject({ teamName: "첫 팀", valid: true, guestMembers: [{ id: "m_jy", name: "준영" }] });
  });

  it("두 번 옮기면 멈춘다", async () => {
    const { importSqlite } = await import("@/server/migrate-sqlite");
    await expect(importSqlite(SRC, { ingestDir: INGEST, workDir: tmp })).rejects.toThrow(/이미 옮긴 팀/);
  });

  it("Postgres 쪽을 고치면 맞춰 보기가 잡는다", async () => {
    const { verifyImport } = await import("@/server/migrate-sqlite");
    const { getDb, schema } = await import("@/server/db");
    const { eq } = await import("drizzle-orm");
    await getDb().delete(schema.sources).where(eq(schema.sources.text, "새 말"));
    await getDb().update(schema.sources).set({ text: "바뀐 말" }).where(eq(schema.sources.id, 128));
    await getDb().update(schema.commits).set({ changes: [] }).where(eq(schema.commits.id, "c_1"));
    const v = await verifyImport(report.copyPath, report);
    expect(v.ok).toBe(false);
    expect(v.tables.find((t) => t.table === "sources")!.mismatched).toEqual(["128"]);
    expect(v.tables.find((t) => t.table === "commits")!.mismatched).toEqual(["c_1"]);
  });
});
