// 모델 호출 실패를 회의가 어떻게 버틸지 정할 수 있게 나눈다. 회사와 상관없이 status·이름·말로 읽는다.
import Anthropic from "@anthropic-ai/sdk";
import type { z } from "zod";

export type FailKind = "no_key" | "auth" | "rate_limit" | "overloaded" | "timeout" | "network" | "bad_output" | "other";

export class NoKeyError extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = "NoKeyError";
  }
}

// retryAfterMs는 429일 때 서버가 알려 준 값
export function classifyError(e: unknown): { kind: FailKind; retryAfterMs?: number } {
  if (e instanceof NoKeyError) return { kind: "no_key" };
  const err = e as { status?: number; name?: string; headers?: { get?: (k: string) => string | null } | Record<string, string> };
  const header = (k: string) => {
    const h = err?.headers;
    if (!h) return null;
    return typeof (h as { get?: unknown }).get === "function" ? (h as { get: (k: string) => string | null }).get(k) : ((h as Record<string, string>)[k] ?? null);
  };
  const status = err?.status;
  if (e instanceof Anthropic.APIConnectionTimeoutError || err?.name === "APIConnectionTimeoutError" || /timed? ?out/i.test(String((e as Error)?.message ?? ""))) return { kind: "timeout" };
  if (e instanceof Anthropic.APIConnectionError || err?.name === "APIConnectionError") return { kind: "network" };
  if (status === 401 || status === 403) return { kind: "auth" };
  if (status === 429) {
    const ra = Number(header("retry-after"));
    return { kind: "rate_limit", retryAfterMs: Number.isFinite(ra) && ra > 0 ? ra * 1000 : undefined };
  }
  if (status === 529 || status === 503 || (typeof status === "number" && status >= 500)) return { kind: "overloaded" };
  if (/구조화 출력|JSON|max_tokens/.test(String((e as Error)?.message ?? ""))) return { kind: "bad_output" };
  return { kind: "other" };
}

// 글 속 첫 JSON 객체를 꺼낸다 (```json 울타리나 앞뒤 말이 붙어도)
export function parseJsonText<T extends z.ZodType>(text: string, schema: T): z.infer<T> {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error(`JSON이 없음: ${text.slice(0, 80)}`);
  // 줄바꿈 같은 제어 문자는 JSON 문자열 안에서 깨진다 → 빈칸으로 (문자열 밖이면 원래 빈칸이라 그대로 같다)
  const raw = text.slice(start, end + 1).replace(/[\u0000-\u001f]+/g, " ");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    // watch가 conflict 묶음의 여는 괄호를 빼고 펴서 쓰는 꼴 {"conflict":false,"node_ids":[…],…,"against":""},"agreement":… 을 한 번 고쳐 읽는다
    // (11/10 11차: 역할 후보 지시문을 넣으면 DeepSeek이 389번 중 15번 이렇게 써서, 깨질 때마다 Haiku로 다시 보내 1초쯤 늦었다 — 라우팅 6ebd4c1)
    const fixed = raw.replace(/^\{\s*"conflict"\s*:\s*(true|false)\s*,/, '{"conflict":{"found":$1,');
    try {
      if (fixed === raw) throw e;
      parsed = JSON.parse(fixed);
    } catch {
      throw new Error(`${e instanceof Error ? e.message : String(e)} — 받은 글: ${text.slice(0, 300)}`);
    }
  }
  const r = schema.safeParse(parsed);
  if (!r.success) throw new Error(`JSON 모양이 다름: ${r.error.message.slice(0, 200)}`);
  return r.data;
}
