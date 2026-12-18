import { CreditCard, Link2, Mic, SlidersHorizontal, UserRound, Users, UsersRound } from "lucide-react";
import { serverApi } from "@/lib/client-api/server";
import { ListGroup, ListRow } from "@/components/ds";
import { PageHeader } from "@/components/app/TeamShell";
import { minutesLabel, usd } from "@/components/app/format";

export const metadata = { title: "설정" };

const icon = (I: typeof Users) => (
  <span className="inline-flex h-9 w-9 items-center justify-center rounded-[10px] bg-surface-2 text-ink-2">
    <I className="h-[18px] w-[18px]" aria-hidden />
  </span>
);

export default async function SettingsHome({ params }: PageProps<"/t/[team]/settings">) {
  const { team: teamId } = await params;
  const api = await serverApi();
  const [team, members, usage, me] = await Promise.all([api.team(teamId), api.members(teamId), api.usage(teamId), api.me()]);
  const s = `/t/${teamId}/settings`;
  const enrolled = members.filter((m) => m.voice.enrolled).length;
  const APPROVAL = { any: "누구나 한 명이 확인하면", deciders: "팀장이 확인하면", count: `${team.settings.approvalCount}명이 확인하면` } as const;
  return (
    <div className="mx-auto w-full max-w-[720px] space-y-8 px-5 pb-16 lg:px-10">
      <PageHeader title="설정" sub={team.name} />
      <ListGroup title="팀">
        <ListRow lead={icon(UsersRound)} title="팀 이름과 확인 방식" sub={`${APPROVAL[team.settings.approvalMode]} 확정`} href={`${s}/team`} />
        <ListRow lead={icon(Users)} title="팀원과 초대" sub={`${members.length}명`} href={`${s}/members`} />
      </ListGroup>
      <ListGroup title="미티">
        <ListRow lead={icon(Mic)} title="목소리 등록" sub={`${members.length}명 중 ${enrolled}명 등록`} href={`${s}/voice`} />
        <ListRow lead={icon(SlidersHorizontal)} title="참여도와 역할" sub="미티가 회의에서 얼마나 말할지" href={`${s}/meety`} />
        <ListRow lead={icon(Link2)} title="연동과 자료" sub={team.settings.discordWebhookSet ? "디스코드 연결됨" : "디스코드, 자료 올리기"} href={`${s}/integrations`} />
      </ListGroup>
      <ListGroup title="사용">
        <ListRow lead={icon(CreditCard)} title="사용량과 한도" sub={`이번 달 ${minutesLabel(usage.used.meetingMinutes)}, ${usd(usage.used.totalCostUsd)}`} href={`${s}/usage`} />
        <ListRow lead={icon(UserRound)} title="내 계정" sub={me.user.email} href={`${s}/account`} />
      </ListGroup>
    </div>
  );
}
