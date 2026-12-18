// 회의 중 화면이 LiveState에서 꺼내 쓰는 값. 판단은 리듀서(state.ts)가 하고 여기는 보여 줄 모양만 고른다.
import { meetyMode, pendingHands, privatesFor, showSpeech, webSearching, type LiveState, type MeetyMode } from "@/components/live/state";
import { autoCanvas } from "@/components/meety/canvas";
import type { ActionKind, CanvasSpec, Evidence } from "@/lib/live/contract";
import { ROLE_TEXT } from "@/components/app/prep";

// 화면에 보이는 미티 상태. 리듀서의 meetyMode에 "생각 중"(두뇌가 말 끝나기 전에 미리 판단하는 draft, 떠올린 think)을 더한다
export type ShownMode = MeetyMode | "thinking";

export const MODE_TEXT: Record<ShownMode, { title: string; sub: string }> = {
  thinking: { title: "생각하는 중", sub: "들은 말을 정리하고 있어요" },
  listening: { title: "듣고 있어요", sub: "도울 일이 보이면 말할게요" },
  has_something: { title: "할 말이 있어요", sub: "말이 끊기면 말할게요" },
  speaking: { title: "말하는 중", sub: "끼어들면 바로 멈춰요" },
  hand_raised: { title: "손 들었어요", sub: "들을지 정해 주세요" },
  cut: { title: "말을 멈췄어요", sub: "다시 듣고 있어요" },
};

import { plain } from "@/components/app/format";
export { plain };

// 미티가 어느 역할로 말하는지 (회의 준비의 역할 이름과 같다). 설정 대답(ack)은 이름 없음
export function roleName(k: ActionKind): string | null {
  if (k === "open_item") return ROLE_TEXT.owner_gap.label;
  if (k === "answer") return "부름에 답";
  return k in ROLE_TEXT ? ROLE_TEXT[k as keyof typeof ROLE_TEXT].label : null;
}
const firstLabel = (e?: Evidence[]) => (e?.[0] ? plain(e[0].label) : undefined);

// who: 이 화면이 누구 것인가. 회의를 연 사람(호스트) 화면이 기본. 멤버 화면이면 { me: 이름, host: false }
export function liveView(s: LiveState, who: { me?: string; host: boolean } = { host: true }) {
  const base = meetyMode(s);
  const search = webSearching(s);
  // 듣는 중일 때만 생각 중으로 바꾼다 (말하기, 손 들기가 더 중요하다)
  const mode: ShownMode = base === "listening" && (s.draft || s.think) ? "thinking" : base;
  const speech = showSpeech(s) ? s.speech : undefined;
  const now = plain(speech ? (speech.sentences[speech.index] ?? speech.sentences.at(-1) ?? "") : "");
  const prev = plain(speech && speech.index > 0 ? speech.sentences[speech.index - 1] : "");
  const finals = s.lines.filter((l) => l.final && !l.echo);
  const partial = s.lines.filter((l) => !l.final).at(-1);
  const hands = pendingHands(s);
  const canvasOf = (id: string) => s.shown.find((x) => x.actionId === id)?.spec ?? null;
  // 말하기 전 "왜" 카드: 할 말이 생겨 기다리는 동안 이유와 근거 한 줄
  const q = !speech && mode === "has_something" ? s.queued : undefined;
  // 말 없이 온 캔버스 (자료 찾기, 제안, 두 입장 정리): 지금 말이나 손 든 것에 붙은 게 아니면 따로 보여 준다
  const c = s.canvas;
  const loose = c && c.actionId !== speech?.actionId && !hands.some((h) => h.actionId === c.actionId) && c.actionId !== s.queued?.actionId ? c : undefined;
  const memo = mode === "thinking" && s.think ? { research: s.think.kind === "research", text: plain(s.think.text) } : null;
  return {
    mode,
    meety: base, // 3D 몸짓은 리듀서 상태 그대로 (생각 중은 thinking 속성으로 따로)
    thinking: mode === "thinking",
    text: search ? { title: "찾아보는 중", sub: `"${plain(search)}" 찾는 중` } : memo?.research ? { title: "찾아보는 중", sub: memo.text } : memo ? { title: MODE_TEXT.thinking.title, sub: memo.text } : MODE_TEXT[mode],
    card: speech ? cardOf(s, speech) : null,
    decided: s.cards.length,
    why: q ? { role: roleName(q.kind), text: plain(q.why ?? q.preview), say: q.why ? plain(q.preview) : undefined, evidence: firstLabel(q.evidence) } : null,
    speech: speech ? { now, prev, cut: speech.status === "cut", rest: (speech.rest ?? []).map(plain), role: roleName(speech.kind), why: speech.why ? plain(speech.why) : undefined } : null,
    hands: hands.map((h) => ({ ...h, role: roleName(h.kind), card: canvasOf(h.actionId), preview: plain(h.preview), evidence: h.evidence.map((e) => ({ ...e, label: plain(e.label) })) })),
    shown: loose ? { actionId: loose.actionId, spec: loose.spec, ttlMs: loose.ttlMs } : null,
    // 남의 사설은 받았더라도 안 보인다 (security.md ⑪)
    privates: privatesFor(s, who).map((p) => ({ actionId: p.actionId, to: p.to, role: roleName(p.kind), text: plain(p.text) })),
    lines: s.lines,
    lastHeard: partial ?? finals.at(-1),
    quiet: s.intensity === "low",
    // 미티가 스스로 조용히 있는 까닭 (시간이 모자람, 말이 격해짐, 호스트가 시킴)
    hold: s.quiet ? plain(s.quiet.message) : null,
    participation: s.participation,
    roles: s.roles,
  };
}

// 회의 시계. 한 시간을 넘으면 시:분:초 (멤버 폰은 회의 시작부터 센다)
export const clock = (sec: number) => {
  const two = (n: number) => String(n).padStart(2, "0");
  return sec >= 3600 ? `${Math.floor(sec / 3600)}:${two(Math.floor(sec / 60) % 60)}:${two(sec % 60)}` : `${two(Math.floor(sec / 60))}:${two(sec % 60)}`;
};

// 말과 같이 보여 줄 카드 하나: 두뇌가 이 말에 고른 캔버스(show)가 먼저, 없으면 근거로 화면이 고른다
function cardOf(s: LiveState, speech: NonNullable<LiveState["speech"]>): CanvasSpec | null {
  if (s.canvas && s.canvas.actionId === speech.actionId) return s.canvas.spec;
  return autoCanvas({ evidence: speech.evidence });
}

// 회의 중 알림 문구를 화면 말투로. 리듀서는 참여도 바뀜을 "목소리 님 말로 '하'로 바꿨어요"처럼 적는다
const LEVEL: Record<string, string> = { 하: "미티가 조용히 있을게요. 불러야 말해요.", 중: "미티가 평소처럼 말해요.", 상: "미티가 더 자주 말해요." };
export function noticeText(t: string): string {
  const changed = /'(상|중|하)'로 바꿨어요$/.exec(t);
  if (changed) return LEVEL[changed[1]];
  if (/'상'로 올리자고 했어요/.test(t)) return "미티가 더 자주 말하자는 말이 있었어요. 화면에서 확인해 주세요.";
  return plain(t);
}
