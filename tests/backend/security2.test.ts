// 보안 점검 둘째: 요청 제한(가입, 회의 시작, 자료 올리기), 실시간 입장권 권한, 응답 보안 머리, 이미지에 키 안 넣기
import fs from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { call, pgReady, resetDb, signUp } from "./pg";

const saved = { ...process.env };
function setEnv(over: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(over)) {
    if (v === undefined) delete process.env[k];
    else (process.env as Record<string, string>)[k] = v;
  }
}
const restore = (keys: string[]) => setEnv(Object.fromEntries(keys.map((k) => [k, saved[k]])));

describe("응답 보안 머리와 이미지", () => {
  afterEach(() => restore(["NODE_ENV", "MEETY_CSP_EXTRA"]));

  it("운영 짓기에는 CSP, HSTS, nosniff, 틀 막기가 모든 길에 붙고, 개발에는 안 붙는다", async () => {
    setEnv({ NODE_ENV: "production", MEETY_CSP_EXTRA: "ws://localhost:8765" });
    const { default: cfg } = await import("../../next.config");
    const rules = await cfg.headers!();
    expect(rules).toHaveLength(1);
    expect(rules[0].source).toBe("/:path*");
    const h = Object.fromEntries(rules[0].headers.map((x) => [x.key, x.value]));
    expect(h["Content-Security-Policy"]).toContain("frame-ancestors 'none'");
    expect(h["Content-Security-Policy"]).toContain("object-src 'none'");
    // 마이크 AudioWorklet은 blob: 모듈이라 script-src에 blob:이 있어야 회의 중 마이크가 열린다 (11/10 리허설에서 막혔던 것)
    expect(h["Content-Security-Policy"]).toMatch(/script-src [^;]*blob:/);
    expect(h["Content-Security-Policy"]).toContain("connect-src 'self' https: wss: ws://localhost:8765");
    expect(h["Strict-Transport-Security"]).toMatch(/^max-age=\d+/);
    expect(h["X-Content-Type-Options"]).toBe("nosniff");
    expect(h["X-Frame-Options"]).toBe("DENY");
    expect(cfg.poweredByHeader).toBe(false);
    setEnv({ NODE_ENV: "development" });
    expect(await cfg.headers!()).toEqual([]);
  });

  it(".dockerignore가 키 파일(.env.local 등)과 데이터를 이미지 짓기에서 뺀다", () => {
    const lines = fs.readFileSync(".dockerignore", "utf8").split("\n").map((l) => l.trim());
    for (const want of [".env*", "data", ".git", ".claude", "*.pem", "*.key"]) expect(lines).toContain(want);
  });
});

describe.skipIf(!pgReady)("요청 제한과 입장권 권한", () => {
  beforeAll(resetDb);
  afterEach(async () => {
    restore(["NODE_ENV", "MEETY_RATE_LIMIT", "MEETY_AUTH_RATE_LIMIT", "MEETY_STORE", "RT_TICKET_SECRET", "RT_PUBLIC_URL", "MEETY_IP_HEADERS"]);
    (await import("@/server/ratelimit")).resetRateLimitsForTests();
    (await import("@/server/auth")).resetAuthForTests();
  });
  afterAll(async () => (await import("@/server/db")).closeDb());

  it("팀마다, IP마다 따로 센다: 회의 시작 6번/분(팀), 10번/분(IP). 넘으면 429와 다시 할 수 있는 초", async () => {
    setEnv({ MEETY_RATE_LIMIT: "1" });
    const { hit } = await import("@/server/ratelimit");
    const ip = (a: string) => new Headers({ "x-forwarded-for": `${a}, 10.0.0.1` });
    for (let i = 0; i < 6; i++) hit("live_start", "tm_a", ip("1.1.1.1"), 1000);
    let err: unknown;
    try {
      hit("live_start", "tm_a", ip("2.2.2.2"), 1000); // 다른 IP라도 같은 팀이면 막힘
    } catch (e) {
      err = e;
    }
    expect(err).toMatchObject({ code: "rate_limited", details: { retryAfterS: 60 } });
    // 다른 팀이면 IP 한도(10)까지 된다: 1.1.1.1은 이미 6번 썼다
    for (let i = 0; i < 4; i++) hit("live_start", "tm_b", ip("1.1.1.1"), 1000);
    expect(() => hit("live_start", "tm_c", ip("1.1.1.1"), 1000)).toThrow();
    // 1분 지나면 다시
    expect(() => hit("live_start", "tm_a", ip("1.1.1.1"), 61_001)).not.toThrow();
    // 꺼져 있으면 안 센다 (개발, 시험)
    setEnv({ MEETY_RATE_LIMIT: "0" });
    for (let i = 0; i < 50; i++) hit("live_start", "tm_z", ip("3.3.3.3"));
  });

  it("자료 올리기: 같은 팀 한 시간에 30번 넘으면 라우트가 429", async () => {
    setEnv({ MEETY_RATE_LIMIT: "1" });
    const s = await signUp("rate-doc@example.com", "자료");
    const t = await call((await import("@/app/api/v1/teams/route")).POST, { cookie: s.cookie, body: { name: "자료팀" } });
    const { POST } = await import("@/app/api/v1/teams/[teamId]/docs/route");
    const codes: number[] = [];
    for (let i = 0; i < 31; i++) codes.push((await call(POST, { cookie: s.cookie, params: { teamId: t.json.id }, body: new FormData() })).status);
    expect(codes.slice(0, 30).every((c) => c === 400)).toBe(true); // 파일이 없어서 400, 그래도 센다
    expect(codes[30]).toBe(429);
  });

  it("가입: 같은 IP 한 시간에 20번까지 (Better Auth 제한), 21번째는 429", async () => {
    setEnv({ MEETY_AUTH_RATE_LIMIT: "1" });
    (await import("@/server/auth")).resetAuthForTests();
    const { getAuth } = await import("@/server/auth");
    const base = process.env.BETTER_AUTH_URL!;
    const signup = (i: number) =>
      getAuth().handler(
        new Request(`${base}/api/auth/sign-up/email`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: base, "x-forwarded-for": "198.51.100.77" },
          body: JSON.stringify({ email: `bulk${i}@example.com`, password: "password123", name: `b${i}` }),
        }),
      );
    const codes: number[] = [];
    for (let i = 0; i < 21; i++) codes.push((await signup(i)).status);
    expect(codes.slice(0, 20)).toEqual(Array(20).fill(200));
    expect(codes[20]).toBe(429);
  });

  it("실시간 입장권(postgres): 로그인과 그 회의 팀 멤버만. 남의 회의 id는 404, 로그인 안 하면 401", async () => {
    setEnv({ MEETY_STORE: "postgres", RT_TICKET_SECRET: "ticket-secret-test", RT_PUBLIC_URL: "wss://rt.example.com" });
    const owner = await signUp("rt-owner@example.com", "기헌");
    const other = await signUp("rt-other@example.com", "남");
    const t = await call((await import("@/app/api/v1/teams/route")).POST, { cookie: owner.cookie, body: { name: "입장팀" } });
    const mt = await call((await import("@/app/api/v1/teams/[teamId]/meetings/route")).POST, { cookie: owner.cookie, params: { teamId: t.json.id }, body: { title: "입장 회의" } });
    const { POST } = await import("@/app/api/live/[meetingId]/rt-ticket/route");
    const ticket = (cookie: string | undefined, meetingId: string) => call(POST, { cookie, params: { meetingId }, body: {}, path: `/api/live/${meetingId}/rt-ticket` });
    expect((await ticket(undefined, mt.json.id)).status).toBe(401);
    expect((await ticket(other.cookie, mt.json.id)).status).toBe(404);
    expect((await ticket(owner.cookie, "mt_nope")).status).toBe(404);
    const ok = await ticket(owner.cookie, mt.json.id);
    expect(ok.status).toBe(200);
    const { TicketBook } = await import("../../services/realtime/ticket");
    const book = new TicketBook("ticket-secret-test");
    expect(book.verify(ok.json.ticket)).toMatchObject({ m: mt.json.id, t: t.json.id, title: "입장 회의" });
    expect(book.verify(ok.json.ticket)).toBeNull(); // 같은 작업자에서 두 번은 안 된다

    // 누구 폰인지(me)는 로그인한 멤버 이름. 몸통에 다른 사람 이름을 넣어도 그 사람 사설을 받을 수 없다
    const inv = await call((await import("@/app/api/v1/teams/[teamId]/invites/route")).POST, { cookie: owner.cookie, params: { teamId: t.json.id }, body: {} });
    const jy = await signUp("rt-jy@example.com", "준영");
    await call((await import("@/app/api/v1/invites/[token]/accept/route")).POST, { cookie: jy.cookie, params: { token: inv.json.token }, body: { name: "준영" } });
    // 아직 시작 안 한 회의(planned)에는 멤버, 보기 입장권이 안 나온다 (진행 중일 때 몸통 me를 무시하는지는 join-pg 시험이 실제 작업자로 본다)
    const early = await call(POST, { cookie: jy.cookie, params: { meetingId: mt.json.id }, body: { viewer: true, me: "기헌" }, path: `/api/live/${mt.json.id}/rt-ticket` });
    expect(early.status).toBe(409);
    const { getDb, schema } = await import("@/server/db");
    const { eq } = await import("drizzle-orm");
    await getDb().update(schema.meetings).set({ status: "live" }).where(eq(schema.meetings.id, mt.json.id));
    const spoof = await call(POST, { cookie: jy.cookie, params: { meetingId: mt.json.id }, body: { viewer: true, me: "기헌" }, path: `/api/live/${mt.json.id}/rt-ticket` });
    expect(spoof.status).toBe(200);
    expect(book.verify(spoof.json.ticket)).toMatchObject({ r: "viewer", me: "준영" });
  });
});
