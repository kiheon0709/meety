// 로그인 (Better Auth). 이메일과 비밀번호, 세션은 httpOnly 쿠키 meety.session_token.
// 라우트: src/app/api/auth/[...all]/route.ts. 설명: docs/plan/api-contract.md 1장.
import { scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { verifyPassword as defaultVerify } from "better-auth/crypto";
import { ipLimitScale } from "./ratelimit";
import { nextCookies } from "better-auth/next-js";
import { getDb, schema } from "./db";
import { mailProvider, sendMail } from "./mail";

const scrypt = promisify(scryptCb) as (pw: string, salt: string, len: number) => Promise<Buffer>;

// 옛 SQLite 계정의 비밀번호 해시. node scrypt 기본값(N=16384, r=8)이라 Better Auth(r=16)와 다르다.
// 옮기기 스크립트가 앞에 "legacy:"를 붙여 넣는다. 로그인은 되고, 비밀번호를 바꾸면 Better Auth 꼴로 바뀐다.
export const LEGACY_PREFIX = "legacy:";
export async function verifyLegacyPassword(stored: string, password: string): Promise<boolean> {
  const [salt, hash] = stored.slice(LEGACY_PREFIX.length).split(":");
  if (!salt || !hash) return false;
  const a = await scrypt(password, salt, 64);
  const b = Buffer.from(hash, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

export function googleEnabled(): boolean {
  return !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
}

// 비밀번호 재설정 메일: src/server/mail.ts. 공급자(Resend) 키가 있을 때만 화면에 "비밀번호 찾기"를 켠다.
// 요청은 늘 같은 답을 주고(가입 여부를 알리지 않음), 키가 없으면 메일은 로그로만 (개발에서 MEETY_DEV_RESET_LOG=1이면 링크도 서버 로그에).
export function passwordResetMailEnabled(): boolean {
  return mailProvider() !== "log";
}

const csvEnv = (k: string) => process.env[k]?.split(",").map((x) => x.trim()).filter(Boolean) || undefined;

// 로그인 시도 제한: 운영(NODE_ENV=production)에서 켠다. MEETY_AUTH_RATE_LIMIT=1/0으로 억지로 켜고 끌 수 있다.
// Better Auth 기본값도 운영에서 켜지만, 그 판단을 모듈을 처음 읽을 때 한 번만 해서 여기서 분명히 정한다.
export function authRateLimitEnabled(): boolean {
  const f = process.env.MEETY_AUTH_RATE_LIMIT;
  if (f === "1" || f === "0") return f === "1";
  return process.env.NODE_ENV === "production";
}

function createAuth() {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret && process.env.NODE_ENV === "production") throw new Error("BETTER_AUTH_SECRET가 없어요 (배포에선 꼭 필요)");
  return betterAuth({
    appName: "미티",
    baseURL: process.env.BETTER_AUTH_URL ?? process.env.APP_URL ?? "http://localhost:3205",
    secret: secret ?? "dev-only-secret-change-me-dev-only-secret",
    trustedOrigins: process.env.BETTER_AUTH_TRUSTED_ORIGINS?.split(",").map((s) => s.trim()).filter(Boolean),
    database: drizzleAdapter(getDb(), {
      provider: "pg",
      schema: { user: schema.users, session: schema.authSessions, account: schema.authAccounts, verification: schema.authVerifications },
    }),
    emailAndPassword: {
      enabled: true,
      autoSignIn: true,
      minPasswordLength: 8,
      maxPasswordLength: 128,
      password: {
        verify: async ({ hash, password }) => (hash.startsWith(LEGACY_PREFIX) ? verifyLegacyPassword(hash, password) : defaultVerify({ hash, password })),
      },
      sendResetPassword: async ({ user, url }) => {
        if (process.env.MEETY_DEV_RESET_LOG === "1" && process.env.NODE_ENV !== "production") console.info(`[개발] 비밀번호 재설정 링크: ${url}`);
        await sendMail({
          kind: "password_reset",
          to: user.email,
          subject: "미티 비밀번호 다시 정하기",
          text: `${user.name}님, 아래 링크에서 미티 비밀번호를 새로 정해 주세요. 1시간 동안만 쓸 수 있어요.\n\n${url}\n\n직접 요청하지 않았다면 이 메일은 무시해 주세요. 비밀번호는 그대로예요.`,
        });
      },
      resetPasswordTokenExpiresIn: 3600,
    },
    socialProviders: googleEnabled() ? { google: { clientId: process.env.GOOGLE_CLIENT_ID!, clientSecret: process.env.GOOGLE_CLIENT_SECRET! } } : {},
    session: { expiresIn: 60 * 60 * 24 * 30, updateAge: 60 * 60 * 24 },
    advanced: {
      cookiePrefix: "meety",
      // 다른 출처에서 온 쿠키 실린 요청을 막는다 (CSRF). Better Auth는 NODE_ENV=test면 기본으로 끄므로 늘 켜 둔다
      disableOriginCheck: false,
      // 프록시 뒤에서 돌 때 진짜 사용자 IP를 읽을 머리와 믿을 프록시 (로그인 시도 제한이 IP마다 걸리게)
      ipAddress: {
        ipAddressHeaders: csvEnv("MEETY_IP_HEADERS"),
        trustedProxies: csvEnv("MEETY_TRUSTED_PROXIES"),
      },
    },
    // 로그인은 Better Auth 기본(같은 IP 10초에 3번). 가입은 거기에 더해 같은 IP 한 시간에 20번까지 (계정 찍어 내기 막기)
    // MEETY_IP_LIMIT_SCALE: 한 곳에서 여러 팀이 가입하는 베타 시험에서 가입 한도를 곱으로 올린다 (ratelimit.ts)
    rateLimit: { enabled: authRateLimitEnabled(), customRules: { "/sign-up/email": { window: 3600, max: Math.round(20 * ipLimitScale()) } } },
    plugins: [nextCookies()],
  });
}

export type Auth = ReturnType<typeof createAuth>;

declare global {
  var __meetyAuth: Auth | undefined;
}

export function getAuth(): Auth {
  globalThis.__meetyAuth ??= createAuth();
  return globalThis.__meetyAuth;
}

// 시험에서 DATABASE_URL을 바꿨을 때 다시 만들게
export function resetAuthForTests(): void {
  globalThis.__meetyAuth = undefined;
}

export interface SessionUser {
  id: string;
  email: string;
  name: string;
}

// 요청 헤더(쿠키)로 지금 사용자. 로그인 안 했으면 null.
// 라우트에서는 req.headers를, 서버 컴포넌트에서는 (await headers())를 넘긴다.
export async function getSessionUser(headers: Headers): Promise<SessionUser | null> {
  const s = await getAuth().api.getSession({ headers });
  if (!s) return null;
  return { id: s.user.id, email: s.user.email, name: s.user.name };
}
