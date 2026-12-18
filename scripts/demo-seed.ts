// npm run demo 의 시드: 데모 팀(옛 SQLite에서 옮김)과 기헌 계정. DATABASE_URL의 DB에.
//   - 데모 팀이 없으면 원본 SQLite(DEMO_SOURCE_DB)를 복사본으로 읽어 옮긴다. 원본은 읽기만 한다 (백업 API로 복사).
//   - 기헌 계정(DEMO_EMAIL, 기본 kiheon@meety.demo)이 없으면 만들고 데모 팀의 "기헌" 자리(팀장)에 붙인다.
//   - 비밀번호는 무작위로 만들어 **화면에 한 번만** 찍는다. 어디에도 쓰지 않는다.
//     이미 계정이 있으면 찍지 않는다. 잊었으면 DEMO_RESET_PASSWORD=1 로 새로 만든다.
//     DEMO_PASSWORD를 주면 그 값을 쓰고 화면에 찍지 않는다 (자동 시험용).
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { and, eq, isNull } from "drizzle-orm";
import { hashPassword } from "better-auth/crypto";
import { getAuth } from "../src/server/auth";
import { closeDb, getDb, schema } from "../src/server/db";
import { importSqlite } from "../src/server/migrate-sqlite";
import { DEMO_TEAM_ID } from "../src/server/seed-demo";

const EMAIL = process.env.DEMO_EMAIL ?? "kiheon@meety.demo";
const NAME = process.env.DEMO_NAME ?? "기헌";

async function main() {
  const db = getDb();
  const src = process.env.DEMO_SOURCE_DB;
  let [team] = await db.select().from(schema.teams).where(eq(schema.teams.id, DEMO_TEAM_ID));
  if (!team) {
    if (!src || !fs.existsSync(src)) throw new Error(`데모 팀이 없고 원본 SQLite도 없어요: ${src ?? "(DEMO_SOURCE_DB)"}`);
    const workDir = path.join(process.cwd(), "data", "demo-work");
    fs.mkdirSync(workDir, { recursive: true });
    const r = await importSqlite(src, { workDir });
    const n = (t: string) => r.tables.find((x) => x.table.startsWith(t))?.imported ?? 0;
    console.log(`   데모 팀을 옮겼어요: 회의 ${n("sessions")}, 발화 ${n("sources")}, 결정 기록 ${n("commits")}, 노드 ${n("nodes")} (원본은 읽기만)`);
    [team] = await db.select().from(schema.teams).where(eq(schema.teams.id, DEMO_TEAM_ID));
  } else console.log(`   데모 팀 있음: ${team.name}`);

  const [u] = await db.select().from(schema.users).where(eq(schema.users.email, EMAIL));
  const given = process.env.DEMO_PASSWORD;
  const pw = given ?? randomBytes(9).toString("base64url");
  let userId: string;
  let show = false;
  if (!u) {
    const r = await getAuth().api.signUpEmail({ body: { email: EMAIL, password: pw, name: NAME } });
    userId = r.user.id;
    show = !given;
    console.log(`   계정을 만들었어요: ${EMAIL}`);
  } else {
    userId = u.id;
    if (process.env.DEMO_RESET_PASSWORD === "1" || given) {
      await db
        .update(schema.authAccounts)
        .set({ password: await hashPassword(pw), updatedAt: new Date() })
        .where(and(eq(schema.authAccounts.userId, userId), eq(schema.authAccounts.providerId, "credential")));
      await db.delete(schema.authSessions).where(eq(schema.authSessions.userId, userId));
      show = !given;
      console.log(`   비밀번호를 새로 만들었어요: ${EMAIL}`);
    } else console.log(`   계정 있음: ${EMAIL} (비밀번호를 잊었으면 DEMO_RESET_PASSWORD=1 npm run demo)`);
  }

  // 데모 팀의 "기헌" 자리(계정 없는 멤버)에 붙이고 팀장으로
  const [mine] = await db.select().from(schema.members).where(and(eq(schema.members.teamId, DEMO_TEAM_ID), eq(schema.members.userId, userId)));
  if (!mine) {
    const r = await db
      .update(schema.members)
      .set({ userId, role: "owner" })
      .where(and(eq(schema.members.teamId, DEMO_TEAM_ID), eq(schema.members.name, NAME), isNull(schema.members.userId)))
      .returning({ id: schema.members.id });
    if (!r.length) console.log(`   ⚠️ 데모 팀에 비어 있는 "${NAME}" 자리가 없어 계정을 붙이지 못했어요`);
  }
  if (show) {
    console.log("");
    console.log(`   ┌ 로그인 ${EMAIL}`);
    console.log(`   └ 비밀번호 ${pw}   ← 이 화면에만 보여요. 어디에도 저장하지 않았어요`);
  }
  await closeDb();
}
main().catch(async (e) => {
  console.error(e instanceof Error ? e.message : e);
  await closeDb().catch(() => {});
  process.exit(1);
});
