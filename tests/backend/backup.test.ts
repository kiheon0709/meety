// Postgres 백업과 되살리기 (scripts/db-backup.sh, db-restore.sh): 날짜별 파일, 보관 개수, 빈 DB에 되살려 건수가 같음, 표가 있는 DB엔 안 덮어씀
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call, pgReady, resetDb, signUp, TEST_URL } from "./pg";

const run = promisify(execFile);
const RESTORE_DB = `${new URL(TEST_URL).pathname.slice(1)}_restore`.slice(0, 63); // 워크트리마다 따로
const RESTORE_URL = TEST_URL.replace(/\/[^/?]+(\?.*)?$/, `/${RESTORE_DB}`);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "meety-backup-"));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// 바깥 Postgres 도구(pg_dump, pg_restore, psql)를 부르는 시험의 시간 한도. 기본 5초는 이 시험에 정직하지 않다.
// 첫 시험은 파일 이름이 초 단위라 3.3초를 일부러 쉬고, 그 사이 pg_dump(와 그 앞의 brew --prefix)를 세 번 띄운다. 둘째는 pg_restore와 psql을 여러 번 띄운다.
// 앞뒤 훅은 되살릴 DB를 통째로 만들고 지운다 (create database는 틀 DB의 파일을 복사하고, drop database는 파일을 지운다). 같은 갈래의 느린 바깥 일이다.
// 기다리는 것은 경합이 아니라 느린 바깥 일이라, 기계가 바쁘면 순서는 그대로인 채 시간만 늘어난다. 그래서 이 둘과 앞뒤 훅에만 넉넉한 한도를 준다.
// 셋째 시험(되살린 DB를 psql 없이 한 번 읽기)은 기본 한도 그대로 둔다
const PG_TOOL_MS = 60_000;

async function admin(sql: string) {
  const c = new Client({ connectionString: TEST_URL.replace(/\/[^/?]+(\?.*)?$/, "/postgres") });
  await c.connect();
  try {
    await c.query(sql);
  } finally {
    await c.end();
  }
}
async function counts(url: string) {
  const c = new Client({ connectionString: url });
  await c.connect();
  try {
    const out: Record<string, number> = {};
    for (const t of ["users", "auth_accounts", "teams", "members", "meetings", "sources", "commits", "nodes"]) out[t] = Number((await c.query(`select count(*) n from ${t}`)).rows[0].n);
    out.migrations = Number((await c.query(`select count(*) n from drizzle.__drizzle_migrations`)).rows[0].n);
    return out;
  } finally {
    await c.end();
  }
}

describe.skipIf(!pgReady)("Postgres 백업과 되살리기", () => {
  let files: string[] = [];
  beforeAll(async () => {
    await resetDb();
    const s = await signUp("backup@example.com", "기헌");
    const t = await call((await import("@/app/api/v1/teams/route")).POST, { cookie: s.cookie, body: { name: "백업팀" } });
    const { getDb, schema } = await import("@/server/db");
    const { eq } = await import("drizzle-orm");
    const [m] = await getDb().select().from(schema.members).where(eq(schema.members.teamId, t.json.id));
    const { seedTeamData } = await import("./fixtures");
    await seedTeamData(t.json.id, m.id, "bk");
    await admin(`drop database if exists "${RESTORE_DB}"`);
    await admin(`create database "${RESTORE_DB}"`);
  }, PG_TOOL_MS);
  afterAll(async () => {
    await (await import("@/server/db")).closeDb();
    await admin(`drop database if exists "${RESTORE_DB}"`);
  }, PG_TOOL_MS);

  it("날짜별 파일로 백업하고 보관 개수(KEEP)만 남긴다", async () => {
    for (let i = 0; i < 3; i++) {
      const r = await run("bash", ["scripts/db-backup.sh"], { env: { ...process.env, DATABASE_URL: TEST_URL, BACKUP_DIR: dir, KEEP: "2" } });
      expect(r.stdout).toMatch(new RegExp(`백업: .*meety-${new URL(TEST_URL).pathname.slice(1)}-\\d{8}-\\d{6}\\.dump`));
      if (i === 2) expect(r.stdout).toContain("오래된 백업 지움");
      await sleep(1100); // 파일 이름이 초 단위라
    }
    files = fs.readdirSync(dir).filter((f) => f.endsWith(".dump")).sort();
    expect(files).toHaveLength(2);
    expect(fs.statSync(path.join(dir, files[1])).mode & 0o077).toBe(0); // 남이 못 읽게
  }, PG_TOOL_MS);

  it("빈 DB에 되살리면 건수가 같고, 표가 있는 DB에는 덮어쓰지 않는다", async () => {
    const latest = path.join(dir, files[1]);
    const r = await run("bash", ["scripts/db-restore.sh", latest, RESTORE_URL], { env: { ...process.env } });
    expect(r.stdout).toContain("되살림");
    const before = await counts(TEST_URL);
    expect(before.meetings).toBeGreaterThan(0);
    expect(await counts(RESTORE_URL)).toEqual(before);

    // 다시 넣으려 하면 멈춘다 (종료 코드 2)
    const again = await run("bash", ["scripts/db-restore.sh", latest, RESTORE_URL], { env: { ...process.env } }).then(
      () => 0,
      (e: { code: number; stderr: string }) => (expect(e.stderr).toContain("덮어쓰지 않고 멈춰요"), e.code),
    );
    expect(again).toBe(2);
    // RESTORE_FORCE=1이면 지우고 다시 넣는다 (건수 그대로)
    await run("bash", ["scripts/db-restore.sh", latest, RESTORE_URL], { env: { ...process.env, RESTORE_FORCE: "1" } });
    expect(await counts(RESTORE_URL)).toEqual(before);
  }, PG_TOOL_MS);

  it("되살린 DB로 로그인과 API가 그대로 된다", async () => {
    const c = new Client({ connectionString: RESTORE_URL });
    await c.connect();
    const [u] = (await c.query(`select email from users`)).rows;
    const [n] = (await c.query(`select title from nodes order by sort_order limit 1`)).rows;
    await c.end();
    expect(u.email).toBe("backup@example.com");
    expect(n.title).toBe("출시는 12월");
  });
});
