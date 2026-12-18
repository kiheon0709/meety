// 데모 팀과 시험 계정. 프론트가 실제 API를 시험할 때 쓴다 (scripts/seed-demo.ts).
// 계정 비밀번호는 무작위로 만들고 비밀 파일(기본 data/.secrets/demo-accounts.json, 권한 600, git이 무시)에만 둔다.
// 이미 있는 파일이면 그 비밀번호를 다시 쓴다. 계정은 옮겨 온 팀의 계정 없는 멤버 자리(이름으로 찾음)에 붙인다.
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { and, eq, isNull } from "drizzle-orm";
import { hashPassword } from "better-auth/crypto";
import { getAuth } from "./auth";
import { getDb, schema } from "./db";
import { genId } from "./teams";

export interface DemoAccount {
  role: "owner" | "member" | "outsider";
  email: string;
  name: string;
  password: string;
  memberName?: string; // 이어받을 멤버 이름 (데모 팀)
}

export const DEMO_TEAM_ID = "sp_jlinufaz"; // data/ctxgit.db의 "심화프로젝트랩 5조" 팀
export const OUTSIDER_TEAM_NAME = "다른 팀 (데모)";

export function defaultSecretsFile(): string {
  return path.join(process.cwd(), "data", ".secrets", "demo-accounts.json");
}

function readAccounts(file: string): DemoAccount[] | null {
  try {
    return (JSON.parse(fs.readFileSync(file, "utf8")) as { accounts: DemoAccount[] }).accounts;
  } catch {
    return null;
  }
}

const pw = () => randomBytes(12).toString("base64url");

export async function seedDemo(opts: { teamId?: string; secretsFile?: string } = {}): Promise<{ teamId: string; accounts: Omit<DemoAccount, "password">[]; secretsFile: string }> {
  const teamId = opts.teamId ?? DEMO_TEAM_ID;
  const file = opts.secretsFile ?? defaultSecretsFile();
  const db = getDb();
  const [team] = await db.select().from(schema.teams).where(eq(schema.teams.id, teamId));
  if (!team) throw new Error(`데모 팀 ${teamId}이 없어요. 먼저 npm run db:import-sqlite로 옮겨 주세요`);

  const owners = await db.select().from(schema.members).where(and(eq(schema.members.teamId, teamId), eq(schema.members.role, "owner")));
  const others = await db.select().from(schema.members).where(and(eq(schema.members.teamId, teamId), eq(schema.members.role, "member")));
  const accounts: DemoAccount[] = readAccounts(file) ?? [
    { role: "owner", email: "demo-owner@meety.test", name: owners[0]?.name ?? "팀장", password: pw(), memberName: owners[0]?.name },
    { role: "member", email: "demo-member@meety.test", name: others[0]?.name ?? "멤버", password: pw(), memberName: others[0]?.name },
    { role: "outsider", email: "demo-outsider@meety.test", name: "다른팀", password: pw() },
  ];

  for (const a of accounts) {
    const [u] = await db.select().from(schema.users).where(eq(schema.users.email, a.email));
    let userId: string;
    if (!u) {
      const r = await getAuth().api.signUpEmail({ body: { email: a.email, password: a.password, name: a.name } });
      userId = r.user.id;
    } else {
      userId = u.id;
      // 비밀 파일과 맞게 비밀번호를 다시 둔다 (파일을 잃었을 때 새로 만든 비밀번호로)
      await db
        .update(schema.authAccounts)
        .set({ password: await hashPassword(a.password), updatedAt: new Date() })
        .where(and(eq(schema.authAccounts.userId, userId), eq(schema.authAccounts.providerId, "credential")));
    }
    if (a.memberName) {
      const [mine] = await db.select().from(schema.members).where(and(eq(schema.members.teamId, teamId), eq(schema.members.userId, userId)));
      if (!mine)
        await db
          .update(schema.members)
          .set({ userId })
          .where(and(eq(schema.members.teamId, teamId), eq(schema.members.name, a.memberName), isNull(schema.members.userId)));
    }
    if (a.role === "outsider") {
      const [has] = await db.select().from(schema.members).where(eq(schema.members.userId, userId));
      if (!has) {
        const tid = genId("tm");
        await db.insert(schema.teams).values({ id: tid, name: OUTSIDER_TEAM_NAME });
        await db.insert(schema.members).values({ id: genId("m"), teamId: tid, userId, name: a.name, role: "owner" });
      }
    }
  }

  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify({ note: "데모 계정. 개발용. 커밋하지 말 것", teamId, accounts }, null, 2), { mode: 0o600 });
  fs.chmodSync(file, 0o600);
  return { teamId, accounts: accounts.map((a) => ({ role: a.role, email: a.email, name: a.name, ...(a.memberName ? { memberName: a.memberName } : {}) })), secretsFile: file };
}
