"use client";
// 바로 회의 시작: 묻지 않고 회의로 들어간다 (11/14 기헌: 네 단 회의 준비가 번거롭다).
// 제목은 지금 날짜와 시각, 참석자는 팀 전원, 자료는 올린 것 모두, 미티 설정은 팀 기본값 (서버가 채운다, CreateMeetingReq.quick).
// 마이크는 이 터치 안에서 먼저 연다(iOS). 마이크를 못 열면 회의를 만들지 않는다.
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Play } from "lucide-react";
import { Button, cn } from "@/components/ds";
import { api, failText, type TeamTime } from "@/lib/client-api";
import { openMedia, type MediaFail, MEDIA_TEXT } from "@/components/live-ui/media";
import { dateTimeLabel } from "./format";
import { leftText } from "@/lib/live/time-limit";
import { TeamTimeLine } from "./PrepForm";

// compact: 왼쪽 메뉴처럼 좁은 곳. 남은 시간을 짧게
type Props = { teamId: string; teamTime?: TeamTime | null; size?: "sm" | "md" | "lg"; block?: boolean; compact?: boolean; className?: string };

export function QuickStart({ teamId, teamTime, size = "md", block, compact, className }: Props) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const timeUp = !!teamTime && teamTime.leftSeconds <= 5;
  const prepHref = `/t/${teamId}/meetings/new`;

  const go = async () => {
    setErr(null);
    setBusy(true);
    const opened = await openMedia().catch((e: { kind?: MediaFail }) => {
      setErr(MEDIA_TEXT[e.kind ?? "other"]);
      return null;
    });
    if (!opened) return setBusy(false);
    try {
      const m = await api.createMeeting(teamId, { title: `${dateTimeLabel(new Date().toISOString())} 회의`, quick: true });
      router.push(`/t/${teamId}/meetings/${m.id}/live`);
    } catch (e) {
      opened.stream.getTracks().forEach((t) => t.stop());
      setErr(failText(e, "회의를 열지 못했어요. 잠시 뒤 다시 해 주세요."));
      setBusy(false);
    }
  };

  return (
    <div className={cn(block && "w-full", className)}>
      {timeUp ? (
        compact ? <p className="text-caption text-danger">베타 시간을 다 썼어요</p> : teamTime && <TeamTimeLine tt={teamTime} />
      ) : (
        <>
          <Button size={size} block={block} onClick={go} loading={busy}>
            <Play className="h-4 w-4" aria-hidden /> 바로 회의 시작
          </Button>
          {teamTime && (compact ? <p className="mt-1.5 text-caption text-ink-2">베타 남은 시간 {leftText(teamTime.leftSeconds)}</p> : <TeamTimeLine tt={teamTime} className="mt-1.5" />)}
        </>
      )}
      {err && (
        <p role="alert" className="mt-1.5 text-caption text-danger">
          {err}
        </p>
      )}
      <Link href={prepHref} className="mt-1.5 block w-fit text-caption text-ink-3 underline-offset-2 hover:text-ink hover:underline">
        자세히 준비하기
      </Link>
    </div>
  );
}
