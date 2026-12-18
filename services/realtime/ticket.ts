// 입장권: Next가 로그인과 팀 권한을 확인한 뒤 서명해 폰에 준다. 작업자는 이것만 믿는다 (설계 8장).
// 꼴: base64url(JSON).base64url(HMAC-SHA256). 비밀은 RT_TICKET_SECRET (Next와 작업자만 앎)
import crypto from "node:crypto";
import type { Role } from "./protocol";

export interface Ticket {
  m: string; // 회의 번호
  k?: string; // 두뇌 회의 열쇠 (HTTP 두뇌 포트가 쓴다)
  r: Role;
  u?: string; // 사용자 (5번 세션 계정)
  t?: string; // 팀(스페이스)
  me?: string; // 이 폰을 쓰는 사람 이름 (사설 받기)
  p?: string[]; // 참석자 (받아쓰기 힌트)
  exp: number; // 만료 (ms)
  n: string; // 한 번만 쓰는 번호
  kind?: "resume"; // 다시 붙기 열쇠 (입장권과 섞이지 않게)
  title?: string;
}

const b64 = (b: Buffer | string) => Buffer.from(b).toString("base64url");

export function signTicket(t: Omit<Ticket, "exp" | "n"> & { exp?: number; n?: string }, secret: string, ttlMs = 60_000): string {
  if (!secret) throw new Error("RT_TICKET_SECRET이 없어요");
  const full: Ticket = { ...t, exp: t.exp ?? Date.now() + ttlMs, n: t.n ?? crypto.randomBytes(9).toString("base64url") };
  const body = b64(JSON.stringify(full));
  return `${body}.${b64(crypto.createHmac("sha256", secret).update(body).digest())}`;
}

// 서명, 만료, 한 번만 쓰기를 본다. used는 작업자 메모리 (만료 지난 건 치운다)
export class TicketBook {
  private used = new Map<string, number>();
  constructor(private secret: string) {}
  verify(s: string | undefined, now = Date.now()): Ticket | null {
    if (!s || !this.secret) return null;
    const [body, sig] = s.split(".");
    if (!body || !sig) return null;
    const want = crypto.createHmac("sha256", this.secret).update(body).digest();
    const got = Buffer.from(sig, "base64url");
    if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return null;
    let t: Ticket;
    try {
      t = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    } catch {
      return null;
    }
    if (typeof t.m !== "string" || typeof t.exp !== "number" || typeof t.n !== "string" || !["host", "member", "viewer"].includes(t.r)) return null;
    if (t.kind === "resume" || t.exp < now || this.used.has(t.n)) return null;
    for (const [n, exp] of this.used) if (exp < now) this.used.delete(n);
    this.used.set(t.n, t.exp);
    return t;
  }
}

// 다시 붙기 열쇠: 입장권 내용을 그대로 담아 오래(기본 12시간) 쓴다. 어느 작업자든 서명만 보고 받는다 (작업자가 죽어도 다른 작업자가 이어받게).
// 한 번만 쓰기는 없다 (망이 바뀔 때마다 다시 쓴다). 역할은 처음 입장권 것 그대로라 보기 전용 폰이 호스트가 될 수 없다
export function signResume(t: Ticket, secret: string, ttlMs = 12 * 3600_000): string {
  return signTicket({ ...t, kind: "resume", exp: Date.now() + ttlMs, n: crypto.randomBytes(9).toString("base64url") }, secret);
}

export function verifyResume(s: string | undefined, secret: string, now = Date.now()): Ticket | null {
  if (!s || !secret) return null;
  const [body, sig] = s.split(".");
  if (!body || !sig) return null;
  const want = crypto.createHmac("sha256", secret).update(body).digest();
  const got = Buffer.from(sig, "base64url");
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return null;
  try {
    const t = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as Ticket;
    return t.kind === "resume" && typeof t.m === "string" && t.exp >= now && ["host", "member", "viewer"].includes(t.r) ? t : null;
  } catch {
    return null;
  }
}
