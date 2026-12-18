// 내 데이터 내려받기 (개인정보). JSON 파일로 준다
import { NextResponse } from "next/server";
import { requireUser } from "@/server/authz";
import { route } from "@/server/http";
import { exportMe } from "@/server/privacy";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = route(async (req) => {
  const data = await exportMe(await requireUser(req.headers));
  return new NextResponse(JSON.stringify(data, null, 2), {
    headers: { "content-type": "application/json; charset=utf-8", "content-disposition": `attachment; filename="meety-my-data.json"`, "Cache-Control": "no-store" },
  });
});
