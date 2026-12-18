import { Suspense } from "react";
import { AuthScreen } from "@/components/app/AuthScreen";
import { serverApi } from "@/lib/client-api/server";

export const metadata = { title: "로그인" };

// 메일 키가 있어 비밀번호 찾기를 쓸 수 있을 때만 "비밀번호를 잊었어요"를 보인다
export default async function LoginPage() {
  const p = await (await serverApi({ redirectOn401: false })).providers().catch(() => null);
  return (
    <Suspense>
      <AuthScreen mode="login" canReset={!!p?.passwordReset} />
    </Suspense>
  );
}
