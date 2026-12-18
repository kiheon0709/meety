// 시험용 Postgres DB 이름을 워크트리마다 나눈다. 세션 여럿이 같은 DB를 동시에 비우고 채우면 서로 시험을 깬다 (11/10 통합 시험).
// 이름: <기본 이름>_<워크트리 폴더 이름> (예: meety_backend_test_backend_d544a0). 없으면 만든다.
// 환경변수로 주소를 주면 그대로 쓴다.
import path from "node:path";
import { Client } from "pg";

export function worktreeSlug(cwd = process.cwd()): string {
  return path
    .basename(cwd)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 30);
}

export function testDbUrl(base: string, fromEnv?: string): string {
  if (fromEnv) return fromEnv;
  const name = `${base}_${worktreeSlug()}`.slice(0, 63);
  return `postgres://localhost:5432/${name}`;
}

// DB가 없으면 만든다. Postgres가 안 떠 있으면 false
export async function ensureDb(url: string): Promise<boolean> {
  const name = new URL(url).pathname.slice(1);
  const admin = new Client({ connectionString: url.replace(/\/[^/?]+(\?.*)?$/, "/postgres$1"), connectionTimeoutMillis: 1500 });
  try {
    await admin.connect();
    const r = await admin.query("select 1 from pg_database where datname = $1", [name]);
    if (!r.rowCount) await admin.query(`create database "${name.replace(/"/g, "")}"`).catch((e: { code?: string }) => {
      if (e.code !== "42P04") throw e; // 같은 순간 다른 쪽이 만들었으면 괜찮다
    });
    return true;
  } catch {
    return false;
  } finally {
    await admin.end().catch(() => {});
  }
}
