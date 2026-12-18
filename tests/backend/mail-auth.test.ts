// 메일 어댑터(가짜 판)로 비밀번호 재설정과 초대 메일, Resend 요청 꼴(네트워크 없이), 구글 로그인 켜짐(가짜 값)
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { authCall, call, cookieFrom, pgReady, resetDb, signUp } from "./pg";

const saved = { ...process.env };
function setEnv(over: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(over)) {
    if (v === undefined) delete process.env[k];
    else (process.env as Record<string, string>)[k] = v;
  }
}
const KEYS = ["MEETY_MAIL_PROVIDER", "RESEND_API_KEY", "MEETY_MAIL_FROM", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"];

describe.skipIf(!pgReady)("메일과 구글 로그인 자리", () => {
  beforeAll(resetDb);
  afterEach(async () => {
    setEnv(Object.fromEntries(KEYS.map((k) => [k, saved[k]])));
    const { mailOutbox, setMailSenderForTest } = await import("@/server/mail");
    mailOutbox().length = 0;
    setMailSenderForTest(null);
    (await import("@/server/auth")).resetAuthForTests();
    vi.restoreAllMocks();
  });
  afterAll(async () => (await import("@/server/db")).closeDb());

  it("비밀번호 재설정: 가짜 우편함에 링크가 오고, 그 토큰으로 바꾸면 새 비밀번호로만 들어간다. 로그에는 주소와 토큰이 없다", async () => {
    setEnv({ MEETY_MAIL_PROVIDER: undefined, RESEND_API_KEY: undefined });
    await signUp("reset@example.com", "재설정", "old-password-1");
    const { mailOutbox } = await import("@/server/mail");
    const logs: string[] = [];
    const orig = console.log;
    console.log = (...a: unknown[]) => void logs.push(a.map(String).join(" "));
    let r: Response;
    try {
      r = await authCall("/request-password-reset", { email: "reset@example.com", redirectTo: "/reset-password" });
    } finally {
      console.log = orig;
    }
    expect(r.status).toBe(200);
    expect(mailOutbox()).toHaveLength(1);
    const m = mailOutbox()[0];
    expect(m).toMatchObject({ kind: "password_reset", to: "reset@example.com", subject: "미티 비밀번호 다시 정하기" });
    const link = /https?:\/\/\S+\/api\/auth\/reset-password\/([A-Za-z0-9_-]+)\S*/.exec(m.text);
    expect(link).not.toBeNull();
    const token = link![1];
    expect(logs.join("\n")).not.toContain("reset@example.com");
    expect(logs.join("\n")).not.toContain(token);

    const done = await authCall("/reset-password", { newPassword: "new-password-2", token });
    expect(done.status).toBe(200);
    expect((await authCall("/sign-in/email", { email: "reset@example.com", password: "old-password-1" })).status).toBe(401);
    expect((await authCall("/sign-in/email", { email: "reset@example.com", password: "new-password-2" })).status).toBe(200);
    // 같은 토큰은 다시 못 쓴다
    expect((await authCall("/reset-password", { newPassword: "again-password-3", token })).status).not.toBe(200);
  });

  it("없는 이메일로 재설정을 요청해도 같은 답이고 메일은 안 간다 (가입 여부를 알리지 않음)", async () => {
    const { mailOutbox } = await import("@/server/mail");
    const r = await authCall("/request-password-reset", { email: "nobody@example.com", redirectTo: "/reset-password" });
    expect(r.status).toBe(200);
    expect(mailOutbox()).toHaveLength(0);
  });

  it("공급자 키가 있어야 화면에 재설정이 켜지고, Resend로 이 꼴의 요청을 보낸다 (네트워크 없이)", async () => {
    const providers = async () => (await call((await import("@/app/api/v1/auth/providers/route")).GET)).json;
    expect(await providers()).toMatchObject({ passwordReset: false });
    setEnv({ MEETY_MAIL_PROVIDER: "resend", RESEND_API_KEY: "re_test_fake", MEETY_MAIL_FROM: "미티 <no-reply@meety.example>" });
    expect(await providers()).toMatchObject({ passwordReset: true });

    const seen: { url: string; init: RequestInit }[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      seen.push({ url: String(url), init: init! });
      return new Response("{}", { status: seen.length === 1 ? 200 : 500 });
    });
    const { sendMail } = await import("@/server/mail");
    await sendMail({ kind: "invite", to: "a@example.com", subject: "제목", text: "본문" });
    expect(seen[0].url).toBe("https://api.resend.com/emails");
    expect((seen[0].init.headers as Record<string, string>).authorization).toBe("Bearer re_test_fake");
    expect(JSON.parse(String(seen[0].init.body))).toEqual({ from: "미티 <no-reply@meety.example>", to: ["a@example.com"], subject: "제목", text: "본문" });
    await expect(sendMail({ kind: "invite", to: "a@example.com", subject: "제목", text: "본문" })).rejects.toThrow("500");
  });

  it("이메일을 적은 초대는 메일로도 가고, 메일이 실패해도 초대는 만들어진다", async () => {
    const s = await signUp("inviter@example.com", "기헌");
    const t = await call((await import("@/app/api/v1/teams/route")).POST, { cookie: s.cookie, body: { name: "초대메일팀" } });
    const inv = (await import("@/app/api/v1/teams/[teamId]/invites/route")).POST;
    const { mailOutbox, setMailSenderForTest } = await import("@/server/mail");
    const r = await call(inv, { cookie: s.cookie, params: { teamId: t.json.id }, body: { email: "Friend@Example.com" } });
    expect(r.status).toBe(201);
    expect(mailOutbox()).toEqual([expect.objectContaining({ kind: "invite", to: "friend@example.com", subject: "초대메일팀 팀에서 미티로 초대했어요" })]);
    expect(mailOutbox()[0].text).toContain(r.json.url);
    // 이메일 없는 초대는 메일 없음
    await call(inv, { cookie: s.cookie, params: { teamId: t.json.id }, body: {} });
    expect(mailOutbox()).toHaveLength(1);
    // 보내기가 실패해도 201
    setMailSenderForTest(async () => {
      throw new Error("메일 서버 죽음");
    });
    const warn = console.warn;
    console.warn = () => undefined;
    try {
      expect((await call(inv, { cookie: s.cookie, params: { teamId: t.json.id }, body: { email: "x@example.com" } })).status).toBe(201);
    } finally {
      console.warn = warn;
    }
  });

  it("구글 로그인: 키가 없으면 꺼져 있고, 키를 넣으면 켜져 구글 인가 주소를 준다 (가짜 값, 구글에 안 붙음)", async () => {
    setEnv({ GOOGLE_CLIENT_ID: undefined, GOOGLE_CLIENT_SECRET: undefined });
    (await import("@/server/auth")).resetAuthForTests();
    const providers = async () => (await call((await import("@/app/api/v1/auth/providers/route")).GET)).json;
    expect((await providers()).google).toBe(false);
    expect((await authCall("/sign-in/social", { provider: "google", callbackURL: "/t" })).status).not.toBe(200);

    setEnv({ GOOGLE_CLIENT_ID: "fake-client-id.apps.googleusercontent.com", GOOGLE_CLIENT_SECRET: "fake-secret" });
    (await import("@/server/auth")).resetAuthForTests();
    expect((await providers()).google).toBe(true);
    const r = await authCall("/sign-in/social", { provider: "google", callbackURL: "/t" });
    expect(r.status).toBe(200);
    const j = (await r.json()) as { url: string; redirect: boolean };
    const u = new URL(j.url);
    expect(u.host).toBe("accounts.google.com");
    expect(u.searchParams.get("client_id")).toBe("fake-client-id.apps.googleusercontent.com");
    expect(u.searchParams.get("redirect_uri")).toBe(`${process.env.BETTER_AUTH_URL}/api/auth/callback/google`);
    expect(cookieFrom(r)).toMatch(/state|pkce/i); // 되돌아올 때 맞춰 볼 상태 쿠키
  });
});
