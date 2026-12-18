// 미티 발언권 문 (docs/pipeline/target.md 2절, 5절, 9절 2행과 3행, 10절 S0).
// 순수 함수 하나다. 시각은 입력이 들고 오고, Date.now도 타이머도 모듈 상태도 없다.
// 0단계(S0)에서는 동작을 정하지 않는다. floor-shadow.ts가 지금 두뇌(turns.ts, speak.ts) 옆에 그림자로 붙여
// "지금 두뇌라면 무엇을 했을지"와 견준다(MEETY_FLOOR=shadow). 그래서 숫자는 모두 설정값이고, 지금 코드의 값(CURRENT)과
// 목표 구조의 시작값(TARGET, 15절을 얹은 것) 두 벌을 내보낸다. 논리 안에는 숫자를 박지 않는다.
//
// 일곱 역할(conflict, owner_gap, research, feedback, structure, quiet_member, suggest)이 모두 같은 문을 지난다.
// 역할 이름은 입력에 없다. 역할마다 다른 것은 후보의 꼴(roles.ts channelFor가 준 것)과 낡음 문턱(staleAfter)뿐이고
// 그것은 부르는 쪽이 넣는다. 부름 답은 이 문이 막지 않는다 (target.md 4-1). 넣으면 pass로 그대로 나간다.
import type { Intensity } from "./contract";

// ── 꼴과 사다리 ─────────────────────────────────────────────
// 후보가 서 있는 꼴. 소리, 손 들기, 카드, 한 사람에게만 가는 사설
export type FloorForm = "sound" | "hand" | "card" | "private";
// 사다리의 칸: 꼴 넷과 저장 칸, 버림
export type FloorRung = FloorForm | "save" | "drop";
// 문이 내린 결정
//   pass   문이 막지 않는 길(부름 답, 화면에서 수락한 손, 지금 두뇌의 바로 말하기)
//   sound, hand, card, private   그 꼴로 지금 나간다
//   wait   지금 칸에서 기다린다 (retry가 언제 다시 볼지 알려 준다)
//   save   저장 칸에 둔다. 안건 경계, 발표 끝, 회의 끝에 다시 본다
//   drop   버린다
export type FloorAct = "pass" | FloorForm | "wait" | "save" | "drop";

// 사다리는 아래로만 간다: 소리 → 손 → 카드 → 저장. 사설은 카드와 같은 높이의 다른 줄이고 저장으로만 내려간다
export const RUNG: Readonly<Record<FloorRung, number>> = { sound: 0, hand: 1, card: 2, private: 2, save: 3, drop: 4 };
export function nextRung(form: FloorForm): "hand" | "card" | "save" {
  return form === "sound" ? "hand" : form === "hand" ? "card" : "save";
}

// ── 발언권의 상태 ────────────────────────────────────────────
//   human         사람 차례 (말하는 중이거나, 쉼이 아직 짧거나 낡음)
//   gap           틈이 열림
//   meety         미티가 말하는 중 (들림 보고가 생긴 뒤에만 안다)
//   handed        차례가 다른 사람에게 넘어감 (누가 특정한 사람에게 물음)
//   quiet         조용히 (강도 하, "끼어들지 마")
//   presentation  발표 꼴 (한 사람이 길게, 또는 상태 단계가 발표나 절차)
export const FLOOR_STATES = ["human", "gap", "meety", "handed", "quiet", "presentation"] as const;
export type FloorState = (typeof FLOOR_STATES)[number];

// ── 까닭 코드 (닫힌 목록) ─────────────────────────────────────
// 결정 하나에 코드 하나다. 나간 결정도 코드가 있다. 앞의 다섯은 나감, 나머지는 참음이다.
// 참음 이름은 target.md 3절의 이름을 그대로 쓰고, 3절에 없는 것만 끝에 더했다.
export const FLOOR_CODES = [
  // 나감
  "gap_open", // 틈이 열려 소리로 나감 (스스로 내는 소리로 가는 유일한 이동)
  "form", // 역할 꼴 그대로 나감 (손, 카드, 사설), 또는 든 손을 그대로 둠
  "call_answer", // 부름 답. 문이 막지 않는다 (4-1)
  "accepted", // 화면에서 수락한 손, "미티 말해 봐". 사람이 차례를 준 것
  "direct", // 지금 두뇌가 문 없이 바로 말하는 길(여는 말, 1:1 먼저 꺼내기, sayNow). CURRENT에서만
  // target.md 3절의 이름
  "speaking", // 사람이 말하는 중
  "handed", // 남에게 넘어간 차례
  "cooldown",
  "cap", // 팀 소리 상한, 30분 소리 상한
  "stale_think", // 뒤처진 생각
  "stale_agenda", // 안건이 바뀜
  "said_by_human", // 사람이 같은 말을 함
  "replaced", // 장부에서 더 새 후보로 바뀜
  "role_off",
  "muted", // 조용히
  "check_fail", // 근거 검사나 확인 실패
  "post_answer", // 부름에 답한 뒤 사람 발언 몇 개 동안
  "judge_failed", // 판단 호출이 깨지거나 늦음 (판단 실패가 헛나섬이 되지 않게)
  "no_ticket", // 표 없이 내보냄 (emit 쪽이 쓴다. decideFloor는 내지 않는다)
  "phase_hold", // 발표나 멘토 설명 중
  "stale_turns", // 발언 수로 낡음 (지금 expireStale, 역할 빈칸 3)
  // 3절에 없어 더한 이름
  "no_gap", // 아무도 말하지 않지만 틈이 모자라거나 낡음
  "meety_speaking", // 미티가 말하는 중
  "slot", // 소리 슬롯 맨 앞이 아님 (frontReady)
  "verify_pending", // 확인을 기다림 (hold, 손은 확인 뒤에만)
  "late_batch", // 묶음 판단에서 나와 말할 때가 지남 (handOnly)
  "burst", // 보이는 것의 몰림 막이
  "hand_expired", // 손 들기 만료 뒤 카드로
  "sound_wait", // 소리 대기 시간 안전판
  "card_wait", // 카드 대기 시간 안전판
  "cut_respeak", // 나가던 소리가 끊김. 다음 틈에 한 번 더 말한다 (기다림)
  "cut_drop", // 나가던 소리가 끊김. 다시 말하지 않는다 (나머지는 자막)
  "lowered_stale", // 이미 낸 것을 낮추려 했는데 낸 지 오래됨
] as const;
export type FloorCode = (typeof FLOOR_CODES)[number];
export const OUT_CODES: ReadonlySet<FloorCode> = new Set<FloorCode>(["gap_open", "form", "call_answer", "accepted", "direct"]);

// ── 다시 볼 때 ───────────────────────────────────────────────
// on: 무슨 일이 생기면 다시 보나. at: 그 일이 없어도 이 시각에는 다시 본다 (시간 안전판, 손 만료)
export type RetryOn = "gap" | "utterance" | "verify" | "boundary" | "meety_done" | "time";
export interface FloorRetry {
  on: RetryOn;
  at?: number;
}

// ── 설정 ─────────────────────────────────────────────────────
// null인 칸은 그 규칙을 끈다. CURRENT는 지금 코드에 짝이 없는 규칙을 모두 끈다.
export interface FloorConfig {
  name: string;
  // 스스로 내는 소리의 틈 (강도별). low는 mid 값을 쓴다 (turns.ts neededGap과 같게)
  gapMs: Readonly<Record<Exclude<Intensity, "low">, number>>;
  // 마지막 말이 안 끝난 것 같을 때의 틈
  unfinishedGapMs: number;
  // 받은 틈을 이만큼 지나도 새 말이 없으면 계속 조용하다고 본다
  gapFreshMs: number;
  // 아직 아무도 말하지 않은 회의 첫머리를 틈으로 본다 (지금은 sayNow로 문을 건너뛴다)
  silentStartIsGap: boolean;
  // 열려 있는 발언의 중간 글이 있으면 틈이 아니다
  partialBlocks: boolean;
  // 스스로 꺼낸 말 뒤 쉬는 시간과 다이얼 배율 표 [이 다이얼 이하면, 배율]
  cooldownMs: number;
  cooldownScale: ReadonlyArray<readonly [number, number]>;
  // 맞장구 아닌 말이 이만큼 넘게 지나면 소리와 손 후보를 버린다 (후보가 staleAfter를 주면 그 값)
  staleTurns: number;
  // 사람 차례에도 손을 드나 (지금은 듦), 조용히에서 손을 드나 (지금은 듦)
  handWhileSpeaking: boolean;
  handWhileQuiet: boolean;
  // 사설도 틈이나 안건 경계를 기다리나
  privateNeedsGap: boolean;
  // 남에게 물은 뒤 그 사람의 발언이 닫히거나 이만큼 조용할 때까지 기다림
  handedWaitMs: number | null;
  // 발표 꼴: 한 사람이 이만큼 이어 말함, 또는 최근 shareWindowUtts 발화 가운데 한 사람 몫이 share 이상.
  // 몫 규칙은 참석자가 shareMinParticipants 이상일 때만 쓴다 (15-8: 두 사람 회의에서는 늘 넘는다)
  presentation: { monologueMs: number; share: number; shareWindowUtts: number; shareMinParticipants: number } | null;
  // 미티가 말하는 중이면 소리와 손을 기다리게 하나 (들림 보고가 있어야 안다)
  meetyBlocks: boolean;
  // 부름에 답한 뒤 사람 발언 이만큼 동안 스스로 내는 소리와 손 금지.
  // 15-7: 설정을 받는 짧은 말(ack)은 부름 답이 아니다(입력 humanUttsSinceAnswer의 정의). 1:1에서는 금지하지 않고 카드로 내리기만 한다
  postAnswerUtts: number | null;
  // 스스로 내는 소리 상한: windowMs 안에 다이얼별 횟수 [이 다이얼 이상이면, 횟수]
  soundCap: { windowMs: number; byDial: ReadonlyArray<readonly [number, number]> } | null;
  // 보이는 것(소리, 손, 카드)의 몰림 막이: windowMs 안에 max개. 넘치면 저장 칸
  burst: { windowMs: number; max: number } | null;
  // 든 손을 이만큼 뒤에 내리고 다시 검사한 뒤 카드로
  handExpiryMs: number | null;
  // 시간 안전판: 소리와 손이 이만큼 못 나가면 카드로, 카드와 사설이 이만큼 못 나가면 저장 칸으로
  soundWaitMs: number | null;
  cardWaitMs: number | null;
  // 뒤처진 생각: basedOn 뒤 사람 발언이 noVoiceAfter 넘으면 소리와 손 금지, dropAfter 넘으면 버림
  staleThink: { noVoiceAfter: number; dropAfter: number } | null;
  // 안건 id가 바뀌면 버림
  dropOnAgendaChange: boolean;
  // 지금 두뇌의 바로 말하기(sayNow로 내는 여는 말과 1:1 먼저 꺼내기)를 문 밖으로 둔다
  directBypass: boolean;
  // 나가던 소리가 사람에게 끊겼을 때: 들린 길이가 이만큼 아래이고 남은 문장이 있으면 다음 틈에 한 번 더 말한다. null이면 다시 말하지 않는다
  respeakUnderMs: number | null;
  // 이미 낸 것을 한 칸 낮춰 다시 낼 때(소리로 낸 어긋남을 손으로): 낸 지 이만큼 지났으면 버린다. 이 길의 낡음은 발언 수가 아니라 시간이다
  loweredFreshMs: number | null;
}

// 지금 코드가 쓰는 값. 그림자로 돌릴 때 지금 두뇌와 같은 답을 내게 한다.
// 숫자마다 출처를 적었다. tests/live/floor.test.ts가 이 값들이 지금 코드의 값과 같은지 본다.
export const CURRENT: FloorConfig = {
  name: "current",
  gapMs: { high: 300, mid: 800 }, // contract.ts GAP_MS
  unfinishedGapMs: 1500, // turns.ts neededGap의 1500
  gapFreshMs: 6000, // state.ts GAP_FRESH_MS
  silentStartIsGap: false, // 짝 없음 (여는 말은 sayNow로 문을 건너뛴다)
  partialBlocks: false, // silentEnough는 중간 글을 안 본다 (화면의 /speech가 lastSpeechAt을 채운다)
  cooldownMs: 20_000, // state.ts TIMING.cooldownMs
  cooldownScale: [
    [4, 1.5],
    [6, 1],
    [8, 0.6],
    [10, 0.4],
  ], // roles.ts profileOf cooldownScale
  staleTurns: 2, // state.ts STALE_AFTER
  handWhileSpeaking: true, // turns.ts tryDeliver는 손 채널이면 틈을 안 보고 손을 든다
  handWhileQuiet: true, // turns.ts tryDeliver는 강도 하면 손을 든다
  privateNeedsGap: false, // team-roles.ts checkQuiet는 바로 낸다
  handedWaitMs: null, // 짝 없음
  presentation: null, // 짝 없음 (m.mode가 발표여도 문은 그대로, 먼저 꺼내기 고리만 쉰다)
  meetyBlocks: false, // 짝 없음 (두뇌는 화면이 지금 소리를 내는지 모른다)
  postAnswerUtts: null, // 짝 없음
  soundCap: null, // 짝 없음 (팀이 켠 소리 상한은 입력 teamBudgetOk로 따로 온다)
  burst: null, // 짝 없음 (리서치 1분, 제안 2분 같은 역할별 간격은 역할 쪽에 있다)
  handExpiryMs: null, // 짝 없음
  soundWaitMs: null, // 짝 없음 (준비된 소리는 낡을 때까지 기다린다)
  cardWaitMs: null, // 짝 없음
  staleThink: null, // 짝 없음 (생각층이 없다)
  dropOnAgendaChange: false, // 짝 없음
  directBypass: true, // speak.ts sayNow
  respeakUnderMs: 2000, // turns.ts RESPEAK_UNDER_MS (onBarge canRespeak)
  loweredFreshMs: 15_000, // speak.ts KEEP_AS_HAND_MS (keepConflictAsHand)
};

// 목표 구조의 시작값 (target.md 5절 표에 15절을 얹은 것). 표시가 "빌린 값"이나 "미티에서 재야 함"인 칸이 많다.
export const TARGET: FloorConfig = {
  name: "target",
  gapMs: { high: 1500, mid: 1500 }, // 5절 스스로 내는 소리의 틈 1.5초
  unfinishedGapMs: 1500, // 5절에 따로 없다. 틈 1.5초와 같게 둔 시작값
  gapFreshMs: 6000, // 지금 값 그대로
  silentStartIsGap: true, // 여는 말도 문을 지나게 한다
  partialBlocks: true, // 5절 "열려 있는 발언의 중간 글도 본다"
  cooldownMs: 20_000, // 5절 쿨다운: 지금 값에 다이얼 배율
  cooldownScale: CURRENT.cooldownScale,
  staleTurns: 2, // 5절 낡음(발언 수): 지금 값
  handWhileSpeaking: false, // 3절 "소리와 손은 틈 열림"
  handWhileQuiet: false, // 조용히에서는 카드로
  privateNeedsGap: false, // 15-3: 사설은 소리가 아니라서 틈을 기다리지 않는다 (3절의 "안건 경계나 틈"을 뺐다)
  handedWaitMs: 4000, // 5절 남에게 물은 뒤 기다림 4.0초
  presentation: { monologueMs: 40_000, share: 0.7, shareWindowUtts: 10, shareMinParticipants: 3 }, // 5절 발표 꼴 40초, 70~80%의 아래 끝. 창 10발화는 정한 시작값. 15-8 참석자 셋 이상
  meetyBlocks: true,
  postAnswerUtts: 3, // 5절 부름에 답한 뒤 사람 발언 3개 (15-7: 1:1은 카드로)
  soundCap: {
    windowMs: 30 * 60_000,
    byDial: [
      [8, 6],
      [0, 3],
    ],
  }, // 5절 30분에 다이얼 5는 3번, 8은 6번 (5 아래도 3번으로 둠)
  burst: { windowMs: 120_000, max: 3 }, // 5절 2분에 3개
  handExpiryMs: 60_000, // 5절 손 들기 만료 60초
  soundWaitMs: 30_000, // 5절 소리 대기 30초
  cardWaitMs: 90_000, // 5절 카드 대기 90초
  staleThink: { noVoiceAfter: 2, dropAfter: 4 }, // 5절 뒤처진 생각
  dropOnAgendaChange: true, // 5절 낡음(사건) 안건 id가 바뀜
  directBypass: false,
  respeakUnderMs: 5000, // 5절 끊김 복구: 2초 아래는 처음부터, 2~5초는 끊긴 문장부터 한 번. 5초를 넘으면 나머지는 자막
  loweredFreshMs: 15_000, // 5절에 따로 없다. 지금 값 그대로
};

// ── 입력 ─────────────────────────────────────────────────────
// 부르는 쪽이 지금 두뇌의 값을 그대로 옮겨 넣는다. 어느 칸이 어디서 오는지는 floor.test.ts 위 주석과 보고 표에 있다.
// 선택 칸은 비우면 아래 기본값이다.
export interface FloorInput {
  now: number;
  id?: string; // 후보 actionId (표에 쓴다)
  path?: "self" | "call" | "accepted" | "direct"; // 기본 self (스스로 꺼내는 후보)
  // 지금 서 있는 꼴. 소리 슬롯 후보(VOICE_COST가 있는 역할)는 chan(m, kind)가 "hand"면 hand, 아니면 sound다.
  // 다이얼을 바꿔 채널이 카드나 꺼짐이 되어도 지금 두뇌(turns.ts:49, 111)는 그 후보를 소리로 낸다. 그 밖의 후보만 채널을 그대로 옮긴다
  // (tests/live/floor/today.ts formFor)
  form: FloorForm;
  readyAt?: number; // 준비된 때 (c.t.ready). 시간 안전판이 센다
  raisedAt?: number; // 이미 든 손이면 든 때
  front?: boolean; // 소리 슬롯 맨 앞인가 (frontReady). 기본 true
  // 후보
  verified?: boolean;
  hold?: boolean; // 확인이 끝나야 말할 애매한 말
  handOnly?: boolean; // 묶음 판단에서 나옴
  asked?: boolean; // 사람이 직접 청한 말. 쿨다운과 상한에 안 걸린다
  roleOn?: boolean; // 기본 true
  checkFailed?: boolean;
  saidByHuman?: boolean;
  replaced?: boolean;
  judgeFailed?: boolean;
  turnsSince?: number; // 후보를 만든 발화 뒤 맞장구 아닌 말 수
  staleAfter?: number; // 후보마다의 낡음 문턱 (없으면 cfg.staleTurns)
  thinkLag?: number; // 생각층 basedOn 뒤 사람 발언 수
  agendaChanged?: boolean;
  // 자리
  intensity: Intensity;
  participation: number; // 다이얼 0~10
  quiet: boolean; // speak.ts quiet(m)
  gap: { afterId: number; ms: number; at: number } | null; // m.lastGap
  lastRealId: number; // latestRealId(m)
  lastSpeechAt: number; // m.lastSpeechAt
  partialOpen?: boolean; // 열려 있는 발언의 중간 글이 있음 (speakingAfter)
  lastUnfinished?: boolean; // 마지막 진짜 말이 안 끝난 꼴 (isUnfinished)
  meetySpeaking?: boolean;
  handed?: { at: number; answered: boolean } | null;
  phase?: string; // 상태 단계 (presentation, procedure면 발표 꼴)
  monologueMs?: number; // 지금 화자가 이어 말한 시간
  topShare?: number; // 최근 발화 가운데 가장 많이 말한 사람 몫 (0~1)
  boundary?: boolean; // 지금이 안건 경계
  // 마지막 부름 답 뒤 사람 발언 수 (답한 적 없으면 비움). 15-7: 설정을 받는 짧은 말(ack)은 부름 답으로 세지 않는다.
  // 그림자는 m.lastAnsweredUtt에서 센다. 그 값은 부름 답 길(answer.ts)만 올리고 설정 대답(utterance.ts의 ack)은 안 올린다
  humanUttsSinceAnswer?: number;
  solo?: boolean; // 1:1 회의 (speak.ts m.solo)
  participants?: number; // 참석자 수 (발표 꼴의 몫 규칙, 15-8). 비우면 몫 규칙을 안 쓴다
  // 이미 나간 것
  // cut: 나가던 미티 소리가 사람에게 끊김 (turns.ts onBarge). playedMs는 들린 길이(모르면 비움), restLeft는 남은 문장이 있나,
  //      respoken은 이미 한 번 다시 말한 것인가. 이 입력이 있으면 결정은 다시 말할 때까지 기다림(cut_respeak)이나 버림(cut_drop)뿐이다
  cut?: { playedMs?: number; restLeft: boolean; respoken: boolean };
  // lowered: 이미 낸 것을 form으로 한 칸 낮춰 다시 냄 (speak.ts keepConflictAsHand). at은 처음 낸 때. 발언 수로 낡지 않고 시간으로 낡는다
  lowered?: { at: number };
  // 쿨다운과 상한
  cooldownSince?: number; // 쿨다운을 세기 시작한 때 (turns.ts cooldownFrom). 기본 0
  teamBudgetOk?: boolean; // 팀이 켠 소리 상한이 남았나 (turns.ts canSpend). 기본 true
  recentSounds?: readonly number[]; // 스스로 낸 소리의 때
  recentVisible?: readonly number[]; // 보인 것(소리, 손, 카드)의 때
}

export interface FloorDecision {
  act: FloorAct;
  form: FloorRung; // 결정 뒤 후보가 서 있는 칸 (wait이면 기다리는 칸, pass면 들어온 꼴)
  code: FloorCode;
  retry: FloorRetry | null;
  state: FloorState; // 결정할 때의 발언권 상태 (기록용)
}

// ── 이동 표 ──────────────────────────────────────────────────
// 칸의 값: go(그 꼴로 나감, 아래 관문을 지난 뒤), wait(그 칸에서 기다림), down(한 칸 내려가 다시 봄), save(저장 칸).
// 설정에 따라 갈리는 칸은 { when, then, else }로 적었다.
// 소리 줄에서 go는 gap 행 하나뿐이다. 사람 차례, 넘어간 차례, 조용히에서 스스로 내는 소리로 가는 이동은 없다.
export type FloorCell = "go" | "wait" | "down" | "save";
type Switch = "handWhileSpeaking" | "handWhileQuiet" | "privateNeedsGap";
export type FloorCellRule = FloorCell | { when: Switch; then: FloorCell; else: FloorCell };
const privateCell: FloorCellRule = { when: "privateNeedsGap", then: "wait", else: "go" };
export const FLOOR_TABLE: Readonly<Record<FloorState, Readonly<Record<FloorForm, FloorCellRule>>>> = {
  gap: { sound: "go", hand: "go", card: "go", private: "go" },
  human: { sound: "wait", hand: { when: "handWhileSpeaking", then: "go", else: "wait" }, card: "go", private: privateCell },
  meety: { sound: "wait", hand: "wait", card: "go", private: privateCell },
  handed: { sound: "wait", hand: "wait", card: "go", private: privateCell },
  quiet: { sound: "down", hand: { when: "handWhileQuiet", then: "go", else: "down" }, card: "go", private: "go" },
  presentation: { sound: "save", hand: "save", card: "save", private: "save" },
};
export function cellOf(state: FloorState, form: FloorForm, cfg: FloorConfig): FloorCell {
  const r = FLOOR_TABLE[state][form];
  return typeof r === "string" ? r : cfg[r.when] ? r.then : r.else;
}

// ── 상태 읽기 ────────────────────────────────────────────────
export function neededGapMs(input: Pick<FloorInput, "intensity" | "lastUnfinished">, cfg: FloorConfig): number {
  return input.lastUnfinished ? cfg.unfinishedGapMs : cfg.gapMs[input.intensity === "low" ? "mid" : input.intensity];
}

// turns.ts silentEnough와 같은 조건 (조용히는 상태표가 먼저 본다)
export function gapOpen(input: FloorInput, cfg: FloorConfig): boolean {
  const g = input.gap;
  if (!g) return cfg.silentStartIsGap && input.lastRealId === 0 && input.lastSpeechAt === 0 && !input.partialOpen;
  if (g.afterId < input.lastRealId) return false; // 틈 뒤에 새 말이 있음
  if (input.lastSpeechAt >= g.at) return false; // 틈 뒤에 누가 말을 시작함
  if (input.now - g.at >= cfg.gapFreshMs) return false; // 낡은 틈
  if (cfg.partialBlocks && input.partialOpen) return false;
  return g.ms >= neededGapMs(input, cfg);
}

// 사람이 지금 말하는 중으로 보이나 (사람 차례를 speaking과 no_gap으로 가른다)
function humanTalking(input: FloorInput): boolean {
  if (input.partialOpen) return true;
  const g = input.gap;
  if (!g) return input.lastSpeechAt > 0 || input.lastRealId > 0;
  return input.lastSpeechAt >= g.at || g.afterId < input.lastRealId;
}

// 지금까지 이어진 조용함 (틈이 살아 있을 때만)
function silenceMs(input: FloorInput): number {
  const g = input.gap;
  if (!g || g.afterId < input.lastRealId || input.lastSpeechAt >= g.at || input.partialOpen) return 0;
  return g.ms + Math.max(0, input.now - g.at);
}

function isPresentation(input: FloorInput, p: NonNullable<FloorConfig["presentation"]>): boolean {
  if (input.phase === "presentation" || input.phase === "procedure" || (input.monologueMs ?? 0) >= p.monologueMs) return true;
  // 15-8: 몫 규칙은 참석자가 셋 이상일 때만
  return (input.participants ?? 0) >= p.shareMinParticipants && (input.topShare ?? 0) >= p.share;
}

// 부름에 답한 뒤 사람 발언이 아직 모자라나 (그 동안 스스로 내는 소리와 손을 막는다)
function inPostAnswer(input: FloorInput, cfg: FloorConfig): boolean {
  return cfg.postAnswerUtts !== null && input.humanUttsSinceAnswer !== undefined && input.humanUttsSinceAnswer < cfg.postAnswerUtts;
}

// 둘 이상이 겹치면 참는 쪽이 먼저다: 발표, 조용히, 넘어간 차례, 미티 말 중, 그다음 틈
export function floorState(input: FloorInput, cfg: FloorConfig): FloorState {
  if (cfg.presentation && isPresentation(input, cfg.presentation)) return "presentation";
  if (input.quiet) return "quiet";
  if (cfg.handedWaitMs !== null && input.handed && !input.handed.answered && silenceMs(input) < cfg.handedWaitMs) return "handed";
  if (cfg.meetyBlocks && input.meetySpeaking) return "meety";
  return gapOpen(input, cfg) ? "gap" : "human";
}

function stateCode(state: FloorState, input: FloorInput): FloorCode {
  switch (state) {
    case "human":
      return humanTalking(input) ? "speaking" : "no_gap";
    case "meety":
      return "meety_speaking";
    case "handed":
      return "handed";
    case "quiet":
      return "muted";
    case "presentation":
      return "phase_hold";
    case "gap":
      return "gap_open"; // 상태표에서 gap 행은 기다리거나 내려가는 칸이 없어 여기 오지 않는다
  }
}

export function cooldownScaleOf(participation: number, cfg: FloorConfig): number {
  const p = Math.max(0, Math.min(10, Math.round(participation)));
  for (const [maxDial, scale] of cfg.cooldownScale) if (p <= maxDial) return scale;
  return cfg.cooldownScale[cfg.cooldownScale.length - 1]?.[1] ?? 1;
}

function soundCapOf(participation: number, cap: NonNullable<FloorConfig["soundCap"]>): number {
  for (const [minDial, max] of cap.byDial) if (participation >= minDial) return max;
  return 0;
}

const countSince = (xs: readonly number[] | undefined, from: number) => (xs ?? []).filter((t) => t > from).length;
const isVoice = (f: FloorRung) => f === "sound" || f === "hand";

// ── 결정 ─────────────────────────────────────────────────────
export function decideFloor(input: FloorInput, cfg: FloorConfig = CURRENT): FloorDecision {
  const now = input.now;
  const state = floorState(input, cfg);
  const mk = (act: FloorAct, form: FloorRung, code: FloorCode, retry: FloorRetry | null = null): FloorDecision => ({ act, form, code, retry, state });
  const path = input.path ?? "self";

  // 1. 문 밖의 길: 부름 답(4-1)과 사람이 차례를 준 것은 막지 않는다. 버리지도 않는다
  if (path === "call") return mk("pass", input.form, "call_answer");
  if (path === "accepted") return mk("pass", input.form, "accepted");
  if (path === "direct" && cfg.directBypass) return mk("pass", input.form, "direct");

  // 2. 버림
  if (input.roleOn === false) return mk("drop", "drop", "role_off");
  if (input.checkFailed) return mk("drop", "drop", "check_fail");
  if (input.saidByHuman) return mk("drop", "drop", "said_by_human");
  if (input.replaced) return mk("drop", "drop", "replaced");
  if (cfg.dropOnAgendaChange && input.agendaChanged) return mk("drop", "drop", "stale_agenda");
  // 나가던 소리가 끊김: 지금 다시 내지 않는다. 남은 문장을 다음 틈에 한 번 더 말할지(기다림), 버릴지만 정한다.
  // 이미 나간 말이라 발언 수 낡음과 아래 규칙을 보지 않는다. 다시 말하는 후보는 새 후보로 이 문을 다시 지난다
  if (input.cut) {
    const k = input.cut;
    const again = cfg.respeakUnderMs !== null && k.playedMs !== undefined && k.playedMs < cfg.respeakUnderMs && k.restLeft && !k.respoken && isVoice(input.form);
    return again ? mk("wait", input.form, "cut_respeak", { on: "gap" }) : mk("drop", "drop", "cut_drop");
  }
  const lag = input.thinkLag ?? 0;
  if (cfg.staleThink && lag > cfg.staleThink.dropAfter) return mk("drop", "drop", "stale_think");
  // 이미 낸 것을 낮춤: 낡음은 처음 낸 때부터 잰 시간이다 (speak.ts keepConflictAsHand의 15초)
  if (input.lowered && cfg.loweredFreshMs !== null && now - input.lowered.at >= cfg.loweredFreshMs) return mk("drop", "drop", "lowered_stale");
  const raised = input.raisedAt !== undefined && input.form === "hand";
  // 발언 수로 낡음은 아직 안 나간 소리와 손에만 (speak.ts expireStale은 준비 중이거나 준비된 소리 슬롯 후보만 본다). 이미 낸 것을 낮추는 길은 시간으로 낡는다
  if (!raised && !input.lowered && isVoice(input.form) && (input.turnsSince ?? 0) > (input.staleAfter ?? cfg.staleTurns)) return mk("drop", "drop", "stale_turns");
  if (input.judgeFailed) return mk("save", "save", "judge_failed", { on: "boundary" });

  // 3. 이미 든 손: 그대로 두거나, 만료되면 내리고 카드로 다시 본다
  if (raised) {
    if (cfg.handExpiryMs === null) return mk("hand", "hand", "form");
    const due = input.raisedAt! + cfg.handExpiryMs;
    if (now < due) return mk("hand", "hand", "form", { on: "time", at: due });
    const again = decideFloor({ ...input, raisedAt: undefined, form: "card", readyAt: due }, cfg);
    return again.act === "card" ? { ...again, code: "hand_expired" } : again;
  }

  // 4. 소리 슬롯 차례 (소리와 손 후보는 맨 앞 하나만 본다)
  if (isVoice(input.form) && input.front === false) return mk("wait", input.form, "slot", { on: "gap" });

  // 5. 시간 안전판
  let form: FloorForm = input.form;
  let why: FloorCode | null = null; // 처음 내려간 까닭
  const age = input.readyAt === undefined ? 0 : now - input.readyAt;
  const timer = (f: FloorForm): number | undefined => {
    if (input.readyAt === undefined) return undefined;
    if (isVoice(f) && cfg.soundWaitMs !== null) return input.readyAt + cfg.soundWaitMs;
    if (!isVoice(f) && cfg.cardWaitMs !== null) return input.readyAt + cfg.cardWaitMs;
    return undefined;
  };
  const wait = (f: FloorForm, code: FloorCode, on: RetryOn): FloorDecision => {
    const at = timer(f);
    return mk("wait", f, code, at === undefined ? { on } : { on, at });
  };
  if (cfg.soundWaitMs !== null && isVoice(form) && age >= cfg.soundWaitMs) {
    form = "card";
    why = "sound_wait";
  }
  if (cfg.cardWaitMs !== null && !isVoice(form) && age >= cfg.cardWaitMs) return mk("save", "save", "card_wait", { on: "boundary" });

  // 6. 확인 기다림 (turns.ts tryDeliver, speakFront 첫 줄)
  if (input.hold && !input.verified) return wait(form, "verify_pending", "verify");

  // 7. 뒤처진 생각은 소리와 손으로 못 간다. 묶음에서 나온 소리는 손으로
  if (cfg.staleThink && lag > cfg.staleThink.noVoiceAfter && isVoice(form)) {
    form = "card";
    why ??= "stale_think";
  }
  if (form === "sound" && input.handOnly) {
    form = "hand";
    why ??= "late_batch";
  }
  // 15-7: 1:1에서는 부름 답 뒤에도 소리와 손을 막지 않고 카드로 내리기만 한다
  if (input.solo && isVoice(form) && inPostAnswer(input, cfg)) {
    form = "card";
    why ??= "post_answer";
  }

  // 8. 상태표를 따라 내려간다
  for (;;) {
    let cell = cellOf(state, form, cfg);
    if (cell === "wait" && form === "private" && input.boundary) cell = "go"; // 사설은 안건 경계에서도 나간다
    if (cell === "save") return mk("save", "save", stateCode(state, input), { on: "boundary" });
    if (cell === "wait") return wait(form, stateCode(state, input), state === "meety" ? "meety_done" : "gap");
    if (cell === "down") {
      why ??= stateCode(state, input);
      const n = nextRung(form);
      if (n === "save") return mk("save", "save", why, { on: "boundary" });
      form = n;
      continue;
    }
    // go: 꼴마다 관문을 지난다
    const gate = gateOf(form, input, cfg);
    if (gate?.kind === "wait") return wait(form, gate.code, gate.on);
    if (gate?.kind === "save") return mk("save", "save", gate.code, { on: "boundary" });
    if (gate?.kind === "down") {
      why ??= gate.code;
      const n = nextRung(form);
      if (n === "save") return mk("save", "save", why, { on: "boundary" });
      form = n;
      continue;
    }
    // 손은 확인을 지난 뒤에만 든다 (turns.ts tryDeliver, speakFront의 `if (c.verified) raise`)
    if (form === "hand" && !input.verified) return wait("hand", "verify_pending", "verify");
    const code: FloorCode = why ?? (form === "sound" ? "gap_open" : "form");
    const retry: FloorRetry | null = form === "hand" && cfg.handExpiryMs !== null ? { on: "time", at: now + cfg.handExpiryMs } : null;
    return mk(form, form, code, retry);
  }
}

type Gate = { kind: "wait"; code: FloorCode; on: RetryOn } | { kind: "down" | "save"; code: FloorCode };
function gateOf(form: FloorForm, input: FloorInput, cfg: FloorConfig): Gate | null {
  const now = input.now;
  const voice = isVoice(form);
  if (voice && inPostAnswer(input, cfg)) return { kind: "wait", code: "post_answer", on: "utterance" }; // 1:1은 위에서 이미 카드로 내렸다
  if (form === "sound" && !input.asked) {
    // turns.ts speakFront: 사람이 청한 말이 아니면 쿨다운과 팀 상한에 걸려 손으로
    if (now - (input.cooldownSince ?? 0) < cfg.cooldownMs * cooldownScaleOf(input.participation, cfg)) return { kind: "down", code: "cooldown" };
    if (input.teamBudgetOk === false) return { kind: "down", code: "cap" };
    if (cfg.soundCap && countSince(input.recentSounds, now - cfg.soundCap.windowMs) >= soundCapOf(input.participation, cfg.soundCap)) return { kind: "down", code: "cap" };
  }
  if (form !== "private" && cfg.burst && countSince(input.recentVisible, now - cfg.burst.windowMs) >= cfg.burst.max) return { kind: "save", code: "burst" };
  return null;
}

// ── 표 (ticket) ──────────────────────────────────────────────
// 문이 나가도 된다고 한 결정마다 표 하나. 내보내는 쪽(deliver, raise, emit)이 나중에 이 표를 확인한다.
// 0단계에서는 막지 않는다. 표 없이 나간 것을 세기만 하고, 부름 길은 경고만 한다 (target.md 5절).
export interface FloorTicket {
  candidateId: string;
  act: Extract<FloorAct, "pass" | FloorForm>;
  code: FloorCode;
  at: number;
}
export function ticketFor(decision: FloorDecision, input: Pick<FloorInput, "id" | "now">): FloorTicket | null {
  const a = decision.act;
  if (a !== "pass" && a !== "sound" && a !== "hand" && a !== "card" && a !== "private") return null;
  return { candidateId: input.id ?? "", act: a, code: decision.code, at: input.now };
}

export interface FloorEmission {
  candidateId: string;
  form: FloorForm;
  call?: boolean; // 부름 답이면 버리지 않고 경고만
}
export type TicketCheck = { ok: true } | { ok: false; code: "no_ticket"; warnOnly: boolean };
// 표가 그 후보의 것이고 꼴이 맞는가. pass 표는 꼴을 안 본다
export function checkTicket(ticket: FloorTicket | null | undefined, e: FloorEmission): TicketCheck {
  const ok = !!ticket && ticket.candidateId === e.candidateId && (ticket.act === "pass" || ticket.act === e.form);
  return ok ? { ok: true } : { ok: false, code: "no_ticket", warnOnly: !!e.call };
}

export interface TicketTally {
  checked: number;
  noTicket: number; // 표 없이 나감 (지금은 세기만)
  warned: number; // 그 가운데 부름 길이라 경고만 한 것
}
export const EMPTY_TALLY: TicketTally = { checked: 0, noTicket: 0, warned: 0 };
export function tallyTicket(t: TicketTally, c: TicketCheck): TicketTally {
  if (c.ok) return { ...t, checked: t.checked + 1 };
  return { checked: t.checked + 1, noTicket: t.noTicket + 1, warned: t.warned + (c.warnOnly ? 1 : 0) };
}
