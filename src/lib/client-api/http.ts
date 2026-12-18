// 실제 API 부르기의 공통 부분. 응답이 실패면 계약의 에러 꼴({ error: { code, message, details } })을 ApiFail로 바꾼다.
import type { ApiError, ErrorCode, QuotaDetails } from "./contract";
import { teamLimitLine } from "@/lib/live/time-limit";

// 기본은 목업. NEXT_PUBLIC_API=real 이면 실제 /api/v1, /api/auth를 부른다.
export const API_MODE: "mock" | "real" = process.env.NEXT_PUBLIC_API === "real" ? "real" : "mock";

export class ApiFail extends Error {
  constructor(
    public status: number,
    public code: ErrorCode | "network" | string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
  get quota(): QuotaDetails | null {
    return this.code === "quota_exceeded" ? (this.details as QuotaDetails) : null;
  }
  // 429면 몇 초 뒤에 다시 할 수 있는지
  get retryAfterS(): number | null {
    const s = (this.details as { retryAfterS?: unknown } | undefined)?.retryAfterS;
    return this.status === 429 && typeof s === "number" ? s : null;
  }
}

// 429(요청 제한)와 402(한도) 문구는 모든 화면에서 같은 꼴이다
export function rateText(retryAfterS: number | null): string {
  if (!retryAfterS) return "요청이 너무 잦아요. 잠시 뒤 다시 해 주세요.";
  return retryAfterS >= 90 ? `요청이 너무 잦아요. ${Math.ceil(retryAfterS / 60)}분 뒤에 다시 해 주세요.` : `요청이 너무 잦아요. ${retryAfterS}초 뒤에 다시 해 주세요.`;
}

// 화면에 보일 실패 한 줄. ApiFail이면 그 문구(402, 429는 정한 꼴), 아니면 대신 쓸 말
export function failText(e: unknown, fallback = "잠시 뒤 다시 해 주세요."): string {
  if (e instanceof ApiFail || e instanceof NotFound) return e.message;
  return fallback;
}

export class NotFound extends Error {
  constructor(what: string) {
    super(`${what}을(를) 찾지 못했어요`);
  }
}

// 401(로그인 안 됨)일 때 할 일은 부르는 쪽(브라우저, 서버)이 다르다
export type Fetcher = (path: string, init?: RequestInit) => Promise<Response>;
export type OnUnauthorized = () => never | void;

export async function parse<T>(res: Response, what: string, onUnauthorized: OnUnauthorized): Promise<T> {
  if (res.ok) return (res.status === 204 ? undefined : await res.json()) as T;
  let body: Partial<ApiError> & { code?: string; message?: string } = {};
  try {
    body = await res.json();
  } catch {
    // 몸통 없는 실패
  }
  const code = body.error?.code ?? body.code ?? (res.status === 404 ? "not_found" : "internal");
  const message = body.error?.message ?? body.message ?? FALLBACK[res.status] ?? "잠시 뒤 다시 해 주세요";
  if (res.status === 401) onUnauthorized();
  if (res.status === 404) throw new NotFound(what);
  const fail = new ApiFail(res.status, code, message, body.error?.details);
  // 402, 429는 서버 문구 대신 화면마다 같은 꼴로
  if (fail.quota) throw new ApiFail(res.status, code, quotaText(fail.quota), fail.details);
  if (res.status === 429) throw new ApiFail(res.status, code, rateText(fail.retryAfterS), fail.details);
  throw fail;
}

const FALLBACK: Record<number, string> = {
  401: "다시 로그인해 주세요",
  402: "이번 달 사용 한도에 닿았어요",
  403: "팀장만 할 수 있어요",
  409: "지금은 할 수 없어요",
  413: "파일이 너무 커요 (10MB까지)",
  429: "잠시 뒤 다시 해 주세요",
  502: "연결한 서비스가 답하지 않았어요. 잠시 뒤 다시 해 주세요",
  503: "지금은 이 기능을 쓸 수 없어요",
};

// 한도에 닿았을 때 보여 줄 한 줄
export function quotaText(q: QuotaDetails): string {
  if (q.kind === "meeting_count") return `베타는 팀마다 회의를 ${q.limit}번까지 열 수 있어요. 이미 다 썼어요.`;
  if (q.kind === "team_minutes") return `베타 시간을 다 썼어요. ${teamLimitLine(q.limit)}.`;
  const what = q.kind === "meeting_minutes" ? "이번 달 회의 시간" : q.kind === "model_cost" ? "이번 달 사용 금액" : "이 회의의 사용 금액";
  const when = q.resetsAt ? ` ${new Date(q.resetsAt).getMonth() + 1}월 1일에 다시 열려요.` : "";
  return `${what} 한도에 닿았어요.${when} 팀장은 설정의 사용량에서 한도를 바꿀 수 있어요.`;
}
