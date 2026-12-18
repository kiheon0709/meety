// 미티 두뇌: state (11/10 meeting.ts에서 나눔, 동작은 그대로 — docs/plan/brain-structure.md)
import { type ActionKind, type AgendaItem, type AgentEvent, type ChecklistItem, type EndMeetingRes, type Evidence, type Intensity, type MeetingMode, type MeetingVenue, type RoleKind } from "../contract";
import { type Budget, type Profile } from "../roles";
import { type ContextBundle, type Utt } from "../context";
import { type CallStat, type FailKind } from "../llm";
import { type MeetingState, type WatchResult } from "../prompts";
import { type BackchannelKind } from "../rules";
import { emit } from "./runtime";
import { scrubEvent } from "./speak";
import type { AnswerJob, CallDraft, PreAnswer } from "./answer";
import type { StoredThought } from "./proactive";
import type { Held, WebJob, WebLog } from "./web";
import type { LookupLog } from "./lookup";
import type { GroundCarry } from "../ground-shadow";

export type CandState = "preparing" | "ready" | "delivering" | "spoken" | "raised" | "shown" | "cancelled" | "dropped";

// 끼어들기 한 건이 어느 단계에서 얼마나 걸렸는지 (지연 표의 원천)
export interface Timing {
  final: number; // 발화가 두뇌에 도착
  detect?: number; // watch가 어긋남을 알아챔 (앞부분)
  ready?: number; // 대사 준비 끝
  delivered?: number; // speak 또는 hand_raise
  via?: "gap" | "ready" | "respond"; // gap을 받고 말함 / 이미 조용해서 준비되자마자 말함 / 손든 걸 수락
  template?: boolean; // 미리 만든 말을 씀
  verifyMs?: number;
  verifyOk?: boolean;
  lateNo?: boolean; // 이미 말한 뒤 verify가 아니라고 함
}

export interface Candidate {
  actionId: string;
  kind: ActionKind;
  uttId: number; // 이 후보를 만든 발화
  state: CandState;
  said: string;
  against: string;
  nodeIds: string[];
  factIds: string[];
  sentences: string[];
  evidence: Evidence[];
  verified: boolean;
  hold: boolean; // 질문·다시 열자는 제안처럼 애매한 말: 확인(verify)이 끝나야 말한다
  handOnly?: boolean; // 묶음 판단에서 나온 것: 말할 때가 지났으니 손만 든다
  queued: boolean; // 화면에 "할 말이 있어요"를 보냄
  why?: string; // "왜 지금 말하려는지" 한 줄 (queued.why)
  asked?: boolean; // 사람이 직접 청한 말(아이디어 물음에 거듦) — 쿨다운·소리 예산에 안 걸린다 (11/14)
  respoken?: boolean; // 짧게 끊겨서 다시 말하는 후보 (한 번만)
  viaPartial?: boolean; // partial로 미리 찾아 final에 이어 쓴 후보
  urgent?: boolean; // speak.urgent로 보냄 (화면이 안 버림)
  prevConflictAt?: number; // 이 말을 하기 전의 lastConflictAt (끊겨서 다시 말할 때 쿨다운을 돌려주려고)
  cooldownReturned?: boolean; // 끊겨서 다시 말하게 돼 쿨다운을 돌려줬다 (어긋남 쿨다운 셀 때 뺀다)
  staleAfter?: number; // 맞장구 아닌 말이 이만큼 더 지나면 버림 (없으면 STALE_AFTER)
  note?: string; // 버리거나 취소한 이유 (디버그)
  t: Timing;
  // 근거 검사 그림자(MEETY_GROUND=shadow)에서만 실리는 후보 안 칸 (ground-shadow.ts carryGround). 근거 원문, 코드가 붙인 출처 등급, 찾기 결과.
  // 세지 않는 칸(enumerable: false)이라 화면 사건, snapshot, 되살리기, 저장, JSON, 펼침에 안 실린다. 두뇌의 판단은 이 칸을 읽지 않는다
  ground?: GroundCarry;
}

export interface Card {
  cardId: string;
  title: string;
  from?: string;
  to: string;
  evidence: Evidence[];
}

// 회의 상태 (계약 확장): 모델 호출이 실패하거나 비용 상한에 닿으면 화면에 알린다. 그동안에도 회의는 계속된다
// (설정 명령·호출어·회의 끝 말은 모델 없이 동작하고, 녹취는 계속 쌓인다).
//   ok       정상
//   degraded 호출이 실패하기 시작함 (재시도 중)
//   paused   잠깐 판단을 쉼 (연속 실패·속도 제한) — untilMs 뒤 다시
//   down     키가 없거나 인증 실패 — 이번 회의엔 판단 안 함
//   budget   회의 비용 상한에 닿음 — 호출어·말이 많이 겹치는 발화만 판단
export type HealthState = "ok" | "degraded" | "paused" | "down" | "budget";
export type StatusEvent = { type: "status"; state: HealthState; reason?: FailKind | "budget"; untilMs?: number; message: string };
// 맞장구 (1:1에서 사람이 말 사이 쉴 때 "네." — 계약 제안 backchannel {text}, 들어가기 전까지 여기 둔다)
export type BackchannelEvent = { type: "backchannel"; kind: BackchannelKind; text: string; uttId: number };
// 떠올린 생각 메모 (소리 없음 — 계약 제안 think, 화면 S6 state.ts ThinkEvent와 같은 꼴)
export type ThinkEvent = { type: "think"; kind: "idea" | "gap" | "todo" | "research" | "question"; text: string; why?: string };
export type OutEvent = AgentEvent | StatusEvent | BackchannelEvent | ThinkEvent;
export type SpeakEv = Extract<AgentEvent, { type: "speak" }>;
export type PrepareEv = Extract<AgentEvent, { type: "prepare" }>;
// 말로 내보내기는 여기 한 군데 (무엇을 언제 말할지는 두뇌가 정하고, 소리로 내는 건 목소리 엔진 몫).
// 기본은 화면 이벤트(speak·prepare·backchannel) — 다른 목소리 엔진(실시간 음성 모델 등)을 붙이려면 setVoiceSink.
export type VoiceEv = SpeakEv | PrepareEv | BackchannelEvent;
export function setVoiceSink(m: Meeting, sink: ((ev: VoiceEv) => void) | undefined) {
  m.voiceSink = sink;
}
export function voiceOut(m: Meeting, ev: VoiceEv) {
  ev = scrubEvent(m, ev) as VoiceEv;
  if (m.voiceSink) m.voiceSink(ev);
  emit(m, ev); // 기록·화면 자막은 그대로
}

// partial 선판단 한 마디 몫: 본 안정 앞부분·찾은 근거, final이 오면 그 final(아직 final 판단 중인지)
export interface Draft {
  ids: string[];
  text: string;
  n: number;
  lastAt: number;
  judged: number;
  inflight: boolean;
  thinking: boolean;
  final?: { u: Utt; handOnly: boolean };
  usedBy?: string; // final에 이어 쓴 후보 actionId
  baked?: string; // partial 때 미리 굽게 보낸 어긋남 말 (같은 말을 또 안 보낸다)
  // 마지막 partial 판단 (끝났거나 도는 중): final이 이 글과 거의 같으면 final watch를 또 부르지 않고 이 결과를 쓴다
  last?: { text: string; res: Promise<WatchResult | undefined> };
  next?: { text: string; stable: number }; // 판단 중에 온 더 긴 partial (끝나면 바로 본다)
  decided?: string; // 첫 partial 미리 판단 전에 decide가 고른 것 (ignore·backchannel이면 이 마디는 미리 판단 안 함)
}

export interface Health {
  state: HealthState;
  fails: number; // 연속 실패
  pausedUntil: number;
  reason?: FailKind | "budget";
  budgetHit: boolean;
  skipped: number; // 쉬는 동안 판단을 건너뛴 발화 수
}

export interface Meeting {
  id: string;
  controlToken: string; // 화면만 아는 값. 강도 올리기·읽기에 필요 (S9 V5·V6)
  spaceId: string;
  title: string;
  agenda: AgendaItem[];
  participants: string[];
  docIds: string[];
  venue?: MeetingVenue; // 회의 자리 (Discord면 길게 말할 것을 채팅으로, venue.ts)
  intensity: Intensity;
  budgetUsd: number; // 이 회의의 모델 비용 상한
  ctx: ContextBundle;
  health: Health;
  templates: Map<string, string>; // 결정·사실 id → 어긋날 때 할 말
  templatesReady: Promise<void>;
  templateStats?: { targets: number; cached: number; made: number; ms: number; cost: number };
  utts: Utt[];
  summary: string;
  summarizedUpTo: number;
  lastSummaryT: number;
  summarizing: boolean;
  cands: Candidate[];
  flagged: Set<string>; // 이미 짚은(말했거나 손든) 결정·사실 id — 같은 걸 또 짚지 않는다
  lastConflictAt: number; // 마지막으로 어긋남을 말로 짚은 때
  conflictsSpoken: number; // 여는 말 차례
  cards: Card[];
  pendingCard?: { card: Card; uttId: number }; // 제안만 나온 합의 — 다음 한두 마디에서 동의가 나오면 낸다
  spoken: { actionId: string; text: string; at: number }[];
  events: { at: number; ev: OutEvent }[];
  subs: Set<(ev: OutEvent) => void>;
  lastGap: { afterId: number; ms: number; at: number } | null;
  lastSpeechAt: number; // 사람이 말을 시작한 때 (확장 /speech, 없으면 0)
  meetyActedAtUtt: number; // 미티가 마지막으로 말하거나 손든 때의 마지막 발화 번호
  solo: boolean; // 사람 한 명과 하는 회의(1:1) — 호출어 없이도 대답, 손들기 대신 소리, 묶음 안 함
  speakersSeen: Set<string>; // 받아쓰기에 이름이 붙은 화자 (1:1 판단)
  soloLog: { uttId: number; reply: string | null }[]; // 1:1 대답 판단 (null = 대답 안 함)
  answerQ: AnswerJob[]; // 대답 줄 — 한 번에 하나씩, 말한 순서대로 (따로 돌면 끝나는 순서가 뒤섞인다)
  answering: boolean;
  preAnswers: Map<number, PreAnswer>; // partial 안정 글자로 미리 만들기 시작한 대답 (발화 id마다)
  callDrafts: Map<number, CallDraft>; // 부르는 말을 하는 동안 만든 대답 첫 줄 초안 (MEETY_DRAFT=1, 발화 id마다 마지막 것)
  firstPartialAt: Map<number, number>; // 발화마다 첫 partial을 받은 때 (긴 말인지)
  lastPartial: Map<number, string>; // 발화마다 마지막 partial 글 전체(안정 안 된 끝 포함) — 말 끝(gap)에 대답을 미리 시작할 때 쓴다
  lastPartialAt: number; // 아직 final이 안 온 새 말의 partial을 마지막으로 받은 때 (누가 말하는 중인지)
  lastAnsweredUtt: number; // 마지막으로 대답한 발화 — 받침말이 필요한지
  lastAnswerAt: number;
  streamingFor: number; // 대답 글이 흘러오기 시작한(첫 토큰이 온) 발화 — 그러면 받침말은 안 한다
  fillerUtt: number; // 받침말을 낸 발화 — 그 대답의 "한번 찾아볼게요."는 안 말한다(받침말과 겹쳐 두 번 들림)
  answered: Set<number>; // 빠른 부름 길로 이미 대답을 시작한 발화 (watch가 또 대답하지 않게)
  // 물음 없는 부름("미티.", "미티야?", "…정해요, 미티.") 뒤 callFollowMs 안의 다음 말은 호출어가 없어도 그 부름의 물음 (11/14: 번호 하나만 보던 것은
  // 사이에 빈 final·숨소리 마디가 끼면 놓쳤다). text: 물음과 합칠 앞 말(맨 부름이면 빈 글), said: "네?"를 냈나
  awaitCall?: { id: number; until: number; text: string; u: Utt };
  lastFillerAt: number;
  lastFillerText: string; // 마지막 받침말 글 — 같은 것이 잇달아 나오지 않게 (11/14)
  quietAsked: boolean;
  // 능동형 미티 (10/31 기헌 결정)
  state?: MeetingState; // 회의 상태 메모
  stateText: string;
  stateAtReal: number; // 메모를 갱신한 때의 진짜 말 수
  stateBusy: boolean;
  planBusy: boolean;
  planAtReal: number; // 먼저 꺼내기를 마지막으로 본 때의 진짜 말 수
  planDue: string; // 다음 긴 침묵에 먼저 꺼내기를 볼 까닭 (주제 바뀜·몇 마디 지남)
  planSeen?: { id: number; cards: number; at: number }; // 지난 먼저 꺼내기 판단 때 본 마지막 말·카드 수·때 (싼 결정)
  lastProactiveAt: number;
  debateAt: number; // 같은 논쟁 되풀이로 먼저 꺼내기를 본 때 (DEBATE.againMs에 한 번)
  proposed: { text: string; ids: string[]; tag: string }[]; // 미티가 먼저 꺼낸 것 (같은 걸 또 안 꺼내게)
  found: { query: string; lines: string[] }[]; // 뒤에서 찾아본 것
  planLog: { uttId: number; trigger: string; tag: string; text: string | null; note?: string }[];
  openingScheduled: boolean;
  lastBackchannelAt: number;
  voiceSink?: (ev: VoiceEv) => void;
  thoughts: StoredThought[]; // 속생각 저장소 (말 안 한 생각, 10분)


  openingIds: Set<string>; // 여는 말 actionId (미티 말 비중에 안 셈) // 사람이 말·화면으로 강도를 하로 내림 — 1:1이어도 스스로 꺼내는 말은 손들기로
  chain: Promise<void>; // watch는 발화 순서대로 하나씩
  busy: number;
  checklistTimer?: ReturnType<typeof setTimeout>;
  checklistRunning: boolean;
  ended: boolean;
  ending?: Promise<EndMeetingRes>;
  checklist?: ChecklistItem[];
  sessionId?: string;
  stats: CallStat[];
  tokenLog: { uttId: number; fixed: number; summary: number; recent: number }[];
  watchLog: { uttId: number; conflict: boolean; ids: string[]; second?: string; via?: "partial" }[]; // 놓친 걸 나중에 찾아보려고 (via: partial 판단을 final 판단으로 씀)
  decideLog: { uttId: number; decision: string; by: string; ms: number; partial?: boolean }[]; // 앞단 결정(decide)이 무엇을 골랐나 (partial: 첫 미리 판단 전)
  agreeLog: { uttId: number; proposalId: number; found?: boolean }[];
  roleLog: { uttId: number; kind: string; text: string; ids?: string[]; note: string }[]; // watch 역할 후보를 어디로 넘겼나 // 합의 카드 다시 보기 (동의 줄인데 watch가 합의를 못 냄)
  decideStats: CallStat[]; // decide 모델 호출 (role이 watch로 찍혀 와서 m.stats와 따로 둔다 — watch 호출 수에 섞이지 않게. 비용은 cost·byRole.decide·byMeety.shared에 더함. 둘을 한 번씩 합친 것은 runtime.ts allStats, 회의 끝 사용량에는 src/server/usage.ts liveStatsToRecord가 붙인다)
  echoLog: { uttId: number; sim: number; as: "mine" | "echo" | "human" }[]; // echo 표시 말을 어떻게 봤나
  webCalls: number; // 웹 검색을 붙여 부른 횟수 (회의당 상한 WEB.maxPerMeeting)
  webOff?: string; // 계정에서 웹 검색이 꺼져 있는 등 — 이 회의에선 더 안 부른다
  webJobs: WebJob[]; // 찾은(찾는 중인) 웹 검색 — 같은 걸 두 번 찾지 않고, 부름이 찾는 중인 검색에 붙는다
  webHeld: Held[]; // 스스로 찾은 결과(웹·기록)를 말할 차례가 아니라 들고 있는 것 — 다음 긴 침묵에 "아까 그거 찾아봤는데요"
  webLog: WebLog[];
  lookupCalls?: number; // 회의 중 노션에서 찾은 횟수 (lookup.ts, 회의당 상한)
  lookupLog?: LookupLog[];
  oneLineFix?: { from: string; to: string }; // 회의 뒤 한 줄 요약을 바로잡았으면 (fixOneLine)
  // 팀원 역할 (brain-design.md §2): 켜진 역할, 그림자 모드(감지만 하고 안 냄), 자발 소리 예산과 쓴 기록
  mode?: MeetingMode;
  host?: string;
  participation: number; // 참여도 다이얼 0~10
  profile: Profile; // 다이얼이 정한 채널·강도·쿨다운·우선순위·판단 리듬
  rolesOverride?: Partial<Record<RoleKind, boolean>>; // StartMeetingReq.roles (다이얼이 바뀌어도 지킨다)
  roles: Record<RoleKind, boolean>;
  shadow: Set<RoleKind>;
  shadowLog: { at: number; uttId?: number; kind: ActionKind; would: string; text: string }[];
  budget?: Budget; // 팀이 켠 자발 소리 상한 (없으면 횟수 제한 없음)
  voiceLedger: { at: number; cost: number; kind: ActionKind }[];
  batch: Utt[]; // 묶음 판단(참여도 3 이하)으로 모으는 중인 발화
  batchTimer?: ReturnType<typeof setTimeout>;
  pendingBarge?: { cand: Candidate; rest: string[]; bargeId?: number; timer?: ReturnType<typeof setTimeout> }; // 끊김 판정 기다림
  quietNotified: Map<string, number>; // 조용한 멤버 알림을 보낸 때 (사람마다)
  drafts: Map<number, Draft>; // partial 선판단 (발화 id마다)
  partialLog: { uttId: number; stable: number; reason: string }[]; // partial을 왜 건너뛰었나·어떻게 됐나 (채점에서 이유별로 센다)
  lateLog: { uttId: number; note: string }[]; // 판단 시간 상한을 넘긴 말과 어떻게 메웠나
  lastStructureAt: number; // 마지막 갈등 구조 제안
  suggestPending?: { uttId: number; text: string }; // 아이디어를 찾는 말(과 바로 앞 물음) — 다음 말이 막힌 말이거나 오래 조용하면 거든다
  lastSuggestAt: number;
  lastSuggestShownAt: number; // 제안을 실제로 낸 때 (카드·소리)
  researchPending?: { uttId: number; question: string }; // 지식 공백 말 — 다음 말에 답이 없거나 1.5초 조용하면 찾아본다
  lastCardAt: number; // 마지막 리서치 카드 (1분에 1장)
  startedAt: number;
  errors: string[];
}

declare global {
  var __liveMeetings: Map<string, Meeting> | undefined;
}
export const meetings: Map<string, Meeting> = (globalThis.__liveMeetings ??= new Map());

export function getMeeting(id: string): Meeting | undefined {
  return meetings.get(id);
}

// 서버를 내리거나 시험이 끝날 때: 열린 회의의 타이머를 멈추고 더 판단하지 않게 한다 (정리로 넘기지는 않음)
export function shutdownMeetings() {
  for (const m of meetings.values()) {
    clearTimeout(m.checklistTimer);
    m.ended = true;
    m.subs.clear();
  }
  meetings.clear();
}

// 사이에 발화가 이만큼 더 쌓이면 주제가 넘어갔다고 본다
export const STALE_AFTER = 2;
// 음성 서버는 gap을 1500ms까지만 보낸다. 그 뒤로도 새 발화가 없으면 이만큼은 계속 조용하다고 본다.
// 그 사이 누가 말을 시작했으면 화면이 /speech로 알려 주거나(확장), 미티 소리가 겹치면 barge_in으로 끊긴다.
export const GAP_FRESH_MS = 6000;
// 시간 값 (시험에서 바꿔 끼운다)
export const TIMING = {
  // 말로 짚은 뒤 이 시간 안에 또 어긋남이 나오면 말하지 않고 손만 든다
  cooldownMs: 20_000,
  // 합의 카드가 나온 뒤 회의 중 체크리스트를 다시 만들기까지 기다리는 시간 (몰아서 한 번)
  checklistDelayMs: 3000,
  // 장애: 연속 이만큼 실패하면 쉰다, 처음 쉬는 시간(실패가 이어지면 두 배씩), 가장 오래 쉬는 시간
  failsToPause: 3,
  pauseMs: 10_000,
  pauseMaxMs: 60_000,
  // 연결 끊김("Connection error")이면 이만큼 뒤 한 번 더 — 와이파이가 잠깐 바뀌는 몇 초는 SDK 재시도(곧바로)로 못 넘는다 (11/2 실제 녹음)
  netRetryMs: 2_000,
  // partial 선판단 (다이얼 7 이상): 켜기 전엔 끈다 — RS 실제 시각 재생으로 오탐이 안 느는지 본 뒤 켠다 (brain-design §2-7)
  // 어긋남 미리 판단: 기본 켬(LIVE_PARTIAL=0으로 끔), 다이얼 5 이상 — 녹음에서 미티가 말할 틈이 0.7초뿐이라 final 0.4초 안에 말해야 끝까지 들린다(S6 시나리오 A)
  partialEnabled: process.env.LIVE_PARTIAL !== "0",
  // 앞단 결정(src/lib/ai/decide.ts): final마다 watch 전에 작은 모델로 "볼 게 없음(ignore)·맞장구"를 갈라 watch를 건너뛴다. MEETY_DECIDE=0이면 끔(전과 같음)
  // 2번 라우팅: DeepSeek V4.1 Flash, 대본 67줄 놓침 0, 실제 회의 27% 건너뜀, 결정 p50 0.34초 (routing-results.md decide 절)
  // 11/10 6차 비용에서 끔: decide 한 번이 $0.00036(캐시 0)으로 watch의 3.4배였다.
  // 11/10 낮 다시 켬(MEETY_DECIDE=0이면 끔, 2번 라우팅): 확정 항목을 system으로 옮겨 캐시 77%, 같은 입력 값이 64% 줄었다(decide.ts)
  decide: process.env.MEETY_DECIDE !== "0",
  decideMs: 400, // 이 안에 못 정하면(실패 포함) 지금처럼 watch
  // 첫 partial 미리 판단 전에도 decide (11/10 지휘 결정). RS 실제 멘토링 watch 42번 중 약 22번이 partial 미리 판단이라 final만으론 1.1에 못 간다. MEETY_DECIDE_PARTIAL=0이면 끔
  decidePartial: process.env.MEETY_DECIDE_PARTIAL !== "0",
  // watch 출력의 역할 후보(roles)를 역할별 길로 넘긴다 (11/10 11차). MEETY_WATCH_ROLES=0이면 무시
  watchRoles: process.env.MEETY_WATCH_ROLES !== "0",
  // 먼저 꺼내기 앞 싼 결정 (12차): on이면 새 거리(역할 후보·새 합의·보관된 생각·발산 침묵)가 없을 때 Sonnet을 안 부름, shadow는 세기만, off는 전처럼
  planGate: (process.env.MEETY_PLAN_GATE ?? "on") as "on" | "shadow" | "off",
  partialDial: 5,
  fillerMs: 0, // 부름 대답이 이만큼 안 나오면 받침말 — 첫 토큰이 0.8초 밑으로 오는 일이 없어(scripts/live-latency.ts) final에서 바로 (목표 말 끝→받침말 0.4초)

  agent: process.env.LIVE_AGENT ? process.env.LIVE_AGENT !== "0" : !process.env.VITEST, // 능동형: 상태 메모·먼저 꺼내기·여는 말·맞장구 (시험에선 켜는 시험만)
  // 진짜 말 이만큼마다 상태 메모 갱신. 11/10: 6 → 12 (RF 71분에 요약과 합쳐 summarize 148번 $0.070, 메모 몫을 반으로). 품질은 측정 세션이 잰다
  stateEvery: 12,
  paceScale: 1,
  openingDelayMs: 1500, // 화면이 붙고 이만큼 뒤에 여는 말 (그 사이 누가 말하면 안 함)
  backchannelAgainMs: 20_000,
  turnMin: 0.5,
  turnWaitMs: 1500, // 1:1에서 말 끝이 애매하면 이만큼 더 듣고 대답
  // 부름 대답 첫 구(쉼표·물음표 뒤, 또는 10자 넘은 어절 경계)를 첫 줄이 다 오기 전에 speak. 11/10 켬: 첫 문장 끝까지 0.56초를 기다리지 않게 (LIVE_PHRASE_SPEAK=0으로 끔)
  phraseSpeak: process.env.LIVE_PHRASE_SPEAK !== "0",
  nudgeMergeMs: 3000,
  // 부름·1:1 말이면 partial 안정 글자로 대답을 미리 만들기 시작 — 꺼 둠: 부름 실제 음성(WV)에서 5번 시작해 4번 버림
  // (물음 내용이 말 끝에 와서 안정 글자가 final을 못 덮음), 이득 거의 없이 Sonnet 한 번씩 더. 긴 1:1 말에서 다시 잴 것
  preAnswer: process.env.LIVE_PRE_ANSWER === "1",
  // 1:1에서 말이 이만큼 넘게 이어지면(첫 partial부터) 그때만 미리 만들기 — LIVE_PRE_ANSWER_LONG=1로 켬 (RS 1:1로 잼)
  preAnswerLong: process.env.LIVE_PRE_ANSWER_LONG === "1",
  preAnswerLongMs: 5000,
  // 부름 대답 미리 시작 (11/10 켬, LIVE_PRE_CALL=0으로 끔): 말 끝(gap 300, final보다 약 0.28초 앞)이나 안정 글자가 말한 데까지 따라왔을 때
  // 부르는 꼴이면 첫 문장(lead 줄, Haiku)을 미리 만들기 시작하고, final이 같은 말이면 그걸 바로 낸다. 다르면 버린다(Haiku 한 번 값)
  preCall: process.env.LIVE_PRE_CALL !== "0",
  // 받침말 미리 (11/13 지연 500ms, 기본 끔): 지휘가 speech_end에서 넘긴 마지막 partial로 final 전에 받침말 (answer.ts earlyAck)
  earlyAck: process.env.MEETY_EARLY_ACK === "1",
  earlyPre: process.env.MEETY_EARLY_PRE === "1", // 받침말 미리 때 대답도 미리 시작 (버리는 호출이 많아 기본 끔)
  // 말하는 동안 첫 줄 초안 (11/14 call-answer, 기본 끔): 부르는 말의 partial이 자랄 때마다 대답 첫 줄만 빠른 모델로 써 두고(목소리도 미리 굽기),
  // 말 끝(speech_end)이나 final이 그 초안의 입력 + 짧은 꼬리면 받침말 대신 그 줄을 바로 말한다. 나머지는 final로 이어서 (answer.ts maybeDraft)
  draft: process.env.MEETY_DRAFT === "1",
  fastFirst: process.env.LIVE_FAST_FIRST !== "0", // 부름 대답 첫 문장은 Haiku, 나머지는 Sonnet — WV 말 끝→첫 문장 가운데 2.22 → 1.41초
  splitSpeak: process.env.LIVE_SPLIT_SPEAK !== "0", // 대답 첫 문장이 나오면 바로 speak, 나머지는 다음 speak(새 actionId)로 — 화면이 speak를 줄 세워 차례로 튼다(S6 d14c949)
  fillerAgainMs: 5000, // 받침말은 이 사이에 한 번만
  // 물음 없는 부름 뒤 다음 말을 그 부름의 물음으로 잇는 시간 (부름 final부터). "네?"를 듣고 물음을 떠올려 말을 시작하기까지 넉넉히 (11/14 call-answer)
  callFollowMs: Number(process.env.MEETY_CALL_FOLLOW_MS ?? 8000),
  // "…정해요, 미티."처럼 물음이 없는 뒤 부름: 이만큼 기다려 다음 말이 시작(partial)되지 않으면 그 말만으로 대답한다
  callHoldMs: 1200,
  partialGapMs: 0, // 한 번에 하나만 돌리니(판단 중이면 건너뜀) 따로 간격은 안 둔다
  // 판단 시간 상한: final 뒤 이만큼 지나도 watch가 안 끝났으면(앞 판단에 막힘·API 꼬리) 미리 판단 결과나 사슬 밖 새 watch로 메운다 (10/31 S6 A2 5번 중 1번 17.9초). 0이면 끔
  judgeCapMs: 2000,
  lateWatchMs: 3000, // 사슬 밖 새 watch의 시간 상한 (다시 보내기 없음)
  // 제안: 아이디어를 찾는 말 뒤 gap 1500이 오고 이만큼 더 조용하면 거든다 (03: "15초 이상 침묵"보다 짧게 [제안])
  suggestWaitMs: 5000,
  // 묶음 판단: 첫 발화를 모은 뒤 이만큼 지나면 긴 침묵이 없어도 본다
  batchMaxMs: 45_000,
  batchGapMs: 800, // 묶음 판단을 푸는 쉼 (전엔 1500 — 음성 서버가 말 시작을 더 빨리 잡은 뒤 1.5초 쉼이 거의 안 옴)
  // 끊긴 뒤 끊은 말(utterance.barge)을 이만큼 기다린다. 안 오면 잡음으로 보고 다시 말한다
  bargeWaitMs: 3000,
  // 리서치: 물음 뒤 gap 1500이 오고 이만큼 더 조용하면 찾아본다 (아는 사람이 먼저 답할 틈)
  researchWaitMs: 1500,
  // 스스로 꺼내는 말의 예고 시간: 화면이 "왜" 카드(queued)를 보여 준 뒤 이만큼 조용하면 재생 (brain-design §3-1) [제안]
  leadMs: { high: 800, mid: 1200 } as Record<Exclude<Intensity, "low">, number>,
  // 회의 하나의 모델 비용 상한($). 넘으면 감시를 줄이고 알린다. 실제 1시간 회의는 약 $0.11
  budgetUsd: Number(process.env.LIVE_MEETING_BUDGET_USD) || 1,
};
// 회의 시작 때 미리 말을 만들어 둘 항목 수 상한
export const TEMPLATE_MAX = 80;
