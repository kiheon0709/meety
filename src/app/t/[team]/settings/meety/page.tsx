import { serverApi } from "@/lib/client-api/server";
import { SettingsHeader } from "@/components/app/settings/SettingsHeader";
import { MeetyDefaultsForm } from "@/components/app/settings/MeetyDefaultsForm";
import { VoicePicker } from "@/components/app/settings/VoicePicker";

export const metadata = { title: "참여도와 역할" };

// 팀 미티 기본값. 팀장이 정하면 다음 회의 준비부터 채워지고, 회의 준비에서 다르게 정하면 그 값이 다시 기본이 된다.
export default async function MeetySettings({ params }: PageProps<"/t/[team]/settings/meety">) {
  const { team: teamId } = await params;
  const api = await serverApi();
  const [team, d] = await Promise.all([api.team(teamId), api.prepDefaults(teamId)]);
  return (
    <div className="mx-auto w-full max-w-[720px] space-y-8 px-5 pb-16 lg:px-10">
      <SettingsHeader teamId={teamId} title="참여도와 역할" sub="미티가 회의에서 얼마나, 무엇을 말할지 팀 기본값을 정해요" />
      <VoicePicker teamId={teamId} owner={team.myRole === "owner"} saved={team.settings.voice} />
      <MeetyDefaultsForm teamId={teamId} owner={team.myRole === "owner"} saved={team.settings.meety} fallback={{ mode: d.prep.mode, participation: d.prep.participation, roles: d.prep.roles }} />
    </div>
  );
}
