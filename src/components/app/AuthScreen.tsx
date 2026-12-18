"use client";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { Button, Input, MeetyFace, Wordmark } from "@/components/ds";
import { auth } from "@/lib/client-api";

// 로그인과 가입. 한 칸짜리 폼, 폰과 데스크톱이 같은 모양.
export function AuthScreen({ mode, canReset = false }: { mode: "login" | "signup"; canReset?: boolean }) {
  const router = useRouter();
  // 로그인 뒤 돌아갈 곳 (초대 링크 등). 이 사이트 안 주소만
  const nextParam = useSearchParams().get("next");
  const next = nextParam && nextParam.startsWith("/") && !nextParam.startsWith("//") ? nextParam : null;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const signup = mode === "signup";
  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const email = String(f.get("email") ?? "");
    const password = String(f.get("password") ?? "");
    if (password.length < 8) return setError("비밀번호는 8자 이상이에요");
    setBusy(true);
    setError(null);
    try {
      const r = signup ? await auth.signUp({ email, password, name: String(f.get("name") ?? "") }) : await auth.signIn({ email, password });
      router.push(next ?? r.next);
    } catch (err) {
      setError(err instanceof Error ? err.message : "잠시 뒤 다시 해 주세요");
      setBusy(false);
    }
  };
  return (
    <div className="flex min-h-dvh flex-col bg-bg px-5">
      <header className="mx-auto flex h-14 w-full max-w-[1080px] items-center justify-between sm:h-16 sm:px-1 lg:px-3">
        <Link href="/" aria-label="미티 처음으로" className="flex h-11 items-center">
          <Wordmark />
        </Link>
        <Link href="/guide" className="inline-flex h-11 items-center px-2 text-label text-ink-2 hover:text-ink">
          사용법
        </Link>
      </header>
      {/* 폰은 바탕 위에 바로, 넓은 화면은 가운데 카드 (첫 화면과 같은 옅은 그림자) */}
      <main className="mx-auto w-full max-w-[440px] flex-1 pb-16 pt-6 sm:pt-14">
        <div className="sm:rounded-[24px] sm:border sm:border-line sm:bg-surface sm:px-9 sm:py-10 sm:shadow-[var(--site-shadow)]">
        <MeetyFace size={44} className="hidden sm:block" />
        <h1 className="text-[28px] font-bold sm:mt-5 leading-[1.25] tracking-[-0.03em] text-ink">{signup ? "미티 시작하기" : "로그인"}</h1>
        <p className="mt-2 text-body text-ink-2">{signup ? "가입하고 팀을 만들면 바로 첫 회의를 열 수 있어요. 베타 동안 무료예요." : "팀의 기록은 그대로 있어요."}</p>
        <form onSubmit={submit} className="mt-8 space-y-4" noValidate>
          {signup && <Input name="name" label="이름" placeholder="팀에서 부르는 이름" autoComplete="name" required />}
          <Input name="email" type="email" label="이메일" placeholder="name@example.com" autoComplete="email" required inputMode="email" />
          <Input name="password" type="password" label="비밀번호" help={signup ? "8자 이상" : undefined} autoComplete={signup ? "new-password" : "current-password"} required error={error ?? undefined} />
          {!signup && canReset && (
            <p className="-mt-1 text-right text-caption">
              <Link href="/forgot-password" className="text-ink-2 underline-offset-4 hover:text-ink hover:underline">
                비밀번호를 잊었어요
              </Link>
            </p>
          )}
          <Button type="submit" size="lg" block loading={busy} className="mt-2">
            {signup ? "가입하기" : "로그인"}
          </Button>
        </form>
        <p className="mt-6 text-center text-body text-ink-2">
          {signup ? "이미 계정이 있나요? " : "처음이세요? "}
          <Link href={`${signup ? "/login" : "/signup"}${next ? `?next=${encodeURIComponent(next)}` : ""}`} className="font-medium text-brand underline-offset-4 hover:underline">
            {signup ? "로그인" : "가입하기"}
          </Link>
        </p>
        </div>
        {signup && (
          <p className="mt-6 text-center text-caption text-ink-3">
            어떻게 쓰는지 먼저 보고 싶다면{" "}
            <Link href="/guide" className="text-ink-2 underline underline-offset-4 hover:text-ink">
              사용법
            </Link>
          </p>
        )}
      </main>
    </div>
  );
}
