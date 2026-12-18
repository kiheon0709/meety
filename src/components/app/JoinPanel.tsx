"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, Input, cn } from "@/components/ds";
import { api, ApiFail } from "@/lib/client-api";
import { itsMe } from "./format";

// 계정 없는 팀원 중 내 자리를 고르면 지난 회의 발화와 할 일이 이어진다. 없으면 새로 들어간다.
export function JoinPanel({ token, myName, guests }: { token: string; myName: string; guests: { id: string; name: string }[] }) {
  const router = useRouter();
  const [claim, setClaim] = useState<string | null>(guests.find((g) => g.name === myName)?.id ?? null);
  const [name, setName] = useState(myName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const accept = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api.acceptInvite(token, claim ? { claimMemberId: claim } : { name: name.trim() || myName });
      router.push(`/t/${r.team.id}`);
    } catch (e) {
      setError(e instanceof ApiFail ? (e.status === 409 ? "이미 이 팀에 있거나 쓸 수 없는 초대예요" : e.message) : "들어가지 못했어요. 잠시 뒤 다시 해 주세요");
      setBusy(false);
    }
  };
  return (
    <div className="mt-8">
      {guests.length > 0 && (
        <fieldset>
          <legend className="text-label text-ink">이 팀 회의에 이미 이름이 있나요?</legend>
          <p className="mt-0.5 text-caption text-ink-3">고르면 지난 회의에서 한 말과 할 일이 내 것으로 이어져요</p>
          <div className="mt-3 space-y-2" role="radiogroup">
            {[...guests.map((g) => ({ id: g.id as string | null, label: itsMe(g.name) })), { id: null, label: "없어요, 새로 들어갈게요" }].map((o) => {
              const on = claim === o.id;
              return (
                <button key={o.id ?? "new"} type="button" role="radio" aria-checked={on} onClick={() => setClaim(o.id)} className={cn("flex min-h-12 w-full items-center gap-3 rounded-control border px-4 text-left text-body", on ? "border-brand bg-brand-soft text-ink" : "border-line bg-surface text-ink-2 hover:border-line-strong")}>
                  <span aria-hidden className={cn("flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2", on ? "border-brand" : "border-line-strong")}>
                    {on && <span className="h-2.5 w-2.5 rounded-full bg-brand" />}
                  </span>
                  {o.label}
                </button>
              );
            })}
          </div>
        </fieldset>
      )}
      {!claim && <Input label="팀에서 쓸 이름" className="mt-5" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} />}
      {error && (
        <p role="alert" className="mt-4 text-caption text-danger">
          {error}
        </p>
      )}
      <Button size="lg" block className="mt-6" onClick={accept} loading={busy}>
        팀에 들어가기
      </Button>
    </div>
  );
}
