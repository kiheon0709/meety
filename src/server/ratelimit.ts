// 요청 제한 (팀별, IP별). 회의 시작과 자료 올리기처럼 돈이나 디스크를 쓰는 길에 건다.
// 가입과 로그인은 Better Auth 제한(auth.ts customRules)이 맡는다.
// 셈은 서버 메모리다. 웹 앱을 여러 대로 늘리면 대마다 따로 센다 (deploy-runbook.md 6장).
// 켜기: 운영(NODE_ENV=production)에서 켠다. MEETY_RATE_LIMIT=1/0으로 억지로 켜고 끈다.
import { HttpError } from "./http";

export function rateLimitEnabled(): boolean {
  const f = process.env.MEETY_RATE_LIMIT;
  if (f === "1" || f === "0") return f === "1";
  return process.env.NODE_ENV === "production";
}

// 사용자 IP: 프록시가 붙인 머리(MEETY_IP_HEADERS, 기본 x-forwarded-for, x-real-ip)의 첫 값.
// 프록시 없이 바로 열면 이 머리는 사용자가 꾸밀 수 있다. 운영은 늘 프록시 뒤에 둔다
export function clientIp(headers: Headers): string {
  const names = process.env.MEETY_IP_HEADERS?.split(",").map((s) => s.trim()).filter(Boolean) ?? ["x-forwarded-for", "x-real-ip"];
  for (const n of names) {
    const v = headers.get(n)?.split(",")[0]?.trim();
    if (v) return v;
  }
  return "unknown";
}

// IP 한도 배수 (MEETY_IP_LIMIT_SCALE, 기본 1). 여러 팀이 한 곳(같은 와이파이, 같은 공인 IP)에서 쓰는 베타 시험에서 올린다.
// 가입 한도(auth.ts)에도 같이 곱한다. 팀 한도는 그대로
export function ipLimitScale(): number {
  const n = Number(process.env.MEETY_IP_LIMIT_SCALE);
  return Number.isFinite(n) && n >= 1 ? n : 1;
}

export interface Rule {
  max: number;
  windowMs: number;
}

// 이름마다 팀 한도와 IP 한도
export const RULES = {
  live_start: { team: { max: 6, windowMs: 60_000 }, ip: { max: 10, windowMs: 60_000 } },
  doc_upload: { team: { max: 30, windowMs: 3600_000 }, ip: { max: 60, windowMs: 3600_000 } },
} satisfies Record<string, { team: Rule; ip: Rule }>;

declare global {
  var __meetyRate: Map<string, { n: number; reset: number }> | undefined;
}
const buckets = (globalThis.__meetyRate ??= new Map());

// 넘으면 429 (details.retryAfterS). 팀과 IP를 둘 다 센다
export function hit(name: keyof typeof RULES, teamId: string, headers: Headers, now = Date.now()): void {
  if (!rateLimitEnabled()) return;
  const rule = RULES[name];
  const keys: [string, Rule][] = [
    [`${name}:team:${teamId}`, rule.team],
    [`${name}:ip:${clientIp(headers)}`, { ...rule.ip, max: Math.round(rule.ip.max * ipLimitScale()) }],
  ];
  for (const [key, r] of keys) {
    const b = buckets.get(key);
    if (b && b.reset > now && b.n >= r.max) throw new HttpError("rate_limited", "요청이 너무 잦아요. 조금 뒤에 다시 해 주세요", { retryAfterS: Math.ceil((b.reset - now) / 1000) });
  }
  for (const [key, r] of keys) {
    const b = buckets.get(key);
    if (!b || b.reset <= now) buckets.set(key, { n: 1, reset: now + r.windowMs });
    else b.n++;
  }
  if (buckets.size > 50_000) for (const [k, b] of buckets) if (b.reset <= now) buckets.delete(k);
}

export function resetRateLimitsForTests() {
  buckets.clear();
}
