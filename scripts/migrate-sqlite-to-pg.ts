// SQLite → Postgres 옮기기
//   npm run db:import-sqlite -- --sqlite <SQLite 파일> [--ingest-dir <data/ingest>] [--work-dir <임시 폴더>]
// 대상은 DATABASE_URL. 마이그레이션을 먼저 건다. 원본 SQLite는 읽기만 하고, 임시 복사본을 올려서 읽는다.
import path from "node:path";
import { closeDb, databaseUrl, getDb } from "../src/server/db";
import { runMigrations } from "../src/server/db/migrate";
import { importSqlite, verifyImport } from "../src/server/migrate-sqlite";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const src = arg("sqlite");
  if (!src) throw new Error("--sqlite <파일>이 필요해요");
  const ingestDir = arg("ingest-dir") ?? path.join(path.dirname(path.resolve(src)), "ingest");
  const url = new URL(databaseUrl());
  console.log(`대상: ${url.host}${url.pathname}`);
  await runMigrations(getDb());
  const report = await importSqlite(path.resolve(src), { ingestDir, workDir: arg("work-dir") });
  console.log(`복사본: ${report.copyPath}`);
  console.log(`팀: ${report.teams.join(", ") || "(없음)"}`);
  console.table(report.tables);
  if (report.skipped.length) {
    console.log("건너뛴 행:");
    console.table(report.skipped);
  }
  for (const n of report.notes) console.log(`- ${n}`);
  const v = await verifyImport(report.copyPath, report);
  console.log("맞춰 보기:");
  console.table(v.tables.map((t) => ({ table: t.table, sqlite: t.expected, postgres: t.actual, 다른것: t.mismatched.length ? t.mismatched.slice(0, 5).join(" ") : 0 })));
  console.log(v.ok ? "건수와 내용이 모두 맞아요" : "맞지 않는 것이 있어요");
  await closeDb();
  if (!v.ok) process.exit(2);
}
main().catch(async (e) => {
  console.error(e instanceof Error ? e.message : e);
  await closeDb().catch(() => undefined);
  process.exit(1);
});
