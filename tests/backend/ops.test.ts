// 배포 준비: /api/health, 구조화 로그(요청 id, 팀 id, 가림)
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { call, pgReady, resetDb, signUp, TEST_URL } from "./pg";

const saved = { ...process.env };
function setEnv(over: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(over)) {
    if (v === undefined) delete process.env[k];
    else (process.env as Record<string, string>)[k] = v;
  }
}
// console.* 한 줄씩 받기
async function capture<T>(fn: () => Promise<T>): Promise<{ out: T; lines: { level: string; [k: string]: unknown }[] }> {
  const lines: { level: string; [k: string]: unknown }[] = [];
  const orig = { log: console.log, warn: console.warn, error: console.error };
  const grab = (...a: unknown[]) => {
    try {
      lines.push(JSON.parse(String(a[0])));
    } catch {
      lines.push({ level: "raw", text: a.map(String).join(" ") });
    }
  };
  console.log = console.warn = console.error = grab;
  try {
    return { out: await fn(), lines };
  } finally {
    Object.assign(console, orig);
  }
}

describe("구조화 로그의 가림", () => {
  it("키, 토큰, 비밀번호, 이메일, 연결 주소의 비밀번호, 웹훅을 가린다", async () => {
    const { maskText, redact } = await import("@/server/log");
    const s = maskText("postgres://admin:hunter2@db:5432/x ki@example.com Bearer abc.def password=pw123 sk-ant-api03-SECRETSECRET https://discord.com/api/webhooks/1/tok");
    for (const bad of ["hunter2", "ki@example.com", "abc.def", "pw123", "SECRETSECRET", "/1/tok"]) expect(s).not.toContain(bad);
    expect(s).toContain("postgres://[가림]@db:5432/x");
    const r = redact({ teamId: "tm_1", apiKey: "k", headers: { cookie: "c", authorization: "a" }, nested: [{ token: "t", ok: "그대로" }] });
    expect(r).toEqual({ teamId: "tm_1", apiKey: "[가림]", headers: { cookie: "[가림]", authorization: "[가림]" }, nested: [{ token: "[가림]", ok: "그대로" }] });
  });
});

describe.skipIf(!pgReady)("배포 준비: health와 요청 로그", () => {
  let voice: http.Server;
  let voiceUrl: string;
  beforeAll(async () => {
    await resetDb();
    voice = http.createServer((req, res) => {
      res.writeHead(req.url === "/status" ? 200 : 404, { "content-type": "application/json" });
      res.end("{}");
    });
    await new Promise<void>((r) => voice.listen(0, "127.0.0.1", r));
    voiceUrl = `ws://127.0.0.1:${(voice.address() as AddressInfo).port}/ws`;
  });
  afterEach(() => setEnv({ MEETY_VOICE_HTTP_URL: undefined, RT_VOICE_URL: saved.RT_VOICE_URL, NEXT_PUBLIC_VOICE_URL: saved.NEXT_PUBLIC_VOICE_URL, MEETY_ACCESS_LOG: saved.MEETY_ACCESS_LOG, DATABASE_URL: TEST_URL, MEETY_STORE: saved.MEETY_STORE }));
  afterAll(async () => {
    voice.close();
    await (await import("@/server/db")).closeDb();
  });

  const health = async () => call((await import("@/app/api/health/route")).GET, { path: "/api/health" });

  it("DB와 음성 서버가 되면 200 ok, 음성 서버 주소가 없으면 voice off", async () => {
    setEnv({ RT_VOICE_URL: voiceUrl, NEXT_PUBLIC_VOICE_URL: undefined, MEETY_STORE: "postgres" });
    const r = await health();
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ status: "ok", store: "postgres", checks: { postgres: "ok", voice: "ok" } });
    setEnv({ RT_VOICE_URL: undefined, NEXT_PUBLIC_VOICE_URL: undefined, MEETY_STORE: undefined });
    const r2 = await health();
    expect(r2.json).toMatchObject({ status: "ok", store: "sqlite", checks: { postgres: "ok", sqlite: "ok", voice: "off" } });
  });

  it("음성 서버가 죽으면 200 degraded, DB가 죽으면 503이고 주소는 안 나간다", async () => {
    setEnv({ MEETY_VOICE_HTTP_URL: "http://127.0.0.1:1", MEETY_STORE: "postgres" });
    const r = await health();
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ status: "degraded", checks: { voice: "down" } });
    const { closeDb } = await import("@/server/db");
    await closeDb();
    setEnv({ DATABASE_URL: "postgres://nobody:topsecretpw@127.0.0.1:1/meety_secret_db" });
    const { out, lines } = await capture(health);
    expect(out.status).toBe(503);
    expect(out.json.checks.postgres).toBe("down");
    expect(JSON.stringify(out.json)).not.toMatch(/topsecretpw|meety_secret_db|127\.0\.0\.1/);
    expect(JSON.stringify(lines)).not.toContain("topsecretpw"); // 서버 로그에도 비밀번호는 없다
    await closeDb();
  });

  it("요청마다 x-request-id, 접근 로그 한 줄(요청 id, 팀 id, 상태, 시간), 500 로그는 가려서", async () => {
    setEnv({ MEETY_ACCESS_LOG: "1" });
    const s = await signUp("ops@example.com", "운영");
    const t = await call((await import("@/app/api/v1/teams/route")).POST, { cookie: s.cookie, body: { name: "운영팀" } });
    const teamId: string = t.json.id;
    const { GET } = await import("@/app/api/v1/teams/[teamId]/members/route");
    const req = new Request(`http://localhost:3205/api/v1/teams/${teamId}/members`, { headers: { cookie: s.cookie, "x-request-id": "req-abcdef12" } });
    const { out: res, lines } = await capture(() => GET(req, { params: Promise.resolve({ teamId }) }));
    expect(res.headers.get("x-request-id")).toBe("req-abcdef12");
    expect(lines).toEqual([expect.objectContaining({ level: "info", msg: "요청", requestId: "req-abcdef12", teamId, method: "GET", path: `/api/v1/teams/${teamId}/members`, status: 200 })]);
    expect(typeof lines[0].ms).toBe("number");
    expect(JSON.stringify(lines)).not.toContain("session_token");

    // 이상한 요청 id는 새로 만든다
    const { out: r2 } = await capture(() => GET(new Request(req.url, { headers: { cookie: s.cookie, "x-request-id": "bad id\n" } }), { params: Promise.resolve({ teamId }) }));
    expect(r2.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);

    // 처리 못 한 오류: 응답은 일반 문구, 로그는 error 한 줄 + 접근 로그, 비밀은 가림
    const { route } = await import("@/server/http");
    const leaky = route<{ teamId: string }>(async () => {
      throw new Error("insert failed: postgres://admin:hunter2@db/meety ki@example.com");
    });
    const { out: r3, lines: l3 } = await capture(() => leaky(new Request("http://localhost:3205/api/v1/teams/tm_x/y", { headers: { "x-request-id": "req-err00001" } }), { params: Promise.resolve({ teamId: "tm_x" }) }));
    expect(r3.status).toBe(500);
    const err = l3.find((l) => l.level === "error")!;
    expect(err).toMatchObject({ msg: "처리 못 한 오류", requestId: "req-err00001", teamId: "tm_x" });
    expect(JSON.stringify(l3)).not.toMatch(/hunter2|ki@example\.com/);
    expect(l3.find((l) => l.msg === "요청")).toMatchObject({ level: "warn", status: 500 });

    // 초대 토큰처럼 긴 길 조각은 로그에서 가린다
    const { logPath } = await import("@/server/http");
    expect(logPath("http://x/api/v1/invites/AbCdEfGhIjKlMnOpQrStUvWxYz0123456789?x=1")).toBe("/api/v1/invites/[가림]");
  });
});
