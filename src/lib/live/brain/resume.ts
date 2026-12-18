// 미티 두뇌: resume (11/10 meeting.ts에서 나눔, 동작은 그대로 — docs/plan/brain-structure.md)
import { type Evidence, type Intensity, type RoleKind, type StartMeetingReq, type UtteranceReq } from "../contract";
import { INTENSITY_DIAL, resolveRoles } from "../roles";
import { type Utt } from "../context";
import { type MeetingState } from "../prompts";
import { cleanText } from "../rules";
import { meetings } from "./state";
import type { Candidate, Card, Meeting, OutEvent } from "./state";
import { startMeeting } from "./lifecycle";
import { latestId, realCount } from "./memory";
import { applyDial } from "./turns";
import { onSpeakerNamed } from "./speakers";

// ── 이어받기 (realtime-architecture 4-4, 4번 실시간 세션 요청 11/10) ─────────────────
// 작업자가 죽거나 다시 배포될 때 다른 작업자가 회의를 이어받는다. 오래 남는 것만 JSON으로 두고(durableState),
// 되살릴 때는 그 뒤 이벤트를 판단 없이 적용한다(restoreMeeting). 진행 중이던 대답·미리 만든 대답·타이머·판단 사슬은 버린다.
export interface DurableState {
  v: 1;
  id: string;
  controlToken: string;
  startedAt: number;
  utts: Utt[];
  summary: string;
  summarizedUpTo: number;
  lastSummaryT: number;
  cards: Card[];
  flagged: string[]; // 이미 짚은 결정·사실 id
  spoken: Meeting["spoken"]; // 미티가 한 말
  intensity: Intensity;
  participation: number;
  quietAsked: boolean;
  solo: boolean;
  speakersSeen: string[];
  stateText: string;
  state?: MeetingState;
  proposed: Meeting["proposed"];
  lastConflictAt: number;
  conflictsSpoken: number;
  meetyActedAtUtt: number;
  lastProactiveAt: number;
  cost: number; // 이 회의 모델 비용 누계 (비용 상한이 이어지게)
  calls: number;
  webCalls: number;
  acts: { at: number; ev: OutEvent }[]; // 회의 기록(liveRecordFrom)이 읽는 미티 행동: 말·손들기·따로 알림·합의 카드
  // 11/10 역할 점검 추가 (없던 스냅샷은 그대로 읽힌다): 회의 중 켜고 끈 역할, 든 채 아직 수락·거절 안 된 손
  rolesOverride?: Partial<Record<RoleKind, boolean>>;
  hands?: Hand[];
}
// 든 손: 이어받은 뒤 화면에서 수락하면 같은 actionId로 말한다 (없으면 수락이 404로 떨어지고 미티는 말을 못 했다)
type Hand = { actionId: string; kind: Candidate["kind"]; uttId: number; sentences: string[]; evidence: Evidence[]; nodeIds: string[]; factIds: string[]; why?: string };
const handOf = (c: Candidate): Hand => ({ actionId: c.actionId, kind: c.kind, uttId: c.uttId, sentences: [...c.sentences], evidence: [...c.evidence], nodeIds: [...c.nodeIds], factIds: [...c.factIds], ...(c.why ? { why: c.why } : {}) });
function raisedCand(m: Meeting, h: Hand, at: number) {
  if (m.cands.some((c) => c.actionId === h.actionId)) return;
  m.cands.push({ ...h, state: "raised", said: "", against: "", verified: true, hold: false, queued: false, t: { final: at, delivered: at } });
}
export const RECORD_EVENTS = new Set(["speak", "hand_raise", "private", "change_card"]);

export function durableState(m: Meeting): DurableState {
  return {
    v: 1,
    id: m.id,
    controlToken: m.controlToken,
    startedAt: m.startedAt,
    utts: m.utts.map((u) => ({ ...u })),
    summary: m.summary,
    summarizedUpTo: m.summarizedUpTo,
    lastSummaryT: m.lastSummaryT,
    cards: m.cards.map((c) => ({ ...c, evidence: [...c.evidence] })),
    flagged: [...m.flagged],
    spoken: m.spoken.map((x) => ({ ...x })),
    intensity: m.intensity,
    participation: m.participation,
    quietAsked: m.quietAsked,
    solo: m.solo,
    speakersSeen: [...m.speakersSeen],
    stateText: m.stateText,
    ...(m.state ? { state: m.state } : {}),
    proposed: m.proposed.map((x) => ({ ...x })),
    lastConflictAt: m.lastConflictAt,
    conflictsSpoken: m.conflictsSpoken,
    meetyActedAtUtt: m.meetyActedAtUtt,
    lastProactiveAt: m.lastProactiveAt,
    cost: m.stats.reduce((a, x) => a + x.cost, 0),
    calls: m.stats.length,
    webCalls: m.webCalls,
    acts: m.events.filter((e) => RECORD_EVENTS.has(e.ev.type)),
    ...(m.rolesOverride ? { rolesOverride: { ...m.rolesOverride } } : {}),
    hands: m.cands.filter((c) => c.state === "raised").map(handOf),
  };
}

// 스냅샷 뒤에 적힌 이벤트 (작업자의 live_events: in = 두뇌로 들어온 것, out = 두뇌가 낸 것). 모르는 type은 건너뛴다
export type RestoreEvent = { dir: "in" | "out"; type: string; body: unknown; at?: number };

export function restoreMeeting(setup: StartMeetingReq & { budgetUsd?: number }, state: DurableState, events: RestoreEvent[] = []): Meeting {
  // 맥락(기록·자료)과 미리 만든 말은 회의 시작 때처럼 만든다 — 미리 만든 말은 회의 사이 캐시라 보통 모델을 안 부른다
  const m = startMeeting(setup);
  meetings.delete(m.id);
  m.id = state.id;
  m.controlToken = state.controlToken;
  meetings.set(m.id, m);
  m.startedAt = state.startedAt;
  m.utts = state.utts.map((u) => ({ ...u }));
  m.summary = state.summary;
  m.summarizedUpTo = state.summarizedUpTo;
  m.lastSummaryT = state.lastSummaryT;
  m.cards = state.cards.map((c) => ({ ...c, evidence: [...c.evidence] }));
  m.flagged = new Set(state.flagged);
  m.spoken = state.spoken.map((x) => ({ ...x }));
  if (state.rolesOverride) m.rolesOverride = { ...state.rolesOverride };
  applyDial(m, state.participation, state.intensity);
  m.quietAsked = state.quietAsked;
  m.solo = state.solo;
  m.speakersSeen = new Set(state.speakersSeen);
  m.stateText = state.stateText;
  if (state.state) m.state = state.state;
  m.proposed = state.proposed.map((x) => ({ ...x }));
  m.lastConflictAt = state.lastConflictAt;
  m.conflictsSpoken = state.conflictsSpoken;
  m.meetyActedAtUtt = state.meetyActedAtUtt;
  m.lastProactiveAt = state.lastProactiveAt;
  m.webCalls = state.webCalls;
  m.events = state.acts.map((e) => ({ ...e }));
  for (const h of state.hands ?? []) raisedCand(m, h, Date.now());
  // 비용 누계는 한 줄로 되살린다 (비용 상한이 이어지게)
  if (state.cost > 0) m.stats.push({ role: "watch", model: "restored", ms: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: state.cost });
  if (state.cost >= m.budgetUsd) m.health.budgetHit = true;
  m.stateAtReal = realCount(m);
  m.planAtReal = realCount(m);
  m.openingScheduled = true; // 여는 말을 또 하지 않는다
  for (const e of events) applyRestored(m, e);
  return m;
}

export function applyRestored(m: Meeting, e: RestoreEvent) {
  const at = e.at ?? Date.now();
  if (e.dir === "in" && e.type === "utterance") {
    const r = e.body as UtteranceReq;
    const text = cleanText(r.text ?? "");
    if (!text || m.utts.some((u) => u.id === r.id)) return;
    const tempSpeaker = (r as UtteranceReq & { tempSpeaker?: string }).tempSpeaker;
    m.utts.push({ id: r.id, t0: r.t0, t1: r.t1, text, speaker: r.speaker, ...(r.echo ? { echo: true } : {}), ...(tempSpeaker ? { tempSpeaker } : {}), receivedAt: at });
    m.utts.sort((a, b) => a.id - b.id);
    if (r.speaker) m.speakersSeen.add(r.speaker);
    return;
  }
  // 임시 화자 이름 붙이기 (회의 중 "화자 1은 준영")
  if (e.dir === "in" && e.type === "speaker") {
    const b = e.body as { temp?: string; name?: string };
    if (b?.temp && b.name) onSpeakerNamed(m, b.temp, b.name);
    return;
  }
  if (e.dir !== "out") return;
  const ev = e.body as OutEvent;
  if (RECORD_EVENTS.has(ev.type)) m.events.push({ at, ev });
  if (ev.type === "speak") {
    if (!m.spoken.some((x) => x.actionId === ev.actionId)) m.spoken.push({ actionId: ev.actionId, text: ev.sentences.join(" "), at });
    if (ev.kind !== "ack") m.meetyActedAtUtt = latestId(m);
    if (ev.kind === "conflict") {
      m.conflictsSpoken++;
      m.lastConflictAt = at;
    }
  }
  if ((ev.type === "speak" || ev.type === "hand_raise") && ev.kind === "conflict") for (const x of ev.evidence) if (x.nodeId) m.flagged.add(x.nodeId);
  if (ev.type === "change_card" && !m.cards.some((c) => c.cardId === ev.cardId || c.title === ev.title)) m.cards.push({ cardId: ev.cardId, title: ev.title, ...(ev.from ? { from: ev.from } : {}), to: ev.to, evidence: [...ev.evidence] });
  if (ev.type === "settings" && !ev.pendingConfirm) {
    if (ev.roles) m.rolesOverride = { ...m.rolesOverride, ...ev.roles };
    applyDial(m, ev.participation ?? INTENSITY_DIAL[ev.intensity], ev.intensity);
    m.roles = resolveRoles(m.profile, m.rolesOverride);
    m.quietAsked = ev.intensity === "low";
  }
  // 스냅샷 뒤에 든 손은 되살리고, 그 뒤 말했거나 거둔 손은 내린다
  if (ev.type === "hand_raise") raisedCand(m, { actionId: ev.actionId, kind: ev.kind, uttId: latestId(m), sentences: [ev.preview], evidence: [...ev.evidence], nodeIds: [], factIds: [] }, at);
  if (ev.type === "speak" || ev.type === "cancel") for (const c of m.cands) if (c.actionId === ev.actionId && c.state === "raised") c.state = ev.type === "speak" ? "spoken" : "cancelled";
}
