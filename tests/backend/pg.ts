// 백엔드 시험용 Postgres. TEST_DATABASE_URL(기본 meety_backend_test_<워크트리>)을 비우고 마이그레이션을 다시 건다.
// 워크트리마다 DB가 따로라 세션 여럿이 동시에 돌려도 서로 안 밟는다 (tests/test-db.ts). 없으면 만든다.
// Postgres가 안 떠 있으면 pgReady가 false이고 시험은 건너뛴다 (기존 npm test를 깨지 않게).
import { Client } from "pg";
import { ensureDb, testDbUrl } from "../test-db";
import { waitForPg, type PgWaitOpts } from "./pg-wait";

export const TEST_URL = testDbUrl("meety_backend_test", process.env.TEST_DATABASE_URL);
process.env.DATABASE_URL = TEST_URL;
process.env.BETTER_AUTH_SECRET ??= "test-secret-test-secret-test-secret-0123";
process.env.BETTER_AUTH_URL ??= "http://localhost:3205";

// 한 번 못 붙었다고 바로 건너뛰지 않는다: 물러나며 10초 안팎까지 다시 해 본다 (tests/backend/pg-wait.ts). 안 떠 있으면(연결 거절 두 번) 바로 그만둔다
export async function pgAvailable(url = TEST_URL, opts: PgWaitOpts = {}): Promise<boolean> {
  const r = await waitForPg(url, { ensure: ensureDb, ...opts });
  if (!r.ok) console.warn(`[backend 시험] Postgres(${url})에 못 붙어서 건너뜀 (시도 ${r.attempts}번, ${r.ms}ms, ${r.code ?? "?"}: ${r.message ?? ""})`);
  else if (r.attempts > 1) console.warn(`[backend 시험] Postgres(${url})에 ${r.attempts}번째 시도에 붙음 (${r.ms}ms)`);
  return r.ok;
}

export const pgReady = await pgAvailable();

export async function resetDb(): Promise<void> {
  const { closeDb, getDb } = await import("@/server/db");
  const { runMigrations } = await import("@/server/db/migrate");
  const { resetAuthForTests } = await import("@/server/auth");
  await closeDb();
  resetAuthForTests();
  const c = new Client({ connectionString: TEST_URL });
  await c.connect();
  await c.query("drop schema if exists drizzle cascade; drop schema public cascade; create schema public;");
  await c.end();
  await runMigrations(getDb());
}

// Better Auth 핸들러를 바로 부른다 (Next 서버 없이)
export async function authCall(path: string, body?: unknown, cookie?: string): Promise<Response> {
  const { getAuth } = await import("@/server/auth");
  const headers = new Headers({ "content-type": "application/json", origin: "http://localhost:3205" });
  if (cookie) headers.set("cookie", cookie);
  return getAuth().handler(
    new Request(`http://localhost:3205/api/auth${path}`, { method: body === undefined ? "GET" : "POST", headers, body: body === undefined ? undefined : JSON.stringify(body) }),
  );
}

// set-cookie에서 "이름=값; 이름=값" 쿠키 헤더로
export function cookieFrom(res: Response): string {
  return res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
}

export async function signUp(email: string, name = email.split("@")[0], password = "password123"): Promise<{ cookie: string; userId: string }> {
  const r = await authCall("/sign-up/email", { email, password, name });
  if (r.status !== 200) throw new Error(`가입 실패 ${r.status} ${await r.text()}`);
  const j = (await r.json()) as { user: { id: string } };
  return { cookie: cookieFrom(r), userId: j.user.id };
}

type Handler = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
// 응답 몸통은 JSON.parse 결과 그대로 (시험이 칸을 바로 읽게)
type Json = ReturnType<typeof JSON.parse>;
// 라우트 함수를 바로 부른다. 몸통이 FormData면 multipart로
export async function call(
  handler: unknown,
  opts: { method?: string; path?: string; cookie?: string; body?: unknown; params?: Record<string, string> } = {},
): Promise<{ status: number; json: Json }> {
  const headers = new Headers();
  if (opts.cookie) headers.set("cookie", opts.cookie);
  let body: BodyInit | undefined;
  if (opts.body instanceof FormData) body = opts.body;
  else if (opts.body !== undefined) {
    headers.set("content-type", "application/json");
    body = JSON.stringify(opts.body);
  }
  const req = new Request(`http://localhost:3205${opts.path ?? "/api/v1/x"}`, { method: opts.method ?? (body ? "POST" : "GET"), headers, body });
  const res = await (handler as Handler)(req, { params: Promise.resolve(opts.params ?? {}) });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}
