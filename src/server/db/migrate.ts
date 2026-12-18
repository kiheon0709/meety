// drizzle/ 아래 SQL을 차례로 적용한다. 이미 적용한 것은 건너뛴다 (drizzle.__drizzle_migrations 표).
import path from "node:path";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import type { Db } from "./index";

export async function runMigrations(db: Db): Promise<void> {
  await migrate(db, { migrationsFolder: path.join(process.cwd(), "drizzle") });
}
