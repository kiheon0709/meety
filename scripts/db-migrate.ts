// npm run db:migrate  DATABASE_URL의 DB에 drizzle/ 마이그레이션을 적용한다
import { closeDb, databaseUrl, getDb } from "../src/server/db";
import { runMigrations } from "../src/server/db/migrate";

async function main() {
  const url = new URL(databaseUrl());
  console.log(`마이그레이션 적용: ${url.host}${url.pathname}`);
  await runMigrations(getDb());
  console.log("끝");
  await closeDb();
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
