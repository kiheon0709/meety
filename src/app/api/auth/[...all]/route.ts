import { toNextJsHandler } from "better-auth/next-js";
import { getAuth } from "@/server/auth";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Better Auth가 /api/auth/* 를 전부 맡는다 (가입, 로그인, 로그아웃, 세션, 재설정)
export async function GET(req: Request) {
  return toNextJsHandler(getAuth()).GET(req);
}
export async function POST(req: Request) {
  return toNextJsHandler(getAuth()).POST(req);
}
