import { NextResponse, type NextRequest } from "next/server";
import { newPathOf } from "@/components/app/legacy-routes";

// 옛 화면 주소로 들어오면 새 화면으로 보낸다 (6번 프론트, src/components/app/legacy-routes.ts). 옛 화면 파일은 그대로 둔다.
export function proxy(req: NextRequest) {
  if (req.nextUrl.searchParams.get("old") === "1") return NextResponse.next();
  const to = newPathOf(req.nextUrl.pathname);
  return to ? NextResponse.redirect(new URL(to, req.url), 307) : NextResponse.next();
}

export const config = {
  matcher: ["/home", "/projects", "/notifications", "/live/new", "/s/:path*"],
};
