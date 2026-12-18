import { googleEnabled, passwordResetMailEnabled } from "@/server/auth";
import { json, route } from "@/server/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// 화면이 로그인 버튼을 고를 때 본다 (로그인 없이)
export const GET = route(async () => json({ emailPassword: true, google: googleEnabled(), passwordReset: passwordResetMailEnabled() }));
