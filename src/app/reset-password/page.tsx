import { ResetForm } from "@/components/app/PasswordReset";

export const metadata = { title: "새 비밀번호" };

// 메일 링크가 돌아오는 곳: ?token=… (틀리면 백엔드가 ?error=INVALID_TOKEN을 붙인다)
export default async function ResetPasswordPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const token = typeof sp.token === "string" && sp.token ? sp.token : null;
  return <ResetForm token={token} invalid={typeof sp.error === "string"} />;
}
