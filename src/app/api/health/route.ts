// 살아 있나 보기: DB(Postgres, MEETY_STORE=sqlite면 SQLite도), 음성 서버. 로그인 없이 부른다 (내용은 ok/down만)
import { NextResponse } from "next/server";
import { health } from "@/server/health";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  const h = await health();
  return NextResponse.json(h.body, { status: h.httpStatus, headers: { "Cache-Control": "no-store" } });
}
