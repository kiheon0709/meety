// 데모 팀 시험 계정 만들기:  npm run db:seed-demo
// 먼저 npm run db:import-sqlite -- --sqlite <data/ctxgit.db 복사본>으로 데모 팀을 옮겨 둔다.
// 비밀번호는 data/.secrets/demo-accounts.json에만 쓴다 (화면에 찍지 않음).
import { closeDb, getDb } from "../src/server/db";
import { runMigrations } from "../src/server/db/migrate";
import { seedDemo } from "../src/server/seed-demo";

async function main() {
  await runMigrations(getDb());
  const r = await seedDemo({ teamId: process.argv[2] });
  console.log(`데모 팀: ${r.teamId}`);
  for (const a of r.accounts) console.log(`- ${a.role}: ${a.email}${a.memberName ? ` (${a.memberName} 자리)` : ""}`);
  console.log(`비밀번호: ${r.secretsFile}`);
  await closeDb();
}
main().catch(async (e) => {
  console.error(e instanceof Error ? e.message : e);
  await closeDb().catch(() => undefined);
  process.exit(1);
});
