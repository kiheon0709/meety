import { serverApi } from "@/lib/client-api/server";
import { SettingsHeader } from "@/components/app/settings/SettingsHeader";
import { MembersPanel } from "@/components/app/settings/MembersPanel";

export const metadata = { title: "팀원과 초대" };

export default async function MembersSettings({ params }: PageProps<"/t/[team]/settings/members">) {
  const { team: teamId } = await params;
  const api = await serverApi();
  const [team, members] = await Promise.all([api.team(teamId), api.members(teamId)]);
  const owner = team.myRole === "owner";
  const invites = owner ? await api.invites(teamId) : [];
  // 메일 키가 있으면(비밀번호 찾기와 같은 조건) 초대 메일도 보낼 수 있다
  const mail = !!(await api.providers().catch(() => null))?.passwordReset;
  return (
    <div className="mx-auto w-full max-w-[720px] px-5 pb-16 lg:px-10">
      <SettingsHeader teamId={teamId} title="팀원과 초대" />
      <MembersPanel teamId={teamId} members={members} invites={invites} myMemberId={team.myMemberId} owner={owner} mail={mail} />
    </div>
  );
}
