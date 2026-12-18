"use client";
import { LiveRoom } from "./LiveRoom";
import { mockConnector, type ConnectArgs } from "./connect";

// 목업 대본으로 회의 중 화면을 재생한다 (connector만 바꿔 끼운 LiveRoom). 서버 컴포넌트에서 함수를 넘길 수 없어 따로 둔다.
// member: 같이 보기 화면(멤버 폰)으로 재생 (me가 그 사람)
export function MockLiveRoom(p: { title: string; doneHref: string; teamId: string; meeting: ConnectArgs["meeting"]; mock: "A" | "B"; speed: number; me?: string; member?: { leaveHref: string }; shareHref?: string }) {
  return <LiveRoom title={p.title} doneHref={p.doneHref} teamId={p.teamId} meeting={p.meeting} connect={mockConnector(p.mock, p.speed)} live={false} speed={p.speed} me={p.me} member={p.member} shareHref={p.shareHref} />;
}
