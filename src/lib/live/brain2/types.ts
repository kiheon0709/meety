// 안 2 (두 겹 두뇌) 오프라인 판의 꼴. 설계: docs/replan/A-architecture.md 6-2절, 시험: docs/replan/plan2-eval.md
// 제품 두뇌(src/lib/live/brain/)와 따로 둔다. 화면, 목소리, 실시간 연결은 없다. 받아쓴 글을 시간 순서로 흘려 "여기서 이렇게 말했을 것"만 낸다.

// 받아쓰기 확정 한 마디 (tests/dataset 꼴과 같음)
export type Fin = { t0: number; t1: number; text: string; speaker?: string };

// 발언 단위: 같은 화자가 짧은 틈 안에 이어 말한 마디를 합친 것
export type Turn = { id: string; t0: number; t1: number; speaker: string; text: string; fins: number };

// 기억 한 줄 (지난 회의록 한 줄, 팀 자료 한 줄). 회의 중 읽기만
export type MemItem = { id: string; source: string; loc: string; text: string };

// 이름표. 판단 길은 하나이고 종류는 이름표다. 목록에 없는 것은 other(그 밖)
export const KINDS = ["conflict", "owner_gap", "research", "feedback", "structure", "suggest", "answer", "other"] as const;
export type Kind = (typeof KINDS)[number] | "quiet_member";

export type Phase = "토론" | "발표" | "절차" | "잡담" | "격함" | "정리";
export const HOLD_PHASES: Phase[] = ["발표", "절차", "잡담", "격함"];

// 공유 회의 상태 (반사층과 생각층이 잇는 곳). 칸 모양은 코드, 내용은 모델. 칸마다 근거 발언 id
export type MeetingState = {
  agenda: string;
  phase: Phase;
  decisions: { what: string; turn: string }[];
  actions: { what: string; owner: string | null; due: string | null; turn: string }[];
  questions: { q: string; by: string; answered: boolean; turn: string }[];
  issues: { issue: string; sides: { who: string; stance: string; turns: string[] }[] }[];
};
export const EMPTY_STATE: MeetingState = { agenda: "", phase: "토론", decisions: [], actions: [], questions: [], issues: [] };

// 생각층이 낸 말할 거리 후보
export type Candidate = {
  kind: Kind;
  claim: string;
  text: string;
  evidence_turns: string[];
  evidence_mem: string[];
  memory_quote?: string;
  why_now?: string;
  why_not?: string;
  why_label?: string;
  relevance: number;
  urgency: number;
  novelty: number;
  to?: string;
};

// 후보 한 개의 일생 기록: 언제 생각했나, 검사, 확인, 점수. 반사층은 이 기록만 보고 다시 돌릴 수 있다 (모델 없이 조각 끄기)
export type CandRec = Candidate & {
  n: number;
  tAsk: number; // 생각층을 깨운 회의 시각(초)
  tReady: number; // 후보가 대기열에 들어갈 수 있는 시각 (모델 지연 포함)
  score: number;
  pass: { threshold: boolean; dup: boolean; check: boolean; checkWhy: string[] };
  verify?: { ok: boolean; why: string; text?: string; tReady: number };
};

// 상태가 바뀐 때마다 남긴 것 (반사층이 그때의 단계와 열린 물음을 본다)
export type StateSnap = { t: number; state: MeetingState };

export type CallRec = { what: "think" | "verify"; t: number; ms: number; cost: number; model: string; input: number; output: number; ok: boolean };

export type Trace = { id: string; seconds: number; turns: Turn[]; calls: CallRec[]; cands: CandRec[]; snaps: StateSnap[]; badOutput: number };

// 채점 출력 꼴 (tests/dataset/README.md "출력 꼴")
export type Output = { t: number; form: "voice" | "card" | "private" | "hand" | "list" | "shadow"; to?: string; kind?: string; text: string; evidence?: string; label?: string };

// 조각 켜고 끄기. 앞 넷은 모델 부르기가 달라져 다시 돌려야 하고, 뒤는 기록으로 다시 돌린다(돈 0)
export type Cfg = {
  groupGap: number; // 같은 화자 이어진 말을 합치는 틈(초). 0이면 마디마다 한 발언
  maxTurn: number; // 한 발언의 가장 긴 길이(초). 넘으면 끊는다
  callNow: boolean; // 부름이 든 마디가 끝나면 발언이 안 닫혔어도 바로 깨움 (반사층 규칙)
  thinkEvery: number; // 생각층을 깨우는 가장 짧은 간격(초). 0이면 발언이 끝날 때마다
  wakeSilence: number; // 이만큼 조용하면 간격과 상관없이 깨움(초)
  retrieval: boolean; // 찾아 넣는 기억. 끄면 기억 전부를 통째로
  k: number;
  verify: boolean; // 큰 모델 확인 (어긋남, 피드백, 소리로 낼 것)
  // 아래는 코드 조각 (기록으로 다시 돌림)
  gate: boolean; // 반사층: 말할 틈 문, 참을 단계, 한도
  check: boolean; // 내보내기 전 검사 (근거 id, 인용, 숫자, "없다")
  threshold: boolean; // 점수 문턱과 겹침 거르기
  quiet: boolean; // 조용한 멤버 규칙 (코드)
};
export const DEFAULT_CFG: Cfg = { groupGap: 1.5, maxTurn: 20, callNow: true, thinkEvery: 12, wakeSilence: 3, retrieval: true, k: 8, verify: true, gate: true, check: true, threshold: true, quiet: true };
