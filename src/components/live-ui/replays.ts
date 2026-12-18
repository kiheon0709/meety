// 역할별 대본을 진짜 두뇌(가짜 모델)에 흘려 모은 이벤트 (tests/ui/role-screen.test.ts가 REPLAY_OUT=1로 적는다).
// 회의 중 화면 시안 ?replay=이름: 그 역할이 처음 화면에 뜬 때(at)까지 리듀서에 넣은 상태를 보여 준다. 서버에서만 읽는다.
import { initState, reduce, type LiveAction, type LiveState } from "@/components/live/state";
import { plain } from "@/components/app/format";
import conflict from "./replays/conflict.json";
import conflict_speaking from "./replays/conflict_speaking.json";
import owner_gap from "./replays/owner_gap.json";
import research from "./replays/research.json";
import feedback from "./replays/feedback.json";
import structure from "./replays/structure.json";
import quiet_member from "./replays/quiet_member.json";
import suggest from "./replays/suggest.json";
import suggest_solo from "./replays/suggest_solo.json";
import structure_minority from "./replays/structure_minority.json"; // 손으로 만든 두뇌 11차 꼴 (소수 의견, 기준표)

type Replay = { title: string; participants: string[]; participation: number; at: number; acts: unknown[] };
const REPLAYS: Record<string, Replay> = { conflict, conflict_speaking, owner_gap, research, feedback, structure, quiet_member, suggest, suggest_solo, structure_minority };
export const REPLAY_NAMES = Object.keys(REPLAYS);

export function replayState(name: string): { state: LiveState; title: string; participants: string[] } | null {
  const r = REPLAYS[name];
  if (!r) return null;
  let s = initState("mid");
  for (const a of r.acts.slice(0, r.at + 1) as LiveAction[]) s = reduce(s, a);
  for (const part of ["voice", "brain", "mic"] as const) s = reduce(s, { src: "ui", type: "conn", part, status: "on" });
  return { state: { ...s, toast: undefined, participation: s.participation ?? r.participation }, title: plain(r.title), participants: r.participants };
}
