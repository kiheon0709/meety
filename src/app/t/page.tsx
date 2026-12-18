import { redirect } from "next/navigation";
import { serverApi } from "@/lib/client-api/server";

export const dynamic = "force-dynamic"; // 로그인한 사람마다 다르다

// /t: 내 첫 팀으로. 팀이 없으면 팀 만들기 (옛 /home, /projects가 이리로 온다)
export default async function MyTeams() {
  const api = await serverApi();
  const me = await api.me();
  redirect(me.teams[0] ? `/t/${me.teams[0].id}` : "/onboarding");
}
