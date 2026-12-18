import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { authCall, cookieFrom, pgReady, resetDb, signUp } from "./pg";

describe.skipIf(!pgReady)("인증 (Better Auth + Postgres)", () => {
  beforeAll(resetDb);
  afterAll(async () => (await import("@/server/db")).closeDb());

  it("가입하면 바로 로그인되고 쿠키 이름은 meety.session_token", async () => {
    const r = await authCall("/sign-up/email", { email: "Kiheon@Example.com", password: "password123", name: "기헌" });
    expect(r.status).toBe(200);
    const setCookie = r.headers.getSetCookie().join("\n");
    expect(setCookie).toContain("meety.session_token=");
    expect(setCookie.toLowerCase()).toContain("httponly");
    const j = (await r.json()) as { user: { email: string; name: string } };
    expect(j.user.email).toBe("kiheon@example.com");
    const s = await authCall("/get-session", undefined, cookieFrom(r));
    const sj = (await s.json()) as { user: { name: string } };
    expect(sj.user.name).toBe("기헌");
  });

  it("같은 이메일로 두 번 가입하면 422", async () => {
    const r = await authCall("/sign-up/email", { email: "kiheon@example.com", password: "password123", name: "또" });
    expect(r.status).toBe(422);
  });

  it("짧은 비밀번호는 거절", async () => {
    const r = await authCall("/sign-up/email", { email: "short@example.com", password: "1234567", name: "짧음" });
    expect(r.status).toBe(400);
  });

  it("로그인, 틀린 비밀번호, 로그아웃", async () => {
    const bad = await authCall("/sign-in/email", { email: "kiheon@example.com", password: "wrong-password" });
    expect(bad.status).toBe(401);
    const ok = await authCall("/sign-in/email", { email: "kiheon@example.com", password: "password123" });
    expect(ok.status).toBe(200);
    const cookie = cookieFrom(ok);
    const { getSessionUser } = await import("@/server/auth");
    expect((await getSessionUser(new Headers({ cookie })))?.email).toBe("kiheon@example.com");
    const out = await authCall("/sign-out", {}, cookie);
    expect(out.status).toBe(200);
    expect(await getSessionUser(new Headers({ cookie }))).toBeNull();
  });

  it("쿠키 없거나 꾸민 토큰이면 null", async () => {
    const { getSessionUser } = await import("@/server/auth");
    expect(await getSessionUser(new Headers())).toBeNull();
    expect(await getSessionUser(new Headers({ cookie: "meety.session_token=forged.token" }))).toBeNull();
  });

  it("비밀번호 재설정 요청은 가입 여부와 상관없이 같은 답", async () => {
    const a = await authCall("/request-password-reset", { email: "kiheon@example.com", redirectTo: "http://localhost:3205/reset" });
    const b = await authCall("/request-password-reset", { email: "nobody@example.com", redirectTo: "http://localhost:3205/reset" });
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(await a.json()).toEqual(await b.json());
  });

  it("구글 키가 없으면 구글 로그인은 꺼져 있다", async () => {
    const r = await authCall("/sign-in/social", { provider: "google", callbackURL: "/" });
    expect(r.status).toBe(404);
  });

  it("옛 SQLite 비밀번호 해시(legacy:)로도 로그인된다", async () => {
    const { hashPassword } = await import("@/lib/auth");
    const { getDb, schema } = await import("@/server/db");
    const { LEGACY_PREFIX } = await import("@/server/auth");
    const db = getDb();
    const now = new Date();
    await db.insert(schema.users).values({ id: "u_legacy", name: "옛사람", email: "old@example.com", emailVerified: false, createdAt: now, updatedAt: now });
    await db.insert(schema.authAccounts).values({ id: "acc_legacy", accountId: "u_legacy", providerId: "credential", userId: "u_legacy", password: LEGACY_PREFIX + hashPassword("oldpass123"), createdAt: now, updatedAt: now });
    expect((await authCall("/sign-in/email", { email: "old@example.com", password: "oldpass123" })).status).toBe(200);
    expect((await authCall("/sign-in/email", { email: "old@example.com", password: "nope-nope" })).status).toBe(401);
  });

  it("signUp 도우미", async () => {
    const s = await signUp("helper@example.com");
    expect(s.cookie).toContain("meety.session_token=");
  });
});
