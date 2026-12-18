import { serverApi } from "@/lib/client-api/server";
import { SettingsHeader } from "@/components/app/settings/SettingsHeader";
import { IntegrationsPanel } from "@/components/app/settings/IntegrationsPanel";
import { NotionPanel } from "@/components/app/settings/NotionPanel";
import { DiscordSetup } from "@/components/app/settings/DiscordSetup";
import { retention } from "@/server/retention-config";
import { teamMaxMinutes } from "@/lib/live/time-limit";

export const metadata = { title: "연동과 자료" };

// ?notion=ok: 노션 인가를 마치고 돌아옴 (/api/integrations/notion/callback)
export default async function IntegrationsSettings({ params, searchParams }: PageProps<"/t/[team]/settings/integrations">) {
  const { team: teamId } = await params;
  const sp = await searchParams;
  const api = await serverApi();
  const [team, docs, notion, discord] = await Promise.all([api.team(teamId), api.docs(teamId), api.notion(teamId), api.discordStatus(teamId)]);
  const owner = team.myRole === "owner";
  return (
    <div className="mx-auto w-full max-w-[720px] px-5 pb-16 lg:px-10">
      <SettingsHeader teamId={teamId} title="연동과 자료" />
      <IntegrationsPanel
        teamId={teamId}
        owner={owner}
        discordSet={team.settings.discordWebhookSet}
        docs={docs.filter((d) => d.status !== "archived" && d.connector !== "notion")}
        retention={{ ...retention(), teamMinutes: teamMaxMinutes() }}
        discordBot={<DiscordSetup teamId={teamId} owner={owner} status={discord} />}
        notion={<NotionPanel teamId={teamId} owner={owner} initial={notion} justConnected={sp.notion === "ok"} />}
      />
    </div>
  );
}
