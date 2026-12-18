import { notFound } from "next/navigation";
import { serverApi, NotFound } from "@/lib/client-api/server";
import { API_MODE } from "@/lib/client-api";
import { LiveRoom } from "@/components/live-ui/LiveRoom";
import { MockLiveRoom } from "@/components/live-ui/MockLiveRoom";
import type { LiveFixture } from "@/components/live-ui/fixtures";
import { replayState } from "@/components/live-ui/replays";
import { NoticeGate } from "@/components/app/BetaNotice";
import { retention } from "@/server/retention-config";
import { teamMaxMinutes } from "@/lib/live/time-limit";

export const metadata = { title: "회의 중" };

const FIXTURES: LiveFixture[] = ["listening", "speaking", "hand", "reconnecting", "thinking", "crowded", "stt", "full"];

// 회의 중.
//   ?state=listening|speaking|hand|reconnecting|thinking|crowded|stt|full  고정 상태 (시안, 시험)
//   ?replay=conflict|owner_gap|research|feedback|structure|quiet_member|suggest|suggest_solo  역할별 대본을 두뇌(가짜 모델)에 흘린 기록으로, 그 역할이 처음 뜬 때 (&me=지호: 그 사람 화면)
//   ?mock=A|B&speed=2               목업 대본 재생. 목업 판(NEXT_PUBLIC_API가 real이 아님)은 아무 것도 없으면 A
//   그 밖에는 실제 연결 (connect.ts의 defaultConnector). ?feed=A-meeting 이면 마이크 대신 음성 서버의 녹음을 흘린다 (시험), ?rt=0 이면 작업자 없이 옛 경로
export default async function LivePage({ params, searchParams }: PageProps<"/t/[team]/meetings/[id]/live">) {
  const { team: teamId, id } = await params;
  const api = await serverApi();
  const sp = await searchParams;
  const meeting = await api.meeting(teamId, id).catch((e) => {
    if (e instanceof NotFound) notFound();
    throw e;
  });
  const one = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : undefined);
  const fixture = FIXTURES.find((f) => f === one("state"));
  const mock = one("mock") === "B" ? "B" : one("mock") === "A" || API_MODE === "mock" ? "A" : null;
  const speed = Math.min(8, Math.max(0.25, Number(one("speed")) || 1));
  const common = { title: meeting.title, doneHref: `/t/${teamId}/meetings/${id}?ended=1`, teamId, meeting: { id: meeting.id, title: meeting.title, prep: meeting.prep }, shareHref: `/t/${teamId}/meetings/${id}/watch` };
  if (fixture) return <LiveRoom {...common} fixture={fixture} live={false} />;
  const replay = replayState(one("replay") ?? "");
  if (replay) return <LiveRoom {...common} title={replay.title} meeting={{ ...common.meeting, prep: { ...common.meeting.prep, participants: replay.participants } }} initial={replay.state} me={one("me")} live={false} />;
  if (mock) return <MockLiveRoom {...common} mock={mock} speed={speed} />;
  const feed = one("feed");
  // 처음 들어올 때 안내 창을 확인해야 연결한다 (소리가 밖으로 나가기 전에)
  return (
    <NoticeGate info={{ ...retention(), teamMinutes: teamMaxMinutes() }}>
      <LiveRoom {...common} feed={feed && /^[\w-]{1,40}$/.test(feed) ? feed : undefined} />
    </NoticeGate>
  );
}
