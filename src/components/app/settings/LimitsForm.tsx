"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, Card, Input, useToast } from "@/components/ds";
import { api, ApiFail, type TeamLimits } from "@/lib/client-api";

// 한도 바꾸기 (팀장만). 서버 상한을 넘으면 서버가 400으로 알려 준다.
export function LimitsForm({ teamId, limits }: { teamId: string; limits: TeamLimits }) {
  const router = useRouter();
  const toast = useToast();
  const [v, setV] = useState({ minutes: String(limits.monthlyMeetingMinutes), month: String(limits.monthlyCostUsd), meeting: String(limits.perMeetingCostUsd) });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const req = { monthlyMeetingMinutes: Number(v.minutes), monthlyCostUsd: Number(v.month), perMeetingCostUsd: Number(v.meeting) };
    if (Object.values(req).some((n) => !Number.isFinite(n) || n < 0)) return setError("0 이상의 숫자를 넣어 주세요");
    setBusy(true);
    setError(null);
    try {
      await api.updateLimits(teamId, req);
      toast("한도를 바꿨어요", { tone: "ok" });
      router.refresh();
    } catch (err) {
      setError(err instanceof ApiFail ? err.message : "바꾸지 못했어요");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card className="p-4 sm:p-5">
      <form onSubmit={save} className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-3">
          <Input label="한 달 회의 시간 (분)" inputMode="numeric" value={v.minutes} onChange={(e) => setV({ ...v, minutes: e.target.value })} />
          <Input label="한 달 금액 ($)" inputMode="decimal" value={v.month} onChange={(e) => setV({ ...v, month: e.target.value })} />
          <Input label="회의 하나 금액 ($)" inputMode="decimal" value={v.meeting} onChange={(e) => setV({ ...v, meeting: e.target.value })} help="닿으면 미티가 조용해져요" />
        </div>
        {error && (
          <p role="alert" className="text-caption text-danger">
            {error}
          </p>
        )}
        <div className="flex justify-end">
          <Button type="submit" loading={busy}>
            저장
          </Button>
        </div>
      </form>
    </Card>
  );
}
