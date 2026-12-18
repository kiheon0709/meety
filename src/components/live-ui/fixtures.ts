// 회의 중 화면 시안과 시험용 고정 상태. 실제 리듀서(reduce)에 이벤트를 흘려서 만든다 (모양을 손으로 지어내지 않는다).
import { initState, reduce, type LiveAction, type LiveState } from "@/components/live/state";

const v = (ev: unknown) => ({ src: "voice", ev }) as LiveAction;
const a = (ev: unknown) => ({ src: "agent", ev }) as LiveAction;

const HEARD: LiveAction[] = [
  v({ type: "final", id: 1, speaker: "기헌", text: "오늘은 로그인 방식부터 정해요." }),
  v({ type: "final", id: 2, speaker: "준영", text: "처음엔 이메일만 해도 될 것 같아요." }),
  v({ type: "final", id: 3, speaker: "준영", text: "구글은 다음 달에 붙이고요." }),
  v({ type: "final", id: 4, speaker: "지호", text: "근데 지난번에 구글 로그인 먼저 하자고 하지 않았어요?" }),
];

const SPEAK = a({
  type: "speak",
  actionId: "s1",
  kind: "conflict",
  text: "",
  sentences: ["10월 10일 회의에서 구글 로그인을 먼저 넣기로 정했어요.", "이메일만으로 시작하면 그 결정을 바꾸는 거예요."],
  evidence: [{ label: "10/10 회의 3", quote: "기헌: 로그인은 구글 먼저 가자." }],
});

const HAND = a({ type: "hand_raise", actionId: "h1", kind: "owner_gap", preview: "요금제 초안은 정할 사람이 아직 없어요. 누가 맡을지 정할까요?", evidence: [{ label: "안건 2 요금제 초안" }] });

export type LiveFixture = "listening" | "speaking" | "hand" | "reconnecting" | "thinking" | "crowded" | "stt" | "full";
// 위 띠는 연결 쪽 상태라 리듀서 밖이다. 시안에서 보일 띠 (LiveRoom이 쓴다)
export const FIXTURE_BANNER: Partial<Record<LiveFixture, { sttDown?: boolean; full?: string }>> = {
  stt: { sttDown: true },
  full: { full: "지금 회의가 많아 미티를 부르지 못했어요. 잠시 뒤 다시 해 주세요." },
};
const CARD = a({ type: "change_card", cardId: "c1", title: "로그인 방식", from: "구글 로그인 먼저", to: "이메일 먼저, 구글은 다음 달", evidence: [] });
const DRAFT = a({ type: "draft", uttId: 3, kind: "conflict", state: "thinking", why: "로그인 순서가 10/10 결정과 다를 수 있어요" });
export function liveFixture(k: LiveFixture): LiveState {
  let s = initState("mid");
  const run = (xs: LiveAction[]) => xs.forEach((x) => (s = reduce(s, x)));
  run(HEARD);
  if (k === "speaking" || k === "crowded") run([SPEAK, { src: "ui", type: "sentence", actionId: "s1", index: 1 }, CARD]);
  if (k === "hand" || k === "crowded") run([HAND]);
  if (k === "thinking") run([DRAFT]);
  const conn = (part: "voice" | "brain" | "mic", status: "on" | "error") => ({ src: "ui", type: "conn", part, status }) as LiveAction;
  run([conn("voice", "on"), conn("brain", "on"), conn("mic", "on")]);
  if (k === "reconnecting") run([conn("voice", "error"), conn("brain", "error")]);
  return s;
}
