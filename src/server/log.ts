// 구조화 로그: 한 줄에 JSON 하나 (t, level, msg, 그 밖의 칸). 요청 id와 팀 id를 같이 남긴다.
// 키, 토큰, 비밀번호, 쿠키, 웹훅, 이메일, 연결 주소의 비밀번호는 가린다. 로그 모으는 곳(클라우드 로그)에 그대로 보내도 되게.
import { randomUUID } from "node:crypto";

export type Level = "info" | "warn" | "error";

const SECRET_KEY = /pass|secret|token|api[-_]?key|authorization|cookie|webhook|credential|embedding/i;
const MASK = "[가림]";

// 글 속 비밀 꼴: 이메일, 연결 주소의 user:pw@, Bearer 토큰, 흔한 API 키 꼴, key=값
export function maskText(s: string): string {
  return s
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/:@]+:[^\s/@]+@/gi, `$1${MASK}@`)
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, MASK)
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/g, `Bearer ${MASK}`)
    .replace(/\b(sk|pk|rk)-[A-Za-z0-9_-]{8,}/g, MASK)
    .replace(/\b(sk-ant|sk-or)-[A-Za-z0-9_-]+/g, MASK)
    .replace(/\b(password|passwd|pw|secret|token|api[_-]?key)\s*[=:]\s*[^\s,;&]+/gi, `$1=${MASK}`)
    .replace(/discord(app)?\.com\/api\/webhooks\/\S+/gi, `discord.com/api/webhooks/${MASK}`);
}

export function redact(v: unknown, depth = 0): unknown {
  if (depth > 6) return "[깊음]";
  if (typeof v === "string") return maskText(v);
  if (v instanceof Error) return { name: v.name, message: maskText(v.message), ...(v.stack ? { stack: maskText(v.stack).split("\n").slice(0, 8).join("\n") } : {}) };
  if (Array.isArray(v)) return v.slice(0, 50).map((x) => redact(x, depth + 1));
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) out[k] = SECRET_KEY.test(k) ? MASK : redact(x, depth + 1);
    return out;
  }
  return v;
}

export function log(level: Level, msg: string, fields: Record<string, unknown> = {}): void {
  const line = JSON.stringify({ t: new Date().toISOString(), level, msg: maskText(msg), ...(redact(fields) as Record<string, unknown>) });
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

// 요청 id: 앞단(프록시)이 준 x-request-id가 괜찮은 꼴이면 그대로, 아니면 새로
export function requestId(req: Request): string {
  const given = req.headers.get("x-request-id");
  return given && /^[A-Za-z0-9._-]{8,64}$/.test(given) ? given : randomUUID();
}

// 베타 판(MEETY_EPHEMERAL=1)에서는 오류 문구를 로그에 안 남기고 이름만 남긴다.
// 모델 답을 읽다 난 오류(JSON.parse 등)는 문구에 답 앞부분, 곧 받아쓴 글이나 자료 글이 섞일 수 있어서
export function errForLog(e: unknown): unknown {
  if (process.env.MEETY_EPHEMERAL !== "1") return e;
  return e instanceof Error ? `${e.name}${(e as { code?: unknown }).code ? ` (${String((e as { code?: unknown }).code)})` : ""}` : typeof e;
}
