// Postgres 연결 하나 (pg Pool). DATABASE_URL로 정한다. 개발 서버 다시 불러오기에도 풀이 하나만 생기게 globalThis에 둔다.
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

export type Db = NodePgDatabase<typeof schema>;

declare global {
  var __meetyPg: { pool: Pool; db: Db; url: string } | undefined;
}

export function databaseUrl(): string {
  return process.env.DATABASE_URL ?? "postgres://localhost:5432/meety_backend";
}

export function getDb(): Db {
  const url = databaseUrl();
  if (globalThis.__meetyPg?.url === url) return globalThis.__meetyPg.db;
  const pool = new Pool({ connectionString: url, max: Number(process.env.PG_POOL_MAX ?? 10) });
  const db = drizzle(pool, { schema });
  globalThis.__meetyPg = { pool, db, url };
  return db;
}

export async function closeDb(): Promise<void> {
  const g = globalThis.__meetyPg;
  globalThis.__meetyPg = undefined;
  await g?.pool.end();
}

export { schema };
