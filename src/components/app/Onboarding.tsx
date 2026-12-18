"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, Input, MeetyFace, Wordmark } from "@/components/ds";
import { api, ApiFail } from "@/lib/client-api";

// 가입 뒤 첫 화면: 팀 이름 하나만 받는다. 팀원은 팀 설정에서 초대한다.
export function Onboarding() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const name = String(f.get("team") ?? "").trim();
    if (!name) return setError("팀 이름을 적어 주세요");
    setBusy(true);
    setError(null);
    try {
      const myName = String(f.get("me") ?? "").trim();
      const t = await api.createTeam({ name, ...(myName ? { myName } : {}) });
      router.push(`/t/${t.id}`);
    } catch (err) {
      setError(err instanceof ApiFail ? err.message : "잠시 뒤 다시 해 주세요");
      setBusy(false);
    }
  };
  return (
    <div className="flex min-h-dvh flex-col bg-bg px-5">
      <header className="mx-auto flex h-14 w-full max-w-[1080px] items-center sm:h-16 sm:px-1 lg:px-3">
        <Wordmark />
      </header>
      {/* 가입, 로그인과 같은 모양: 폰은 바탕 위에 바로, 넓은 화면은 가운데 카드 */}
      <main className="mx-auto w-full max-w-[440px] flex-1 pb-16 pt-6 sm:pt-14">
        <div className="sm:rounded-[24px] sm:border sm:border-line sm:bg-surface sm:px-9 sm:py-10 sm:shadow-[var(--site-shadow)]">
        <MeetyFace size={44} className="hidden sm:block" />
        <h1 className="text-[28px] font-bold leading-[1.25] tracking-[-0.03em] text-ink sm:mt-5">팀 만들기</h1>
        <p className="mt-2 text-body text-ink-2">미티가 같이 앉을 팀이에요. 팀원은 다음 화면에서 초대할 수 있어요.</p>
        <form onSubmit={submit} className="mt-8 space-y-4" noValidate>
          <Input name="team" label="팀 이름" placeholder="예: 결제 개편 팀" maxLength={60} required error={error ?? undefined} />
          <Input name="me" label="팀에서 내 이름" help="비워 두면 가입한 이름을 써요" maxLength={40} />
          <Button type="submit" size="lg" block loading={busy}>
            팀 만들기
          </Button>
        </form>
        </div>
      </main>
    </div>
  );
}
