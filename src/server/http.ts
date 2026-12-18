// /api/v1 라우트 공통: 에러 꼴, JSON 응답, 요청 검사. 에러 꼴은 api-contract.ts의 ApiError.
import { NextResponse } from "next/server";
import { z } from "zod";
import type { ErrorCode, QuotaDetails } from "./api-contract";
import { log, requestId } from "./log";

const STATUS: Record<ErrorCode, number> = {
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  validation: 400,
  conflict: 409,
  quota_exceeded: 402,
  rate_limited: 429,
  payload_too_large: 413,
  internal: 500,
  upstream: 502,
  unavailable: 503,
};

export class HttpError extends Error {
  constructor(
    public code: ErrorCode,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
  get status() {
    return STATUS[this.code];
  }
}

export class QuotaError extends HttpError {
  constructor(message: string, details: QuotaDetails) {
    super("quota_exceeded", message, details);
  }
}

export const notFound = (what = "찾는 것") => new HttpError("not_found", `${what}을(를) 찾지 못했어요`);

const NO_STORE = { "Cache-Control": "no-store" };

export function json(data: unknown, status = 200): NextResponse {
  return NextResponse.json(data, { status, headers: NO_STORE });
}
export function noContent(): NextResponse {
  return new NextResponse(null, { status: 204, headers: NO_STORE });
}

// 로그에 같이 남길 것 (요청 id, 팀 id, 길)
export interface ReqInfo {
  requestId?: string;
  teamId?: string;
  method?: string;
  path?: string;
}

export function errorResponse(e: unknown, info: ReqInfo = {}): NextResponse {
  if (e instanceof HttpError) {
    const body = { error: { code: e.code, message: e.message, ...(e.details !== undefined ? { details: e.details } : {}) } };
    return NextResponse.json(body, { status: e.status, headers: NO_STORE });
  }
  // 속 내용(SQL, 주소)은 로그에만, 그것도 키와 비밀번호는 가려서 (log.ts)
  log("error", "처리 못 한 오류", { ...info, err: e });
  return NextResponse.json({ error: { code: "internal", message: "서버에서 문제가 생겼어요" } }, { status: 500, headers: NO_STORE });
}

// 쓰기 요청(GET, HEAD 밖)의 Origin이 있으면 우리 주소여야 한다 (CSRF 한 겹 더. 쿠키는 SameSite=Lax라 이미 막힘)
export function trustedOrigins(): string[] {
  const base = process.env.BETTER_AUTH_URL ?? process.env.APP_URL ?? "http://localhost:3205";
  const extra = process.env.BETTER_AUTH_TRUSTED_ORIGINS?.split(",").map((s) => s.trim()).filter(Boolean) ?? [];
  return [base, ...extra].map((u) => {
    try {
      return new URL(u).origin;
    } catch {
      return u;
    }
  });
}
function checkOrigin(req: Request) {
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return;
  const origin = req.headers.get("origin");
  if (origin && !trustedOrigins().includes(origin)) throw new HttpError("forbidden", "허용하지 않은 출처에서 온 요청이에요");
}

// 접근 로그: 운영과 개발에서 켜고, 시험에서는 끈다. MEETY_ACCESS_LOG=1/0으로 억지로
function accessLogOn(): boolean {
  const f = process.env.MEETY_ACCESS_LOG;
  if (f === "1" || f === "0") return f === "1";
  return process.env.NODE_ENV !== "test";
}

// 로그에 남길 길: 질의 문자열은 빼고, 긴 조각(초대 토큰 같은 것)은 가린다
export function logPath(url: string): string {
  try {
    return new URL(url).pathname
      .split("/")
      .map((seg) => (seg.length >= 32 ? "[가림]" : seg))
      .join("/");
  } catch {
    return "?";
  }
}

type Ctx<P> = { params: Promise<P> };
// 라우트 함수를 감싸 HttpError를 에러 꼴로 바꾼다. 요청마다 x-request-id를 붙이고 한 줄 로그를 남긴다
export function route<P = Record<string, string>>(fn: (req: Request, params: P) => Promise<Response>) {
  return async (req: Request, ctx: Ctx<P>): Promise<Response> => {
    const t0 = Date.now();
    const info: ReqInfo = { requestId: requestId(req), method: req.method, path: logPath(req.url) };
    let res: Response;
    try {
      checkOrigin(req);
      const params = await ctx.params;
      const teamId = (params as Record<string, unknown> | undefined)?.teamId;
      if (typeof teamId === "string") info.teamId = teamId;
      res = await fn(req, params);
    } catch (e) {
      res = errorResponse(e, info);
    }
    res.headers.set("x-request-id", info.requestId!);
    if (accessLogOn()) log(res.status >= 500 ? "warn" : "info", "요청", { ...info, status: res.status, ms: Date.now() - t0 });
    return res;
  };
}

export async function body<T>(req: Request, schema: z.ZodType<T>): Promise<T> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    throw new HttpError("validation", "요청 몸통이 JSON이 아니에요");
  }
  const r = schema.safeParse(raw);
  if (!r.success) throw new HttpError("validation", "요청 칸을 확인해 주세요", r.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })));
  return r.data;
}

export function query(req: Request): URLSearchParams {
  return new URL(req.url).searchParams;
}

export function limitParam(q: URLSearchParams, def: number, max: number): number {
  const n = Number(q.get("limit") ?? def);
  if (!Number.isFinite(n) || n < 1) return def;
  return Math.min(Math.floor(n), max);
}

export const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);
