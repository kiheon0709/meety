import { notFound, redirect } from "next/navigation";
import { serverApi, NotFound } from "@/lib/client-api/server";
import { API_MODE } from "@/lib/client-api";
import { ButtonLink, MeetyFace } from "@/components/ds";
import { LiveRoom } from "@/components/live-ui/LiveRoom";
import { MockLiveRoom } from "@/components/live-ui/MockLiveRoom";
import { replayState } from "@/components/live-ui/replays";
import { RefreshButton } from "./RefreshButton";

export const metadata = { title: "같이 보기" };

// 같이 보기: 팀원이 자기 폰으로 진행 중인 회의에 들어온다 (멤버 폰).
// 자막, 카드, 손 든 것, 나에게만 온 말이 보이고, 미티 소리와 마이크는 호스트 폰에만 있다.
//   ?replay=이름&me=지호  역할별 대본 기록을 그 사람 화면으로 (시안, 시험)
//   목업 판(NEXT_PUBLIC_API가 real이 아님)은 목업 대본을 멤버 화면으로 재생
export default async function WatchPage({ params, searchParams }: PageProps<"/t/[team]/meetings/[id]/watch">) {
  const { team: teamId, id } = await params;
  const sp = await searchParams;
  const one = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : undefined);
  const api = await serverApi();
  const [meeting, team, members] = await Promise.all([
    api.meeting(teamId, id).catch((e) => {
      if (e instanceof NotFound) notFound();
      throw e;
    }),
    api.team(teamId),
    api.members(teamId),
  ]);
  const myName = members.find((m) => m.id === team.myMemberId)?.name ?? "";
  const base = `/t/${teamId}/meetings/${id}`;
  const common = { title: meeting.title, doneHref: base, teamId, meeting: { id: meeting.liveMeetingId ?? meeting.id, title: meeting.title, prep: meeting.prep }, member: { leaveHref: base, startedAt: meeting.startedAt } };

  const replay = replayState(one("replay") ?? "");
  if (replay) return <LiveRoom {...common} title={replay.title} meeting={{ ...common.meeting, prep: { ...common.meeting.prep, participants: replay.participants } }} initial={replay.state} me={one("me") ?? myName} live={false} />;
  if (API_MODE === "mock") return <MockLiveRoom {...common} mock="A" speed={1} me={one("me") ?? myName} />;

  // 끝난 회의는 정리 화면으로
  if (meeting.status === "processing" || meeting.status === "done" || meeting.status === "error") redirect(base);
  if (meeting.status !== "live") {
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center bg-bg px-6 text-center">
        <MeetyFace size={96} />
        <h1 className="mt-6 text-title-1 text-ink">{meeting.title}</h1>
        <p className="mt-2 max-w-sm text-body text-ink-2">{meeting.status === "canceled" ? "취소된 회의예요." : "아직 시작하지 않은 회의예요. 진행하는 사람이 회의를 시작하면 여기서 같이 볼 수 있어요."}</p>
        <div className="mt-8 flex flex-col gap-2 sm:flex-row">
          {meeting.status !== "canceled" && <RefreshButton />}
          <ButtonLink href={`/t/${teamId}`} variant="secondary">
            회의 목록
          </ButtonLink>
        </div>
      </div>
    );
  }
  // 참석자 이름과 내 팀 이름이 다르면 나에게만 오는 말이 올 일이 없다 (계약 3-3 isParticipant와 같은 판단)
  const parts = meeting.participants.length ? meeting.participants : meeting.prep.participants;
  return <LiveRoom {...common} me={myName} memberNote={myName && !parts.includes(myName) ? `회의 참석자에 '${myName}' 이름이 없어서 나에게만 오는 말은 이 폰에 오지 않아요.` : undefined} />;
}
