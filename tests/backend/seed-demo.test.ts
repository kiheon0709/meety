import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { authCall, call, cookieFrom, pgReady, resetDb } from "./pg";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "meety-seed-"));
const FILE = path.join(tmp, "s", "demo-accounts.json");

describe.skipIf(!pgReady)("데모 계정 시드", () => {
  beforeAll(async () => {
    await resetDb();
    const { getDb, schema } = await import("@/server/db");
    await getDb().insert(schema.teams).values({ id: "sp_demo", name: "데모" });
    await getDb().insert(schema.members).values([
      { id: "m_1", teamId: "sp_demo", name: "기헌", role: "owner" },
      { id: "m_2", teamId: "sp_demo", name: "준영", role: "member" },
    ]);
  });
  afterAll(async () => {
    await (await import("@/server/db")).closeDb();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const login = async (role: string) => {
    const a = (JSON.parse(fs.readFileSync(FILE, "utf8")) as { accounts: { role: string; email: string; password: string }[] }).accounts.find((x) => x.role === role)!;
    return authCall("/sign-in/email", { email: a.email, password: a.password });
  };

  it("계정 셋을 만들고 멤버 자리에 붙인다. 비밀번호는 파일에만 (600)", async () => {
    const { seedDemo } = await import("@/server/seed-demo");
    const r = await seedDemo({ teamId: "sp_demo", secretsFile: FILE });
    expect(r.accounts.map((a) => a.role)).toEqual(["owner", "member", "outsider"]);
    expect(JSON.stringify(r)).not.toContain("password");
    expect(fs.statSync(FILE).mode & 0o777).toBe(0o600);
    const o = await login("owner");
    expect(o.status).toBe(200);
    const me = await call((await import("@/app/api/v1/me/route")).GET, { cookie: cookieFrom(o) });
    expect(me.json.teams).toMatchObject([{ id: "sp_demo", myRole: "owner", myMemberId: "m_1" }]);
    const m = await call((await import("@/app/api/v1/me/route")).GET, { cookie: cookieFrom(await login("member")) });
    expect(m.json.teams).toMatchObject([{ id: "sp_demo", myRole: "member", myMemberId: "m_2" }]);
    const out = await call((await import("@/app/api/v1/me/route")).GET, { cookie: cookieFrom(await login("outsider")) });
    expect(out.json.teams).toHaveLength(1);
    expect(out.json.teams[0].id).not.toBe("sp_demo");
    // 다른 팀 계정은 데모 팀이 안 보인다
    expect((await call((await import("@/app/api/v1/teams/[teamId]/route")).GET, { cookie: cookieFrom(await login("outsider")), params: { teamId: "sp_demo" } })).status).toBe(404);
  });

  it("다시 돌려도 같은 비밀번호로 로그인되고 팀이 늘지 않는다", async () => {
    const { seedDemo } = await import("@/server/seed-demo");
    await seedDemo({ teamId: "sp_demo", secretsFile: FILE });
    expect((await login("owner")).status).toBe(200);
    const { getDb, schema } = await import("@/server/db");
    expect(await getDb().select().from(schema.teams)).toHaveLength(2);
  });

  it("비밀 파일을 잃으면 새 비밀번호로 다시 맞춘다", async () => {
    fs.renameSync(FILE, `${FILE}.old`);
    const { seedDemo } = await import("@/server/seed-demo");
    await seedDemo({ teamId: "sp_demo", secretsFile: FILE });
    expect((await login("owner")).status).toBe(200);
  });

  it("데모 팀이 없으면 멈춘다", async () => {
    const { seedDemo } = await import("@/server/seed-demo");
    await expect(seedDemo({ teamId: "sp_none", secretsFile: FILE })).rejects.toThrow(/데모 팀/);
  });
});
