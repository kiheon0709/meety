import { serverApi } from "@/lib/client-api/server";
import { PrepForm } from "@/components/app/PrepForm";

export const metadata = { title: "회의 준비" };

// 회의 준비. ?from=잡아 둔 회의 id 이면 그 회의를 고친다. 아니면 지난 회의 값으로 채운다.
export default async function NewMeetingPage({ params, searchParams }: PageProps<"/t/[team]/meetings/new">) {
  const { team: teamId } = await params;
  const api = await serverApi();
  const from = (await searchParams).from;
  const [defaults, members, docs, editing] = await Promise.all([
    api.prepDefaults(teamId),
    api.members(teamId),
    api.docs(teamId),
    typeof from === "string" ? api.meeting(teamId, from).catch(() => null) : Promise.resolve(null),
  ]);
  const meeting = editing && editing.status === "planned" ? editing : null;
  return <PrepForm teamId={teamId} defaults={defaults} members={members} docs={docs.filter((d) => d.status === "ready")} meeting={meeting} />;
}
