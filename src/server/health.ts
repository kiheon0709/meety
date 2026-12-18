// 살아 있나 보기 (/api/health). 앞단(로드 밸런서, 배포 도구)이 몇 초마다 부른다.
// DB가 안 되면 503, 음성 서버만 안 되면 200에 degraded. 응답에는 오류 내용이나 주소를 넣지 않는다.
import { sql } from "drizzle-orm";
import { getDb } from "./db";
import { log } from "./log";
import { storeKind } from "./store";

type Check = "ok" | "down" | "off";

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error(`${ms}ms 안에 답 없음`)), ms).unref?.())]);
}

// 음성 서버 HTTP 주소: MEETY_VOICE_HTTP_URL, 없으면 작업자나 화면이 쓰는 ws 주소에서 (ws://x/ws → http://x)
export function voiceHttpBase(): string | null {
  const raw = process.env.MEETY_VOICE_HTTP_URL || process.env.RT_VOICE_URL || process.env.NEXT_PUBLIC_VOICE_URL;
  if (!raw) return null;
  return raw.replace(/^ws/, "http").replace(/\/ws\/?$/, "").replace(/\/$/, "");
}

export interface Health {
  status: "ok" | "degraded" | "down";
  store: "sqlite" | "postgres";
  checks: { postgres: Check; sqlite?: Check; voice: Check };
  uptimeS: number;
  version: string | null;
}

export async function health(): Promise<{ httpStatus: number; body: Health }> {
  const checks: Health["checks"] = { postgres: "down", voice: "off" };
  try {
    await withTimeout(getDb().execute(sql`select 1`), 2000);
    checks.postgres = "ok";
  } catch (e) {
    log("warn", "health: postgres", { err: e });
  }
  const store = storeKind();
  if (store === "sqlite") {
    try {
      const { getDb: getSqlite } = await import("../lib/db");
      getSqlite().prepare("select 1").get();
      checks.sqlite = "ok";
    } catch (e) {
      checks.sqlite = "down";
      log("warn", "health: sqlite", { err: e });
    }
  }
  const voice = voiceHttpBase();
  if (voice) {
    try {
      const r = await fetch(`${voice}/status`, { signal: AbortSignal.timeout(2000) });
      checks.voice = r.ok ? "ok" : "down";
    } catch {
      checks.voice = "down";
    }
  }
  const dbDown = checks.postgres !== "ok" || checks.sqlite === "down";
  const status: Health["status"] = dbDown ? "down" : checks.voice === "down" ? "degraded" : "ok";
  return { httpStatus: dbDown ? 503 : 200, body: { status, store, checks, uptimeS: Math.round(process.uptime()), version: process.env.MEETY_VERSION ?? null } };
}
