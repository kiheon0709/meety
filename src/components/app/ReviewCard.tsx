"use client";
import { useState } from "react";
import { Badge, Button, Card, useToast } from "@/components/ds";
import { api, ApiFail, NotFound, type CommitSummary } from "@/lib/client-api";
import { dateTimeLabel } from "./format";

// 팀 확인을 기다리는 변경 하나. 찬성/반대를 누르면 기록에 누가 눌렀는지 남는다.
export function ReviewCard({ teamId, commit, needed }: { teamId: string; commit: CommitSummary; needed: number }) {
  const toast = useToast();
  const [done, setDone] = useState<null | "approve" | "reject">(null);
  const [busy, setBusy] = useState(false);
  const approves = commit.votes.filter((v) => v.vote === "approve").length + (done === "approve" ? 1 : 0);
  const vote = async (v: "approve" | "reject") => {
    setBusy(true);
    try {
      const r = await api.vote(teamId, commit.id, { vote: v });
      setDone(v);
      toast(r.verdict === "applied" ? "확정했어요" : v === "approve" ? "찬성을 남겼어요" : "반대를 남겼어요", { tone: r.verdict === "applied" ? "ok" : "plain" });
    } catch (e) {
      toast(e instanceof NotFound ? "확인을 남기지 못했어요. 잠시 뒤 다시 해 주세요" : e instanceof ApiFail ? e.message : "잠시 뒤 다시 해 주세요", { tone: "danger" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card className="p-4 sm:p-5">
      <div className="mb-2 flex items-center gap-2">
        <Badge tone={done === "approve" ? "ok" : "warn"} dot>
          {done === "approve" ? "확정" : "확인 필요"}
        </Badge>
        <span className="text-caption text-ink-3">미티가 정리함</span>
      </div>
      <p className="text-title-3 text-ink">{commit.message}</p>
      {commit.reviewReason && <p className="mt-1 text-body text-ink-2">{commit.reviewReason}</p>}
      <p className="mt-3 text-caption text-ink-3">
        {needed}명 중 {approves}명 찬성
        {commit.reviewDeadline && !done && <>. {dateTimeLabel(commit.reviewDeadline)}까지 반대가 없으면 확정돼요.</>}
      </p>
      {!done && (
        <div className="mt-4 flex gap-2">
          <Button size="md" onClick={() => vote("approve")} disabled={busy} className="flex-1 sm:flex-none">
            찬성
          </Button>
          <Button size="md" variant="secondary" onClick={() => vote("reject")} disabled={busy} className="flex-1 sm:flex-none">
            반대
          </Button>
        </div>
      )}
    </Card>
  );
}
