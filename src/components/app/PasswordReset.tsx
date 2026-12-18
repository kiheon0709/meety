"use client";
// 비밀번호 찾기(메일 보내기)와 새 비밀번호 정하기. 메일 링크는 /reset-password?token=…으로 돌아온다 (5번 백엔드, Better Auth).
import Link from "next/link";
import { useState } from "react";
import { Button, ButtonLink, Input, Wordmark } from "@/components/ds";
import { auth, failText } from "@/lib/client-api";

function Frame({ title, sub, children }: { title: string; sub: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col bg-bg px-5">
      <header className="mx-auto flex h-16 w-full max-w-[400px] items-center">
        <Link href="/" aria-label="미티 처음으로">
          <Wordmark />
        </Link>
      </header>
      <main className="mx-auto w-full max-w-[400px] flex-1 pb-16 pt-8 sm:pt-16">
        <h1 className="text-title-1 text-ink">{title}</h1>
        <p className="mt-1.5 text-body text-ink-2">{sub}</p>
        {children}
      </main>
    </div>
  );
}

const back = (
  <p className="mt-6 text-center text-body text-ink-2">
    <Link href="/login" className="font-medium text-brand underline-offset-4 hover:underline">
      로그인으로
    </Link>
  </p>
);

export function ForgotForm() {
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const email = String(new FormData(e.currentTarget).get("email") ?? "").trim();
    if (!/^\S+@\S+\.\S+$/.test(email)) return setError("이메일 주소를 확인해 주세요");
    setBusy(true);
    setError(null);
    try {
      await auth.requestReset(email);
      setSent(email);
    } catch (err) {
      setError(failText(err, "보내지 못했어요. 잠시 뒤 다시 해 주세요."));
    } finally {
      setBusy(false);
    }
  };
  if (sent)
    return (
      <Frame title="메일을 확인해 주세요" sub={`${sent}로 가입한 계정이 있으면 새 비밀번호를 정하는 링크를 보냈어요.`}>
        <ul className="mt-8 list-disc space-y-1.5 pl-5 text-body text-ink-2">
          <li>링크는 1시간 동안, 한 번만 쓸 수 있어요.</li>
          <li>메일이 안 보이면 스팸함을 봐 주세요.</li>
          <li>몇 분이 지나도 안 오면 다시 보내 주세요.</li>
        </ul>
        <Button variant="secondary" block className="mt-8" onClick={() => setSent(null)}>
          다시 보내기
        </Button>
        {back}
      </Frame>
    );
  return (
    <Frame title="비밀번호 찾기" sub="가입한 이메일을 적으면 새 비밀번호를 정하는 링크를 보내요.">
      <form onSubmit={submit} className="mt-8 space-y-4" noValidate>
        <Input name="email" type="email" label="이메일" placeholder="name@example.com" autoComplete="email" inputMode="email" required error={error ?? undefined} />
        <Button type="submit" size="lg" block loading={busy}>
          링크 보내기
        </Button>
      </form>
      {back}
    </Frame>
  );
}

export function ResetForm({ token, invalid }: { token: string | null; invalid: boolean }) {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expired, setExpired] = useState(invalid || !token);
  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const pw = String(f.get("password") ?? "");
    if (pw.length < 8) return setError("비밀번호는 8자 이상이에요");
    if (pw !== String(f.get("again") ?? "")) return setError("두 칸의 비밀번호가 달라요");
    setBusy(true);
    setError(null);
    try {
      await auth.resetPassword({ newPassword: pw, token: token! });
      setDone(true);
    } catch (err) {
      const msg = failText(err, "바꾸지 못했어요. 잠시 뒤 다시 해 주세요.");
      if ((err as { code?: string }).code === "invalid_token") setExpired(true);
      else setError(msg);
    } finally {
      setBusy(false);
    }
  };
  if (expired)
    return (
      <Frame title="쓸 수 없는 링크예요" sub="링크가 지났거나 이미 쓴 링크예요. 링크는 1시간 동안, 한 번만 쓸 수 있어요.">
        <ButtonLink href="/forgot-password" size="lg" block className="mt-8">
          링크 다시 받기
        </ButtonLink>
        {back}
      </Frame>
    );
  if (done)
    return (
      <Frame title="비밀번호를 바꿨어요" sub="새 비밀번호로 로그인해 주세요.">
        <ButtonLink href="/login" size="lg" block className="mt-8">
          로그인
        </ButtonLink>
      </Frame>
    );
  return (
    <Frame title="새 비밀번호" sub="새로 쓸 비밀번호를 두 번 적어 주세요.">
      <form onSubmit={submit} className="mt-8 space-y-4" noValidate>
        <Input name="password" type="password" label="새 비밀번호" help="8자 이상" autoComplete="new-password" required />
        <Input name="again" type="password" label="한 번 더" autoComplete="new-password" required error={error ?? undefined} />
        <Button type="submit" size="lg" block loading={busy}>
          비밀번호 바꾸기
        </Button>
      </form>
      {back}
    </Frame>
  );
}
