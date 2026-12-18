import { notFound } from "next/navigation";
import { serverApi, NotFound } from "@/lib/client-api/server";
import { TeamShell } from "@/components/app/TeamShell";

export default async function TeamLayout({ children, params }: LayoutProps<"/t/[team]">) {
  const { team: teamId } = await params;
  const api = await serverApi();
  const team = await api.team(teamId).catch((e) => {
    if (e instanceof NotFound) notFound();
    throw e;
  });
  const members = await api.members(teamId);
  const mine = members.find((m) => m.id === team.myMemberId);
  return (
    <TeamShell team={{ id: team.id, name: team.name, teamTime: team.teamTime ?? null }} me={{ name: mine?.name ?? "나", owner: team.myRole === "owner" }}>
      {children}
    </TeamShell>
  );
}
