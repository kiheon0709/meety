"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, Card, Input, Select, cn, useToast } from "@/components/ds";
import { api, ApiFail, type ApprovalMode, type Team } from "@/lib/client-api";

const MODES: { key: ApprovalMode; title: string; line: string }[] = [
  { key: "any", title: "누구나 한 명", line: "누구든 한 명이 확인하면 확정해요. 작은 팀에 맞아요." },
  { key: "deciders", title: "팀장만", line: "팀장이 확인해야 확정해요. 나머지는 의견이에요." },
  { key: "count", title: "여러 명 동의", line: "정한 수만큼 동의해야 확정해요." },
];
const HOURS = [0, 24, 48, 72, 168];

// 팀 이름, 확인 방식, 자동 확정 시간
export function TeamForm({ team }: { team: Team }) {
  const router = useRouter();
  const toast = useToast();
  const owner = team.myRole === "owner";
  const [name, setName] = useState(team.name);
  const [mode, setMode] = useState(team.settings.approvalMode);
  const [count, setCount] = useState(team.settings.approvalCount);
  const [hours, setHours] = useState(team.settings.reviewHours);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty = name !== team.name || mode !== team.settings.approvalMode || count !== team.settings.approvalCount || hours !== team.settings.reviewHours;

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return setError("팀 이름을 적어 주세요");
    setBusy(true);
    setError(null);
    try {
      await api.updateTeam(team.id, { name: name.trim(), approvalMode: mode, approvalCount: count, reviewHours: hours });
      toast("저장했어요", { tone: "ok" });
      router.refresh();
    } catch (err) {
      setError(err instanceof ApiFail ? err.message : "저장하지 못했어요");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={save} className="space-y-8">
      <Card className="p-4 sm:p-5">
        <Input label="팀 이름" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} disabled={!owner} error={error ?? undefined} />
      </Card>

      <section aria-labelledby="h-approval">
        <h2 id="h-approval" className="mb-1 text-title-3 text-ink">
          확인 방식
        </h2>
        <p className="mb-3 text-body text-ink-2">미티가 정리한 것 중 결정이 바뀌는 것은 팀이 확인해야 확정돼요.</p>
        <div role="radiogroup" aria-labelledby="h-approval" className="space-y-2">
          {MODES.map((m) => {
            const on = mode === m.key;
            return (
              <button
                key={m.key}
                type="button"
                role="radio"
                aria-checked={on}
                disabled={!owner}
                onClick={() => setMode(m.key)}
                className={cn("flex w-full items-start gap-3 rounded-card border p-4 text-left transition-colors disabled:cursor-default", on ? "border-brand bg-brand-soft" : "border-line bg-surface hover:border-line-strong")}
              >
                <span aria-hidden className={cn("mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2", on ? "border-brand" : "border-line-strong")}>
                  {on && <span className="h-2.5 w-2.5 rounded-full bg-brand" />}
                </span>
                <span>
                  <span className="block text-body font-medium text-ink">{m.title}</span>
                  <span className="block text-caption text-ink-2">{m.line}</span>
                </span>
              </button>
            );
          })}
        </div>
        {mode === "count" && (
          <Select label="필요한 동의 수" className="mt-4 max-w-xs" value={count} disabled={!owner} onChange={(e) => setCount(Number(e.target.value))}>
            {Array.from({ length: Math.max(2, team.memberCount) - 1 }, (_, i) => i + 2).map((n) => (
              <option key={n} value={n}>
                {n}명
              </option>
            ))}
          </Select>
        )}
      </section>

      <section>
        <Select label="반대가 없으면 자동으로 확정" value={hours} disabled={!owner} onChange={(e) => setHours(Number(e.target.value))} help="이 시간 안에 반대가 없으면 확정해요" className="max-w-xs">
          {HOURS.map((h) => (
            <option key={h} value={h}>
              {h === 0 ? "자동 확정 안 함" : h % 24 === 0 ? `${h / 24}일 뒤` : `${h}시간 뒤`}
            </option>
          ))}
        </Select>
      </section>

      {owner && (
        <div className="flex justify-end">
          <Button type="submit" loading={busy} disabled={!dirty}>
            저장
          </Button>
        </div>
      )}
    </form>
  );
}
