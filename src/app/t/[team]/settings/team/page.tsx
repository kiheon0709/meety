import { serverApi } from "@/lib/client-api/server";
import { SettingsHeader, OwnerOnly } from "@/components/app/settings/SettingsHeader";
import { TeamForm } from "@/components/app/settings/TeamForm";
import { DeleteTeam, PurgeTeamData } from "@/components/app/settings/Privacy";
import { retention } from "@/server/retention-config";

export const metadata = { title: "팀 설정" };

export default async function TeamSettings({ params }: PageProps<"/t/[team]/settings/team">) {
  const { team: teamId } = await params;
  const team = await (await serverApi()).team(teamId);
  return (
    <div className="mx-auto w-full max-w-[720px] px-5 pb-16 lg:px-10">
      <SettingsHeader teamId={teamId} title="팀 이름과 확인 방식" />
      {team.myRole !== "owner" && <OwnerOnly />}
      <TeamForm team={team} />
      {team.myRole === "owner" && (
        <section aria-label="전부 지우기" className="mt-12">
          <PurgeTeamData teamId={teamId} retention={retention()} />
        </section>
      )}
      {team.myRole === "owner" && (
        <section aria-label="팀 지우기" className="mt-4">
          <DeleteTeam teamId={teamId} name={team.name} />
        </section>
      )}
    </div>
  );
}
