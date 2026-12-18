import { serverApi } from "@/lib/client-api/server";
import { SettingsHeader } from "@/components/app/settings/SettingsHeader";
import { VoicePanel } from "@/components/app/settings/VoicePanel";

export const metadata = { title: "목소리 등록" };

export default async function VoiceSettings({ params }: PageProps<"/t/[team]/settings/voice">) {
  const { team: teamId } = await params;
  const api = await serverApi();
  const [team, voices, members] = await Promise.all([api.team(teamId), api.voices(teamId), api.members(teamId)]);
  const rows = voices.map((v) => ({ ...v, account: !!members.find((m) => m.id === v.memberId)?.userId }));
  return (
    <div className="mx-auto w-full max-w-[720px] px-5 pb-16 lg:px-10">
      <SettingsHeader teamId={teamId} title="목소리 등록" />
      <VoicePanel teamId={teamId} rows={rows} myMemberId={team.myMemberId} owner={team.myRole === "owner"} />
    </div>
  );
}
