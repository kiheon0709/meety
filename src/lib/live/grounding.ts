// 근거 검사 (docs/pipeline/target.md 9절 "근거 없는 말 금지", "\"없다\"는 검색이 빌 때만", 6절 출처 등급, 10절 S2, 11절 T3-ground-0).
// 미티가 내보내려는 말이 기댈 근거를 정말 가졌는지 코드로 본다. 안 2 오프라인 판의 내보내기 전 검사(brain2/check.ts)를 제품 모듈로 올린 것이다.
//
// 지키는 것
// - 순수 함수다. 입출력, 시각, 난수, 전역 상태가 없다. 같은 입력에는 늘 같은 판정이다.
// - 던지지 않는다. 깨진 입력(빈 칸, 이상한 글자, 없는 배열)은 빈 것으로 읽고 판정을 낸다.
// - 까닭 코드는 닫힌 목록(GROUND_REASONS)이고, 판단할 재료가 입력에 없어서 못 본 것은 실패로 치지 않고 못 본 칸(GROUND_FIELDS)으로 따로 낸다.
//
// 규칙 (역할마다 무엇이 걸리는지는 ROLE_RULES 표)
//   (가) 근거 id가 모두 실제로 있다
//   (나) 인용이 그 원문에 85% 넘게 들어 있다 (글자 2개 묶음 기준, brain2와 같은 셈)
//   (다) 말에 나온 숫자가 근거에 있다. 한글로 쓴 수도 본다 (열두 명, 삼십만 원, 3만, 2천5백, 반, 절반, 두 배)
//   (라) "없다"는 구조화된 칸(none)으로만 받고, 기록된 찾기가 정말 비었을 때만 통과한다. 문장 꼴로 "없다"를 말하면 실패(unstructured_none)다.
//        다만 찾기를 실제로 도는 길인데 후보가 그 결과를 들고 오지 않았으면(notCarried에 search) 실패가 아니라 못 본 칸 search다.
//        찾기를 아예 안 도는 길의 "없다" 문장은 그대로 실패다. 옛 정규식은 그런 문장을 알아보는 데에만 쓴다
//   (마) 근거마다 출처 등급을 판정에 싣는다. 바깥 글 등급(outside)에만 선 말은 표시한다(outsideOnly). 미티 자신의 말과 일꾼 보고는 근거가 못 된다
//
// brain2 맞춤(compat "brain2"): 안 2 오프라인 판의 옛 결과를 글자 그대로 다시 내려고만 둔다. 숫자는 옛 꼴(두 자리 넘는 숫자를 글자 그대로 찾음)로 보고,
// "없다" 알아보기는 옛 정규식만 쓴다(brain2/check.ts가 그 문장을 찾기 결과와 함께 구조화된 칸으로 바꿔 넘긴다). S2에서 brain2를 이 규칙으로 옮기면 뗀다.
import { bigrams } from "../ingest/search";
import type { RoleKind } from "./contract";
import type { TrailGrade } from "./trail";

// ── 닫힌 목록 ─────────────────────────────────────────────
export type GroundGrade = TrailGrade;
export const GROUND_GRADES: readonly GroundGrade[] = ["settings", "caller_now", "meeting_talk", "material", "outside", "self", "worker", "timer"];
// 근거가 못 되는 등급 (target.md 6절: 미티 자신의 말과 일꾼 보고)
const NOT_EVIDENCE: ReadonlySet<string> = new Set(["self", "worker"]);

export const GROUND_REASONS = [
  "unknown_id", // (가) 없는 근거 id
  "self_source", // (마) 미티 자신의 말이나 일꾼 보고를 근거로 댐
  "no_utterance", // 발언 근거(닻)가 꼭 있어야 하는 역할인데 없음
  "no_memory", // 기억·자료 근거가 꼭 있어야 하는 역할인데 없음
  "quote_missing", // 인용이 꼭 있어야 하는데 없음
  "quote_not_in_source", // (나) 인용이 원문에 85% 넘게 안 들어 있음
  "quote_number", // (나) 인용 속 숫자가 원문에 없음
  "proposal_only", // (마) 확정 항목이 꼭 있어야 하는데 근거가 모두 합의 전 제안
  "outside_only", // (마) 바깥 글에만 선 말을 받지 않는 역할인데 그렇게 섬
  "number_not_in_evidence", // (다) 말 속 숫자가 근거에 없음
  "unstructured_none", // (라) 문장 꼴로 "없다"고 함 (구조화된 칸 없이)
  "none_but_found", // (라) "없다"고 했는데 기록된 찾기가 비지 않았음
] as const;
export type GroundReason = (typeof GROUND_REASONS)[number];

// 판단할 재료가 입력에 없어 못 본 칸. 실패가 아니다. 나중 단계가 후보에 더해야 하는 칸이다
export const GROUND_FIELDS = [
  "quote", // 말이 원문에서 따왔다고 내세우는 인용 (지금 후보에는 없다)
  "source_text", // 근거의 원문 글 (노션 근거는 페이지 글, 웹 근거는 모델 답이 붙인 인용 글을 그림자에서 후보 안 칸으로 싣는다. 인용이 안 붙은 웹 근거는 제목과 주소뿐이다)
  "memory_grade", // 근거가 확정 항목인지 합의 전 제안인지
  "search", // 찾기를 도는 길인데 그 찾기의 결과 {query, hits}를 후보가 들고 오지 않았다 ("없다" 문장을 볼 때만 쓴다)
] as const;
export type GroundField = (typeof GROUND_FIELDS)[number];

export const GROUND_RULES = ["ids", "utterance", "memory", "quote", "grade", "numbers", "none"] as const;
export type GroundRule = (typeof GROUND_RULES)[number];
export type GroundRuleStatus = "pass" | "fail" | "not_checkable" | "n/a";

// ── 역할마다 걸리는 규칙 ───────────────────────────────────
// 일곱 역할 모두 줄이 있다. 부름 답(answer)과 그 밖(other)은 역할이 아니지만 brain2가 같은 검사를 지나게 해서 같이 둔다.
// utterance: 발언 근거(이 말을 세운 발언)가 있어야 한다. memory: 기억·자료 근거가 있어야 한다. quote: 그 근거에서 따온 인용이 있어야 한다.
// confirmed: 근거 가운데 사람이 확인한 확정 항목이 있어야 한다. outside: 바깥 글에만 선 말을 실패로 볼지(fail), 표시만 할지(mark).
// ids, numbers, none은 모든 줄에 걸린다 (말에 숫자나 "없다"가 없으면 그 규칙은 지나간다).
export interface RoleRule {
  utterance: boolean;
  memory: boolean;
  quote: boolean;
  confirmed: boolean;
  outside: "fail" | "mark";
  note: string;
}
export type GroundKind = RoleKind | "answer" | "other";
export const ROLE_RULES: Readonly<Record<GroundKind, RoleRule>> = {
  conflict: { utterance: true, memory: true, quote: true, confirmed: true, outside: "fail", note: "확정 항목에 선 어긋남만. 인용은 원문에 85% 넘게. 합의 전 제안만 있으면 proposal_only" },
  research: { utterance: true, memory: true, quote: true, confirmed: false, outside: "mark", note: "찾은 근거와 인용이 있어야 함. 웹 카드는 바깥 글이라 표시만" },
  owner_gap: { utterance: true, memory: false, quote: false, confirmed: false, outside: "mark", note: "그 할 일이 나온 발언이 근거. 기억 근거는 필요 없음" },
  feedback: { utterance: true, memory: false, quote: false, confirmed: false, outside: "fail", note: "결정이 선 발언이 근거. 기억 근거는 brain2처럼 필요로 하지 않음(지금 길은 feedbackTargets가 찾은 기록을 붙인다). 바깥 글에만 서면 실패" },
  structure: { utterance: true, memory: false, quote: false, confirmed: false, outside: "mark", note: "맞선 발언이 근거. 두 입장 글의 숫자는 회의에 나온 것이어야 함" },
  quiet_member: { utterance: true, memory: false, quote: false, confirmed: false, outside: "mark", note: "말이 없던 창을 닫은 발언이 근거. 숫자를 쓰지 않는 사설이라 숫자가 나오면 근거에 있어야 함" },
  suggest: { utterance: false, memory: false, quote: false, confirmed: false, outside: "mark", note: "물었을 때 일반 아이디어도 되므로 발언·기억 근거가 필요 없음. 숫자와 \"없다\"만" },
  answer: { utterance: true, memory: false, quote: false, confirmed: false, outside: "mark", note: "역할 아님. 부름 발언이 근거 (부름인지는 입구가 코드로 정한다)" },
  other: { utterance: false, memory: false, quote: false, confirmed: false, outside: "mark", note: "역할 아님. 숫자와 \"없다\"만" },
};
const ruleOf = (kind: string): RoleRule => (Object.prototype.hasOwnProperty.call(ROLE_RULES, kind) ? ROLE_RULES[kind as GroundKind] : ROLE_RULES.other);

// ── 입력과 판정 ───────────────────────────────────────────
export interface GroundUtterance {
  id: string;
  text: string;
  grade?: GroundGrade; // 없으면 meeting_talk
  // text에서 미리 뽑아 둔 수 (koreanNumbers(text)와 같아야 한다). 없으면 여기서 뽑는다.
  // 그림자가 발언마다 한 번만 뽑아 두고 다시 쓰려고 둔 칸이다 (ground-shadow.ts). 판정은 이것을 읽기만 하고 고치지 않는다
  numbers?: readonly NumberMention[];
}
export interface GroundMemory {
  id: string;
  text?: string; // 없으면 원문을 들고 오지 않은 근거 (못 본 칸 source_text)
  grade: GroundGrade;
  confirmed?: boolean; // 확정 항목이면 true, 합의 전 제안이면 false, 모르면 비움
}
// 기록된 찾기: 무엇으로 찾았고 몇 줄이 나왔나
export interface GroundNone {
  query: string;
  hits: number;
}
export interface GroundInput {
  kind: string;
  sentences: readonly string[];
  evidence: { utterances: readonly string[]; memory: readonly string[] };
  quote?: string;
  none?: GroundNone;
  utterances: readonly GroundUtterance[]; // 이 회의에서 나온 말 (숫자를 찾는 곳이기도 하다)
  memory: readonly GroundMemory[]; // 인용할 수 있는 기억과 자료
  notCarried?: readonly GroundField[]; // 후보가 아예 들고 오지 않는 칸 (없어서 못 본 것이지 빠뜨린 것이 아님)
  compat?: "brain2";
}
export interface GroundFailure {
  code: GroundReason;
  items?: string[];
}
export interface GroundVerdict {
  ok: boolean; // 실패가 없음 (못 본 칸은 실패가 아니다)
  status: "pass" | "fail" | "not_checkable";
  reasons: GroundFailure[];
  notCheckable: GroundField[];
  rules: Record<GroundRule, GroundRuleStatus>;
  evidence: { id: string; grade: GroundGrade | null }[]; // 근거마다 출처 등급 (없는 id는 null)
  grades: GroundGrade[]; // 위 등급을 겹치지 않게
  outsideOnly: boolean; // 기억·자료 근거가 모두 바깥 글
}

// ── 숫자 ─────────────────────────────────────────────────
// 옛 꼴 (brain2 그대로): 10만, 3/22, 2019, 20%. 한 자리 숫자는 말투("1차", "2번")에 흔해 두 자리 넘는 것만 본다
export function legacyNumbers(s: string): string[] {
  return [...s.matchAll(/\d[\d,./:]*\d|\d{2,}/g)].map((m) => m[0].replace(/,/g, "")).filter((x) => x.replace(/\D/g, "").length >= 2);
}

// 한 번 나온 수. value는 수 값, date는 날짜와 시각 (3/22, 10:30). raw는 말에 적힌 그대로
export interface NumberMention {
  at: number; // 말 속 자리 (나온 차례대로 늘어놓으려고)
  raw: string;
  value?: number;
  date?: string;
}

const HANGUL = /[가-힣]/;
const SINO_DIGIT: Readonly<Record<string, number>> = { 일: 1, 이: 2, 삼: 3, 사: 4, 오: 5, 육: 6, 칠: 7, 팔: 8, 구: 9 };
const SINO_MAG: Readonly<Record<string, number>> = { 십: 10, 백: 100, 천: 1000 };
const SINO_BIG: Readonly<Record<string, number>> = { 만: 1e4, 억: 1e8, 조: 1e12 };
const NATIVE_TENS: Readonly<Record<string, number>> = { 열: 10, 스물: 20, 스무: 20, 서른: 30, 마흔: 40, 쉰: 50, 예순: 60, 일흔: 70, 여든: 80, 아흔: 90 };
const NATIVE_UNITS: Readonly<Record<string, number>> = { 하나: 1, 한: 1, 둘: 2, 두: 2, 셋: 3, 세: 3, 넷: 4, 네: 4, 다섯: 5, 여섯: 6, 일곱: 7, 여덟: 8, 아홉: 9 };
// 수 뒤에 붙어 "몇 개"를 세는 말. 긴 것이 먼저 (시간이 시보다 먼저)
const QTY = ["퍼센트", "개월", "군데", "달러", "시간", "사람", "가지", "차례", "바퀴", "프로", "만원", "명", "개", "배", "원", "살", "세", "달", "년", "주", "일", "월", "분", "초", "곳", "장", "권", "대", "건", "회", "층", "팀", "시", "해", "마리", "잔", "병", "줄", "%"];
// 고유어 수 뒤에 오는 말 (세 명, 두 배, 열두 시간). "번"은 숫자 쪽("2번")과 맞추려고 둘 다 안 본다 (차례 말과 겹친다)
const NATIVE_COUNTERS = ["시간", "사람", "가지", "군데", "차례", "바퀴", "마리", "명", "개", "배", "살", "달", "주", "곳", "장", "권", "대", "잔", "병", "분", "해", "팀", "줄", "시", "쪽"];
// 한자어 한 글자 수(일, 이, 삼 ...)만 있을 때 받는 말. "이번", "일부", "이 분", "이월"처럼 수가 아닌 말과 겹치는 것은 뺐다
const SINO_LONE_COUNTERS = ["퍼센트", "개월", "달러", "프로", "년", "원", "층"];
// 세는 말 뒤에 올 수 있는 것: 끝, 한글 아닌 글자, 조사 첫 글자. "시작", "분석"처럼 세는 말로 시작하는 낱말을 거른다
const PARTICLE_START = new Set([..."이가은는을를에의도만로으와과께씩쯤이요여"]);
const wordEnds = (s: string, at: number) => at >= s.length || !HANGUL.test(s[at]) || PARTICLE_START.has(s[at]);

// at에서 세는 말이 시작하면 그 말을 돌려준다 (사이에 띄어 쓰기 하나까지). 서수("번째", "째")는 세는 말이 아니다
function counterAt(s: string, at: number, list: readonly string[]): string | undefined {
  let i = at;
  if (s[i] === " ") i++;
  for (const c of list) {
    if (!s.startsWith(c, i)) continue;
    const end = i + c.length;
    if (s[end] === "째") return undefined;
    if (wordEnds(s, end)) return c;
  }
  return undefined;
}

// 숫자와 한자어 수가 섞인 덩어리의 값 (3만, 2천5백, 삼십만, 1억2천만, 3.5억)
function sinoValue(tokens: readonly string[]): number {
  let total = 0;
  let section = 0;
  let num: number | null = null;
  for (const t of tokens) {
    if (/^\d/.test(t)) num = Number(t.replace(/,/g, ""));
    else if (t in SINO_DIGIT) num = SINO_DIGIT[t];
    else if (t in SINO_MAG) {
      section += (num ?? 1) * SINO_MAG[t];
      num = null;
    } else if (t in SINO_BIG) {
      section += num ?? 0;
      total += (section || 1) * SINO_BIG[t];
      section = 0;
      num = null;
    }
  }
  return total + section + (num ?? 0);
}

const isSinoChar = (ch: string) => ch in SINO_DIGIT || ch in SINO_MAG || ch in SINO_BIG;
const isDigit = (ch: string | undefined) => !!ch && ch >= "0" && ch <= "9";

// 덩어리 하나를 읽는다: 숫자(쉼표 세 자리, 소수점), 한자어 수, 큰 단위 뒤의 띄어 쓰기 하나 (다음 덩어리에 단위가 있을 때만: "1억 2천만")
function readChunk(s: string, from: number): { tokens: string[]; end: number } {
  const tokens: string[] = [];
  let i = from;
  while (i < s.length) {
    const ch = s[i];
    if (isDigit(ch)) {
      const last = tokens[tokens.length - 1];
      if (last !== undefined && (/^\d/.test(last) || last in SINO_DIGIT)) break;
      let j = i + 1;
      while (j < s.length) {
        if (isDigit(s[j])) j++;
        else if (s[j] === "," && /^\d{3}(?!\d)/.test(s.slice(j + 1, j + 5))) j++;
        else if (s[j] === "." && isDigit(s[j + 1]) && !s.slice(i, j).includes(".")) j++;
        else break;
      }
      tokens.push(s.slice(i, j));
      i = j;
      continue;
    }
    if (isSinoChar(ch)) {
      // 한자어 한 자리 수(일, 이, 삼)는 덩어리 처음이나 단위 뒤에서만 수다 ("3일"의 일은 날을 세는 말)
      const last = tokens[tokens.length - 1];
      if (ch in SINO_DIGIT && last !== undefined && !(last in SINO_MAG || last in SINO_BIG)) break;
      if (!(ch in SINO_DIGIT) && last !== undefined && last in SINO_MAG && SINO_MAG[last] <= (SINO_MAG[ch] ?? 0)) break;
      tokens.push(ch);
      i++;
      continue;
    }
    if (ch === " " && tokens.length && tokens[tokens.length - 1] in SINO_BIG) {
      let j = i + 1;
      while (j < s.length && (isDigit(s[j]) || isSinoChar(s[j]) || s[j] === "," || s[j] === ".")) j++;
      if (j > i + 1 && /[십백천만억조]/.test(s.slice(i + 1, j))) {
        i++;
        continue;
      }
    }
    break;
  }
  return { tokens, end: i };
}

const DATE_SLASH = /(?<![\d.])(\d{1,4})\s*\/\s*(\d{1,2})(?:\s*\/\s*(\d{1,2}))?(?![\d.])/g;
const DATE_DOTS = /(?<![\d.])(\d{2,4})[.-](\d{1,2})[.-](\d{1,2})(?![\d.])/g;
const DATE_KO = /(\d{1,2})\s*월\s*(\d{1,2})\s*일/g;
const TIME = /(?<!\d)(\d{1,2}):(\d{2})(?!\d)/g;
const dateKey = (...parts: (string | undefined)[]) => parts.filter((p): p is string => !!p).map((p) => String(Number(p))).join("/");
const HALF = /(?<![가-힣])(절반|반)(?=$|[^가-힣]|[이은을으만쯤씩])/g;

// 말 속의 수를 모두 찾는다. 날짜와 시각, 고유어 수, 숫자와 한자어 수, 반과 절반. 수가 아닌 말(일부, 이번, 한번, 반대)은 안 잡는다
export function koreanNumbers(text: string): NumberMention[] {
  const out: NumberMention[] = [];
  if (typeof text !== "string" || !text) return out;
  let s = text.normalize("NFC");
  const mask = (start: number, end: number) => (s = s.slice(0, start) + " ".repeat(end - start) + s.slice(end));
  // 날짜와 시각: 글자 그대로 견주는 열쇠 (3/22, 2019/3/5, 10/30 같은 시각은 10:30)
  for (const re of [DATE_DOTS, DATE_SLASH]) {
    for (const m of [...s.matchAll(re)]) {
      out.push({ at: m.index, raw: m[0], date: dateKey(m[1], m[2], m[3]) });
      mask(m.index, m.index + m[0].length);
    }
  }
  for (const m of [...s.matchAll(TIME)]) {
    out.push({ at: m.index, raw: m[0], date: `${Number(m[1])}:${m[2]}` });
    mask(m.index, m.index + m[0].length);
  }
  // "3월 22일"은 날짜 열쇠도 같이 낸다 (숫자 3과 22는 아래에서 따로 잡힌다)
  for (const m of s.matchAll(DATE_KO)) out.push({ at: m.index, raw: m[0], date: dateKey(m[1], m[2]) });
  // 고유어 수: 낱말 처음에서, 세는 말이 뒤따를 때만. 1(한, 하나)은 "한번", "한 가지"처럼 버릇말에 너무 흔해 안 잡는다
  for (let i = 0; i < s.length; i++) {
    if (i > 0 && HANGUL.test(s[i - 1])) continue;
    let j = i;
    const tensWord = Object.keys(NATIVE_TENS).find((w) => s.startsWith(w, j));
    const tens = tensWord ? NATIVE_TENS[tensWord] : 0;
    if (tensWord) j += tensWord.length;
    const unitWord = Object.keys(NATIVE_UNITS).find((w) => s.startsWith(w, j));
    const unit = unitWord ? NATIVE_UNITS[unitWord] : 0;
    if (unitWord) j += unitWord.length;
    const value = tens + unit;
    if (!value || value === 1 || !counterAt(s, j, NATIVE_COUNTERS)) continue;
    out.push({ at: i, raw: s.slice(i, j), value });
    mask(i, j);
    i = j - 1;
  }
  // 숫자와 한자어 수
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (!isDigit(ch) && !isSinoChar(ch)) continue;
    if (i > 0 && (isDigit(s[i - 1]) || s[i - 1] === "." || s[i - 1] === ",")) continue;
    if (isDigit(ch) && i > 0 && /[A-Za-z#_]/.test(s[i - 1])) continue; // 기록 id 꼴(n12, f3, #52)의 숫자는 수가 아니다
    if (!isDigit(ch) && i > 0 && HANGUL.test(s[i - 1])) continue; // 한자어 수는 낱말 처음에서만
    const { tokens, end } = readChunk(s, i);
    if (!tokens.length) continue;
    const raw = s.slice(i, end).trim();
    const hasDigit = tokens.some((t) => /^\d/.test(t));
    const hasMag = tokens.some((t) => t in SINO_MAG || t in SINO_BIG);
    if (!hasDigit) {
      // 한자어로만 쓴 수는 세는 말이 꼭 뒤따라야 한다. 한 글자 수(일, 이, 삼)는 수 아닌 말과 겹치지 않는 세는 말만
      const okCounter = hasMag ? counterAt(s, end, QTY) : tokens.length === 1 ? counterAt(s, end, SINO_LONE_COUNTERS) : undefined;
      if (!okCounter) {
        i = end - 1;
        continue;
      }
    }
    const value = sinoValue(tokens);
    const small = Number.isInteger(value) && value < 10 && !hasMag && !raw.includes(".");
    // 한 자리 숫자는 몇 개를 세는 말이 붙을 때만 ("3명", "2배"). "1차", "2번째" 같은 차례 말은 안 본다
    if (small && !counterAt(s, end, QTY)) {
      i = end - 1;
      continue;
    }
    if (Number.isFinite(value)) out.push({ at: i, raw, value });
    i = end - 1;
  }
  // 반, 절반
  for (const m of s.matchAll(HALF)) out.push({ at: m.index, raw: m[0], value: 0.5 });
  return out.sort((a, b) => a.at - b.at);
}

const sameValue = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

// 근거 쪽 수 묶음. 날짜는 열쇠와 그 숫자 부분을 같이 넣는다 (말이 "3월 22일"이고 근거가 "3/22"여도 맞게)
interface Pool {
  values: number[];
  dates: Set<string>;
}
function poolOf(texts: readonly string[]): Pool {
  return poolOfMentions(texts.map((t) => koreanNumbers(t)));
}
function poolOfMentions(lists: readonly (readonly NumberMention[])[]): Pool {
  const values: number[] = [];
  const dates = new Set<string>();
  for (const list of lists) {
    for (const n of list) {
      if (!n || typeof n !== "object") continue;
      if (n.value !== undefined) values.push(n.value);
      if (n.date) {
        dates.add(n.date);
        for (const p of n.date.split(/[/:]/)) values.push(Number(p));
      }
    }
  }
  return { values, dates };
}
function inPool(n: NumberMention, pool: Pool): boolean {
  if (n.date) return pool.dates.has(n.date) || n.date.split(/[/:]/).every((p) => pool.values.some((v) => sameValue(v, Number(p))));
  return n.value !== undefined && pool.values.some((v) => sameValue(v, n.value!));
}

// ── 인용 ─────────────────────────────────────────────────
// a의 글자 2개 묶음 가운데 b에 있는 몫 (brain2/memory.ts contained와 같은 셈)
export function contained(a: string, b: string): number {
  const ga = bigrams(a);
  if (!ga.length) return 0;
  const gb = new Set(bigrams(b));
  return ga.filter((g) => gb.has(g)).length / ga.length;
}
export const QUOTE_MIN = 0.85;

// ── "없다" ───────────────────────────────────────────────
// 옛 정규식 (brain2/check.ts 그대로). "확인된 게 없어요"는 이것을 빠져나갔다
export const OLD_NONE = /(기록|자료|회의록|문서)(에|엔|에는|상으로는|상)?\s*(는\s*)?(없|안 나와|나와 있지 않|찾을 수 없|확인되지 않)/;
// 문장이 "찾아봤는데 없다"고 말하는지 알아보는 것. 판정에 쓰지 않고, 구조화된 칸 없이 그렇게 말한 것을 실패로 잡는 데에만 쓴다.
// 기록, 자료, 찾기를 가리키는 말이 있어야 한다 ("담당이 아직 없네요"는 찾기 말이 아니다)
export const NONE_SENTENCE = new RegExp(
  [
    OLD_NONE.source,
    String.raw`확인(?:된|한|할\s*수\s*있는)\s*(?:게|것|건|거|바|내용|자료|기록|정보)\s*(?:이|은|는|가)?\s*(?:없|안\s*나|못\s*찾)`,
    String.raw`(?:찾을|확인할)\s*수\s*(?:가\s*)?없`,
    String.raw`(?:기록|자료|회의록|문서|노션|데이터)(?:에는|에도|이|가|은|는|도|엔|에)\s*(?:따로\s*)?(?:없|안\s*보|안\s*나)`,
    String.raw`(?:관련|해당)\s*(?:된\s*)?(?:내용|기록|자료|정보|문서)(?:이|은|는|가|도)?\s*(?:따로\s*)?없`,
    String.raw`(?:찾아\s*봤|찾아\s*보았|살펴\s*봤|뒤져\s*봤)[^.?!]{0,20}(?:없|못\s*찾|안\s*나)`,
    String.raw`나온\s*(?:게|것|건|거|내용)\s*(?:이|은|는|가)?\s*없`,
  ].join("|"),
);

// ── 판정 ─────────────────────────────────────────────────
const strs = (x: unknown): string[] => (Array.isArray(x) ? x.filter((v): v is string => typeof v === "string") : []);
const str = (x: unknown): string => (typeof x === "string" ? x : "");
const gradeOrDefault = (g: unknown, d: GroundGrade): GroundGrade => (typeof g === "string" && (GROUND_GRADES as readonly string[]).includes(g) ? (g as GroundGrade) : d);

export function ground(input: GroundInput): GroundVerdict {
  try {
    return judge(input);
  } catch {
    // 깨진 입력: 던지지 않고 못 본 것으로 낸다 (실패로 치지 않는다)
    return { ok: true, status: "not_checkable", reasons: [], notCheckable: [], rules: Object.fromEntries(GROUND_RULES.map((r) => [r, "not_checkable"])) as Record<GroundRule, GroundRuleStatus>, evidence: [], grades: [], outsideOnly: false };
  }
}

// 안에서 난 오류를 삼키지 않고 던지는 판. 오프라인 두 겹 두뇌의 내보내기 전 검사(brain2/check.ts)가 쓴다.
// 그 검사는 막는 검사라서, 검사가 깨졌을 때 통과로 읽으면 안 된다 (깨지면 막는다). 그림자처럼 세기만 하는 쪽은 ground를 쓴다
export function groundStrict(input: GroundInput): GroundVerdict {
  return judge(input);
}

function judge(input: GroundInput): GroundVerdict {
  const inp = (input ?? {}) as Partial<GroundInput>;
  const legacy = inp.compat === "brain2";
  const kind = str(inp.kind);
  const rule = ruleOf(kind);
  const words = strs(inp.sentences).join(" ");
  const ev = (inp.evidence ?? {}) as Partial<GroundInput["evidence"]>;
  const evTurns = strs(ev.utterances);
  const evMem = strs(ev.memory);
  const utts = (Array.isArray(inp.utterances) ? inp.utterances : []).filter((u): u is GroundUtterance => !!u && typeof u === "object" && typeof u.id === "string");
  const mems = (Array.isArray(inp.memory) ? inp.memory : []).filter((m): m is GroundMemory => !!m && typeof m === "object" && typeof m.id === "string");
  const notCarried = new Set(strs(inp.notCarried));
  const uttById = new Map(utts.map((u) => [u.id, u]));
  const memById = new Map(mems.map((m) => [m.id, m]));

  const reasons: GroundFailure[] = [];
  const notCheckable = new Set<GroundField>();
  const rules = Object.fromEntries(GROUND_RULES.map((r) => [r, "n/a"])) as Record<GroundRule, GroundRuleStatus>;
  const failOn = (r: GroundRule, code: GroundReason, items?: string[]) => {
    reasons.push(items ? { code, items } : { code });
    rules[r] = "fail";
  };
  const unseen = (r: GroundRule, f: GroundField) => {
    notCheckable.add(f);
    if (rules[r] !== "fail") rules[r] = "not_checkable";
  };
  const passOn = (r: GroundRule) => {
    if (rules[r] === "n/a") rules[r] = "pass";
  };

  // (가) 근거 id
  const badTurn = evTurns.filter((t) => !uttById.has(t));
  const badMem = evMem.filter((m) => !memById.has(m));
  if (badTurn.length || badMem.length) failOn("ids", "unknown_id", [...badTurn, ...badMem]);
  else passOn("ids");

  // 근거마다 등급. 미티 자신의 말과 일꾼 보고는 근거에서 뺀다 (마)
  const evidence: GroundVerdict["evidence"] = [];
  const citedTurns: GroundUtterance[] = [];
  const citedMem: GroundMemory[] = [];
  const selfIds: string[] = [];
  for (const id of evTurns) {
    const u = uttById.get(id);
    const g = u ? gradeOrDefault(u.grade, "meeting_talk") : null;
    evidence.push({ id, grade: g });
    if (!u) continue;
    if (NOT_EVIDENCE.has(g!)) selfIds.push(id);
    else citedTurns.push(u);
  }
  for (const id of evMem) {
    const m = memById.get(id);
    const g = m ? gradeOrDefault(m.grade, "material") : null;
    evidence.push({ id, grade: g });
    if (!m) continue;
    if (NOT_EVIDENCE.has(g!)) selfIds.push(id);
    else citedMem.push(m);
  }
  const grades = [...new Set(evidence.map((e) => e.grade).filter((g): g is GroundGrade => !!g))];
  if (selfIds.length) failOn("grade", "self_source", selfIds);

  // 발언 근거
  if (rule.utterance) {
    if (!citedTurns.length) failOn("utterance", "no_utterance");
    else passOn("utterance");
  }

  // 기억 근거와 인용 (나)
  const memTexts = citedMem.filter((m) => typeof m.text === "string").map((m) => m.text as string);
  const memUncarried = citedMem.some((m) => typeof m.text !== "string");
  const quote = typeof inp.quote === "string" ? inp.quote : undefined;
  if (rule.memory) {
    if (!citedMem.length) failOn("memory", "no_memory");
    else {
      passOn("memory");
      checkQuote(true);
    }
  } else if (!legacy && quote !== undefined) checkQuote(false);
  function checkQuote(required: boolean) {
    if (!quote) {
      if (notCarried.has("quote")) unseen("quote", "quote");
      else if (required) failOn("quote", "quote_missing");
      return;
    }
    // 인용의 원문: 기억 근거가 있으면 그것, 없으면 발언 근거
    const src = (citedMem.length ? memTexts : citedTurns.map((u) => u.text)).join(" ");
    const short = contained(quote, src) < QUOTE_MIN;
    const numMiss = legacy ? legacyNumbers(quote).some((n) => !src.replace(/,/g, "").includes(n)) : koreanNumbers(quote).some((n) => !inPool(n, poolOf([src])));
    if ((short || numMiss) && citedMem.length && memUncarried) return unseen("quote", "source_text");
    if (short) failOn("quote", "quote_not_in_source");
    if (numMiss) failOn("quote", "quote_number");
    passOn("quote");
  }

  // 출처 등급 (마): 확정 항목, 바깥 글에만 섬
  const outsideOnly = citedMem.length > 0 && citedMem.every((m) => gradeOrDefault(m.grade, "material") === "outside");
  if (rule.confirmed && citedMem.length) {
    if (citedMem.some((m) => m.confirmed === true)) passOn("grade");
    else if (citedMem.every((m) => m.confirmed === false)) failOn("grade", "proposal_only");
    else unseen("grade", "memory_grade");
  }
  if (outsideOnly && rule.outside === "fail") failOn("grade", "outside_only");
  else if (citedMem.length || citedTurns.length) passOn("grade");

  // 숫자 (다). 근거는 인용한 기억과 이 회의에서 나온 말 (brain2와 같다)
  if (legacy) {
    const pool = [...citedMem.map((m) => str(m.text)), ...utts.map((u) => str(u.text))].join(" ").replace(/,/g, "");
    const miss = legacyNumbers(words).filter((n) => !pool.includes(n));
    if (miss.length) failOn("numbers", "number_not_in_evidence", miss);
    else passOn("numbers");
  } else {
    const mentions = koreanNumbers(words);
    if (mentions.length) {
      // 발언 쪽 수는 미리 뽑아 둔 것(numbers)이 있으면 그것을 쓴다 (같은 글에서 같은 함수로 뽑은 것이라 판정은 같다)
      const uttNums = utts.filter((u) => !NOT_EVIDENCE.has(gradeOrDefault(u.grade, "meeting_talk"))).map((u) => (Array.isArray(u.numbers) ? u.numbers : koreanNumbers(str(u.text))));
      const pool = poolOfMentions([...memTexts.map((t) => koreanNumbers(t)), ...uttNums]);
      const miss = mentions.filter((n) => !inPool(n, pool)).map((n) => n.raw);
      if (miss.length && memUncarried) unseen("numbers", "source_text");
      else if (miss.length) failOn("numbers", "number_not_in_evidence", miss);
      else passOn("numbers");
    } else passOn("numbers");
  }

  // "없다" (라)
  const none = inp.none && typeof inp.none === "object" ? inp.none : undefined;
  if (none) {
    if (typeof none.hits === "number" && none.hits > 0) failOn("none", "none_but_found");
    else passOn("none");
  } else if ((legacy ? OLD_NONE : NONE_SENTENCE).test(words)) {
    // 찾기를 도는 길인데 결과를 안 들고 왔으면 못 본 칸. 찾기가 없는 길이면 그대로 실패 (옛 맞춤은 늘 실패)
    if (!legacy && notCarried.has("search")) unseen("none", "search");
    else failOn("none", "unstructured_none");
  } else passOn("none");

  const nc = GROUND_FIELDS.filter((f) => notCheckable.has(f));
  const ok = reasons.length === 0;
  return { ok, status: !ok ? "fail" : nc.length ? "not_checkable" : "pass", reasons, notCheckable: nc, rules, evidence, grades, outsideOnly };
}
