"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ds";
import { api, failText } from "@/lib/client-api";

// 정리가 멈췄거나 실패한 회의를 처음부터 다시 정리한다 (POST .../reprocess)
export function ReprocessButton({ teamId, meetingId }: { teamId: string; meetingId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.reprocessMeeting(teamId, meetingId);
      router.refresh();
    } catch (e) {
      setError(failText(e, "다시 정리하지 못했어요. 잠시 뒤 다시 해 주세요."));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mt-4 flex flex-col items-center gap-2">
      <Button variant="secondary" loading={busy} onClick={go}>
        다시 정리하기
      </Button>
      {error && <p className="text-caption text-danger">{error}</p>}
    </div>
  );
}
