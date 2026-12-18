// 백엔드 보안 점검: 로그인 시도 제한(운영 모드), 세션 쿠키 설정, 500 응답 속 내용, 초대 토큰과 웹훅 저장 꼴
import { createHash } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { call, pgReady, resetDb, signUp, TEST_URL } from "./pg";

const saved = { ...process.env };
function setEnv(over: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(over)) {
    if (v === undefined) delete process.env[k];
    else (process.env as Record<string, string>)[k] = v;
  }
}

async function authReq(path: string, body: unknown, extra: Record<string, string> = {}) {
  const { getAuth } = await import("@/server/auth");
  const base = process.env.BETTER_AUTH_URL!;
  return getAuth().handler(new Request(`${base}/api/auth${path}`, { method: "POST", headers: { "content-type": "application/json", origin: base, ...extra }, body: JSON.stringify(body) }));
}

describe.skipIf(!pgReady)("백엔드 보안 점검", () => {
  beforeAll(resetDb);
  afterEach(async () => {
    setEnv({ NODE_ENV: saved.NODE_ENV, BETTER_AUTH_URL: saved.BETTER_AUTH_URL, MEETY_AUTH_RATE_LIMIT: saved.MEETY_AUTH_RATE_LIMIT, DATABASE_URL: TEST_URL, MEETY_TRUSTED_PROXIES: undefined });
    (await import("@/server/auth")).resetAuthForTests();
  });
  afterAll(async () => (await import("@/server/db")).closeDb());

  it("로그인 시도 제한: 운영 모드에서 켜지고 개발, 시험에서는 꺼진다", async () => {
    const { authRateLimitEnabled } = await import("@/server/auth");
    setEnv({ NODE_ENV: "production", MEETY_AUTH_RATE_LIMIT: undefined });
    expect(authRateLimitEnabled()).toBe(true);
    setEnv({ NODE_ENV: "development" });
    expect(authRateLimitEnabled()).toBe(false);
    setEnv({ NODE_ENV: "production", MEETY_AUTH_RATE_LIMIT: "0" });
    expect(authRateLimitEnabled()).toBe(false);
    setEnv({ NODE_ENV: "test", MEETY_AUTH_RATE_LIMIT: "1" });
    expect(authRateLimitEnabled()).toBe(true);
  });

  it("운영 모드: 같은 IP에서 10초에 로그인 4번째는 429, 다른 IP는 따로 센다", async () => {
    await signUp("rl@example.com", "제한");
    const { resetAuthForTests } = await import("@/server/auth");
    setEnv({ NODE_ENV: "production", MEETY_AUTH_RATE_LIMIT: undefined });
    resetAuthForTests();
    const ip = { "x-forwarded-for": "203.0.113.7" };
    const codes: number[] = [];
    for (let i = 0; i < 4; i++) codes.push((await authReq("/sign-in/email", { email: "rl@example.com", password: "wrong-password" }, ip)).status);
    expect(codes.slice(0, 3)).toEqual([401, 401, 401]);
    const blocked = await authReq("/sign-in/email", { email: "rl@example.com", password: "password123" }, ip);
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("x-retry-after"))).toBeGreaterThan(0);
    // 맞는 비밀번호라도 막힌 동안은 안 됨, 다른 IP는 됨
    expect((await authReq("/sign-in/email", { email: "rl@example.com", password: "password123" }, { "x-forwarded-for": "198.51.100.9" })).status).toBe(200);
  });

  it("세션 쿠키: https 운영이면 __Secure- 앞이름, Secure, HttpOnly, SameSite=Lax, 30일", async () => {
    const { resetAuthForTests } = await import("@/server/auth");
    setEnv({ NODE_ENV: "production", BETTER_AUTH_URL: "https://meety.example.com", MEETY_AUTH_RATE_LIMIT: "0" });
    resetAuthForTests();
    const r = await authReq("/sign-up/email", { email: "cookie@example.com", password: "password123", name: "쿠키" });
    expect(r.status).toBe(200);
    const c = r.headers.getSetCookie().find((x) => x.includes("session_token="))!;
    expect(c.startsWith("__Secure-meety.session_token=")).toBe(true);
    const flags = c.toLowerCase();
    expect(flags).toContain("secure");
    expect(flags).toContain("httponly");
    expect(flags).toContain("samesite=lax");
    expect(flags).toContain("path=/");
    expect(flags).toContain(`max-age=${60 * 60 * 24 * 30}`);
    // 쿠키 값은 서명된 토큰. DB의 세션 토큰과 같지 않다 (서명 부분이 더 붙음)
    const value = decodeURIComponent(c.split(";")[0].split("=")[1]);
    expect(value.split(".").length).toBeGreaterThanOrEqual(2);
  });

  it("세션 쿠키: 개발(http)에서는 Secure 없이 meety.session_token, 그래도 HttpOnly", async () => {
    const r = await authReq("/sign-up/email", { email: "dev-cookie@example.com", password: "password123", name: "개발" });
    const c = r.headers.getSetCookie().find((x) => x.includes("session_token="))!;
    expect(c.startsWith("meety.session_token=")).toBe(true);
    expect(c.toLowerCase()).toContain("httponly");
  });

  it("다른 출처에서 온 로그인 요청은 거절 (CSRF)", async () => {
    const { getAuth } = await import("@/server/auth");
    const r = await getAuth().handler(
      new Request(`${process.env.BETTER_AUTH_URL}/api/auth/sign-in/email`, { method: "POST", headers: { "content-type": "application/json", origin: "https://evil.example.com", cookie: "meety.session_token=x" }, body: JSON.stringify({ email: "rl@example.com", password: "password123" }) }),
    );
    expect(r.status).toBe(403);
  });

  it("/api/v1 쓰기 요청도 다른 출처면 403, 우리 출처나 출처 없음(서버끼리)은 통과", async () => {
    const s = await signUp("origin@example.com", "출처");
    const teams = (await import("@/app/api/v1/teams/route")).POST;
    const mk = (origin?: string) =>
      teams(
        new Request("http://localhost:3205/api/v1/teams", { method: "POST", headers: { "content-type": "application/json", cookie: s.cookie, ...(origin ? { origin } : {}) }, body: JSON.stringify({ name: "출처팀" }) }),
        { params: Promise.resolve({}) },
      );
    const bad = await mk("https://evil.example.com");
    expect(bad.status).toBe(403);
    expect((await bad.json()).error.code).toBe("forbidden");
    expect((await mk("http://localhost:3205")).status).toBe(201);
    expect((await mk()).status).toBe(201);
    // 읽기는 출처를 보지 않는다
    const me = await (await import("@/app/api/v1/me/route")).GET(new Request("http://localhost:3205/api/v1/me", { headers: { cookie: s.cookie, origin: "https://evil.example.com" } }), { params: Promise.resolve({}) });
    expect(me.status).toBe(200);
  });

  it("500 응답에 속 내용(SQL, 주소, 키)이 섞이지 않는다", async () => {
    const { route } = await import("@/server/http");
    const leaky = route(async () => {
      throw new Error("relation users: password=hunter2 postgres://admin:secret@db.internal:5432/meety SELECT * FROM users");
    });
    const errs: unknown[] = [];
    const orig = console.error;
    console.error = (...a: unknown[]) => errs.push(a);
    try {
      const r = await call(leaky);
      expect(r.status).toBe(500);
      expect(r.json).toEqual({ error: { code: "internal", message: "서버에서 문제가 생겼어요" } });
    } finally {
      console.error = orig;
    }
    expect(errs.length).toBe(1); // 속 내용은 서버 로그에만
  });

  it("DB가 죽어도 500 일반 문구만 (연결 주소가 안 나감)", async () => {
    const s = await signUp("dbdown@example.com", "디비");
    const { closeDb } = await import("@/server/db");
    const { resetAuthForTests } = await import("@/server/auth");
    await closeDb();
    setEnv({ DATABASE_URL: "postgres://nobody:topsecretpw@127.0.0.1:1/meety_secret_db" });
    resetAuthForTests();
    const orig = console.error;
    console.error = () => undefined;
    try {
      const r = await call((await import("@/app/api/v1/me/route")).GET, { cookie: s.cookie });
      expect(r.status).toBe(500);
      const text = JSON.stringify(r.json);
      for (const bad of ["topsecretpw", "meety_secret_db", "127.0.0.1", "ECONNREFUSED"]) expect(text).not.toContain(bad);
    } finally {
      console.error = orig;
      await closeDb();
    }
  });

  it("초대 토큰은 SHA-256 해시만 저장한다", async () => {
    const s = await signUp("inv@example.com", "초대");
    const t = await call((await import("@/app/api/v1/teams/route")).POST, { cookie: s.cookie, body: { name: "초대팀" } });
    const r = await call((await import("@/app/api/v1/teams/[teamId]/invites/route")).POST, { cookie: s.cookie, params: { teamId: t.json.id }, body: {} });
    const token: string = r.json.token;
    expect(token.length).toBeGreaterThanOrEqual(32);
    const { getDb } = await import("@/server/db");
    const { sql } = await import("drizzle-orm");
    const rows = (await getDb().execute(sql`select * from invites`)).rows;
    expect(JSON.stringify(rows)).not.toContain(token);
    expect(rows[0].token_hash).toBe(createHash("sha256").update(token).digest("hex"));
    // 목록 응답에도 토큰이 없다
    const list = await call((await import("@/app/api/v1/teams/[teamId]/invites/route")).GET, { cookie: s.cookie, params: { teamId: t.json.id } });
    expect(JSON.stringify(list.json)).not.toContain(token);
  });

  it("디스코드 웹훅은 암호화해서 두고 응답에 안 나간다", async () => {
    const s = await signUp("hook@example.com", "웹훅");
    const t = await call((await import("@/app/api/v1/teams/route")).POST, { cookie: s.cookie, body: { name: "웹훅팀" } });
    const url = "https://discord.com/api/webhooks/123456/very-secret-token";
    const r = await call((await import("@/app/api/v1/teams/[teamId]/route")).PATCH, { method: "PATCH", cookie: s.cookie, params: { teamId: t.json.id }, body: { discordWebhook: url } });
    expect(r.json.settings.discordWebhookSet).toBe(true);
    expect(JSON.stringify(r.json)).not.toContain("very-secret-token");
    const { getDb, schema } = await import("@/server/db");
    const { eq } = await import("drizzle-orm");
    const [row] = await getDb().select().from(schema.teams).where(eq(schema.teams.id, t.json.id));
    expect(row.discordWebhook).not.toContain("very-secret-token");
    const { open } = await import("@/lib/integrations/crypto");
    const { webhookAad } = await import("@/server/teams");
    expect(open(row.discordWebhook!, webhookAad(t.json.id))).toBe(url);
    // 다른 팀 행에 옮겨 붙이면 안 풀린다
    expect(() => open(row.discordWebhook!, webhookAad("tm_other"))).toThrow();
  });

  it("비밀번호는 평문으로 저장되지 않는다", async () => {
    await signUp("pw@example.com", "비번", "PlainPassw0rd!");
    const { getDb } = await import("@/server/db");
    const { sql } = await import("drizzle-orm");
    const all = JSON.stringify((await getDb().execute(sql`select * from auth_accounts`)).rows) + JSON.stringify((await getDb().execute(sql`select * from users`)).rows);
    expect(all).not.toContain("PlainPassw0rd!");
  });
});
