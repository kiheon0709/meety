import { defineConfig } from "drizzle-kit";

// 마이그레이션 SQL 만들기: npx drizzle-kit generate --name <이름>
// 적용은 앱이 하지 않는다. npm run db:migrate (scripts/db-migrate.ts)
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/server/db/schema.ts",
  out: "./drizzle",
  dbCredentials: { url: process.env.DATABASE_URL ?? "postgres://localhost:5432/meety_backend" },
});
