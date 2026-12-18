// 근거 검사 그림자 (docs/pipeline/target.md 9절 "근거 없는 말 금지", "\"없다\"는 검색이 빌 때만", 10절 S2 첫 갈래, 11절 T3-ground-0).
// 지금 두뇌가 역할의 말을 내보내는 자리(소리, 손, 카드, 사설)마다 그 후보가 실제로 들고 있는 것만으로 grounding.ts 입력을 만들어
// 판정을 옆에서 내고, 회의마다 역할과 까닭 코드별로 센다. 막지 않는다. 동작은 지금 코드가 정한다.
//
// 스위치 MEETY_GROUND=off|shadow, 기본 off. "on"은 아직 없다.
// - off면 부르는 자리마다 GROUND.mode 하나만 보고 지나간다. 인자도 만들지 않는다.
// - shadow에서도 두뇌 길을 기다리게 하지 않는다. await이 없고 약속을 만들지 않으며, 회의 객체와 후보를 고치지 않는다. 난수를 뽑지 않는다.
// - 그림자에서 난 오류는 표의 errors로만 센다. 두뇌로 던지지 않는다.
// - 표는 회의 객체를 열쇠로 한 WeakMap에 둔다 (Meeting에 칸을 더하지 않으니 되살리기, snapshot, 저장에 섞이지 않는다).
//   표의 크기는 정해져 있다. 역할, 자리, 까닭 코드, 못 본 칸이 모두 닫힌 목록이다. 글은 담지 않는다.
// - 후보가 규칙에 필요한 칸을 아예 들고 오지 않으면(인용, 웹 근거의 원문) 짐작하지 않고 못 본 칸으로 센다.
// - 후보 안 칸(c.ground, T3-ground-1a, 1c): 후보를 만드는 자리에서 코드가 이미 쥔 것만 싣는다. 근거의 원문(노션 페이지 글, 웹 답의 인용 글. 길이 정해짐),
//   코드가 붙인 출처 등급(웹은 outside, 노션과 기록과 자료는 material), 그 길이 실제로 돈 찾기의 결과 {query, hits}다.
//   찾기 결과를 싣는 길: 기록 리서치, 웹 리서치, 노션 찾아 답하기, 먼저 꺼내기의 찾아보기(카드와 손 길, 1:1의 바로 말하기 길), 그리고 들고 있다 말하는 복사본과 끊겨 다시 말하는 복사본.
//   그림자일 때만 싣고(부르는 자리마다 스위치를 먼저 본다), 세지 않는 칸(enumerable: false)이라 화면 사건, snapshot, 되살리기,
//   저장, JSON, 펼침({...c})에 실리지 않는다. 모델에 보내는 글과 모델 출력은 그대로다.
// - 판정 하나가 최근 발언 UTT_WINDOW개의 수를 뽑는다. 발언 객체마다 한 번만 뽑아 WeakMap에 두고 다시 쓴다 (발언은 고치지 않는다, 동기 그대로).
// - MEETY_TRAIL=on이면 판정마다 사건 하나(kind "ground")를 기존 기록 함수(append)로 덧붙인다. 몸통에 글은 없고 코드만 있다.
//   사설 자리의 사건은 그 사설의 나섬 사건과 같은 범위(private:<받는 사람>)에 적는다. team 범위로 적으면 trail-store가 team.jsonl에 쓴다
//
// 일곱 역할(conflict, owner_gap, research, feedback, structure, quiet_member, suggest)이 모두 이 자리를 지난다.
// 소리와 손은 speak.ts의 deliver와 raise 한 곳씩이고, 카드와 사설은 역할마다 따로 나간다(team-roles.ts, web.ts, lookup.ts, proactive.ts).
// 부름 답과 설정 대답(answer, ack)도 deliver를 지나지만 역할 판정이 아니라 세지 않는다 (skipped).
import type { RoleKind } from "./contract";
import { isConfirmed, type Utt } from "./context";
import { GROUND_FIELDS, GROUND_GRADES, GROUND_REASONS, NONE_SENTENCE, ground, koreanNumbers, type GroundField, type GroundGrade, type GroundInput, type GroundMemory, type GroundNone, type GroundReason, type GroundUtterance, type GroundVerdict, type NumberMention } from "./grounding";
import { TRAIL, append, isTrailRole, type TrailScope } from "./trail";
import type { Candidate, Meeting } from "./brain/state";
import type { LookupHit } from "./team-lookup";
import { keepWebCitedTextWhen, webCitedTextOf } from "../ai/anthropic";

// ── 스위치 ─────────────────────────────────────────────
export type GroundMode = "off" | "shadow";
export function groundModeOf(raw: string | undefined): GroundMode {
  return raw?.trim() === "shadow" ? "shadow" : "off";
}
export const GROUND: { mode: GroundMode } = { mode: groundModeOf(process.env.MEETY_GROUND) };
// 웹 검색 결과를 두뇌가 받는 꼴로 바꾸는 곳(src/lib/ai/anthropic.ts webResultOf)이 인용 글을 옆 표에 남길지 물을 때 이 스위치로 답한다.
// 그림자일 때만 남기고, 남긴 글은 carryGround.web만 꺼내 후보 안 칸에 싣는다 (T3-ground-1c)
keepWebCitedTextWhen(() => GROUND.mode === "shadow");

// ── 자리 ─────────────────────────────────────────────
// deliver: 소리 (speak.ts), raise: 손 (speak.ts), research: 기록·자료 리서치 카드, web: 웹 리서치 카드, lookup: 노션 리서치 카드,
// plan: 먼저 꺼내기 카드 (proactive.ts), structure: 갈등 구조 비교 카드, suggest: 제안 카드, quiet: 조용한 멤버 사설
export const GROUND_SITES = ["deliver", "raise", "research", "web", "lookup", "plan", "structure", "suggest", "quiet"] as const;
export type GroundSite = (typeof GROUND_SITES)[number];
export type GroundForm = "voice" | "hand" | "card" | "private";
export const FORM_OF: Readonly<Record<GroundSite, GroundForm>> = { deliver: "voice", raise: "hand", research: "card", web: "card", lookup: "card", plan: "card", structure: "card", suggest: "card", quiet: "private" };

// ── 후보를 검사 입력으로 ──────────────────────────────────
// 숫자를 찾는 회의 말은 최근 UTT_WINDOW개까지 (회의가 길어도 판정 하나가 오래 걸리지 않게). 닻 발언은 창 밖이어도 넣는다
export const UTT_WINDOW = 400;
// 후보가 들고 오지 않는 칸. 지금 후보(brain/state.ts Candidate)에는 말이 원문에서 따왔다고 내세우는 인용 칸이 없다
const NOT_CARRIED: readonly GroundField[] = ["quote"];
// 찾기를 실제로 도는 길에서 나온 역할. 리서치는 모든 길(기록·자료를 읽고 근거 id를 대는 것, 웹, 노션, 먼저 꺼내기의 찾아보기)이 찾기다.
// 다른 역할은 찾은 것이 없다고 말할 찾기를 돌지 않는다 (어긋남과 피드백이 기록을 고르는 것은 근거를 붙이는 일이지 "없다"를 낼 찾기가 아니다)
const SEARCHING: ReadonlySet<string> = new Set(["research"]);

// ── 후보 안 칸 (c.ground) ───────────────────────────────────
// 근거 하나. id는 기록 id, 자료 사실 id, 또는 web:<차례>, notion:<차례>
export interface GroundSource {
  id: string;
  grade: GroundGrade; // 코드가 그 자리에서 붙인 등급
  text?: string; // 원문 (코드가 쥔 것만. 웹은 모델 답이 그 주소에 붙인 인용 글이 있을 때만)
  confirmed?: boolean; // 확정 항목이면 true, 합의 전 제안이면 false
}
export interface GroundCarry {
  sources?: GroundSource[];
  search?: GroundNone; // 이 말을 낸 길이 돈 찾기: 무엇으로 찾았고 몇 개가 나왔나
}
// 크기 상한: 원문 하나는 노션 답 쓰기가 모델에 넣은 길이(4000자)와 제목 200자까지, 근거는 8개까지, 찾은 말은 200자까지
export const GROUND_TEXT_MAX = 4000;
export const GROUND_TITLE_MAX = 200;
export const GROUND_SOURCES_MAX = 8;
export const GROUND_QUERY_MAX = 200;
const cut = (s: unknown, n: number) => (typeof s === "string" ? s.slice(0, n) : "");
const hitsOf = (n: unknown) => (typeof n === "number" && Number.isFinite(n) ? n : 0);

// 후보(또는 들고 있는 결과)에 싣는다. 세지 않는 칸이라 펼침과 JSON에 안 실린다. 던지지 않는다
function put(target: object, g: GroundCarry): void {
  try {
    const sources = Array.isArray(g.sources) ? g.sources.slice(0, GROUND_SOURCES_MAX) : undefined;
    const value: GroundCarry = { ...(sources ? { sources } : {}), ...(g.search ? { search: { query: cut(g.search.query, GROUND_QUERY_MAX), hits: hitsOf(g.search.hits) } } : {}) };
    Object.defineProperty(target, "ground", { value, enumerable: false, writable: true, configurable: true });
  } catch {
    /* 그림자는 두뇌로 안 던진다 */
  }
}
export function groundCarryOf(x: object | undefined): GroundCarry | undefined {
  const g = (x as { ground?: unknown } | undefined)?.ground;
  return g && typeof g === "object" ? (g as GroundCarry) : undefined;
}

// 먼저 꺼내기의 찾아보기가 맡겨 둔 찾기 결과 (carryGround.lookup, plan, lookupEnd). 회의 객체가 열쇠이고 회의마다 하나뿐이다.
// lookup과 lookupEnd 사이는 동기라 다른 찾기의 결과와 섞이지 않는다. 그림자에서만 찬다
const pendingPlan = new WeakMap<object, GroundCarry>();

// 자리마다 싣는 함수. 부르는 쪽은 언제나 `if (GROUND.mode === "shadow")` 안에서 부른다. 인자는 그 자리가 이미 쥔 값 그대로 넘기고 옮기는 일은 여기서 한다
export const carryGround = {
  // 기록·자료 리서치 (team-roles.ts research): 모델이 기록과 자료 전체를 읽고 근거 id를 댄다. 실제로 있는 근거 id 수를 찾은 수로 본다
  records(c: Candidate, query: string, nodeIds: readonly string[], factIds: readonly string[]): void {
    try {
      put(c, { search: { query, hits: nodeIds.length + factIds.length } });
    } catch {
      /* 안 던진다 */
    }
  },
  // 웹 리서치 (web.ts webResearch): 등급은 바깥 글. 원문은 모델 답이 그 주소에 붙인 인용 글(cited_text)뿐이고, 결과를 바꾸는 곳(anthropic.ts)이
  // 그림자에서만 옆 표에 남긴 것을 찾은 곳 객체로 꺼낸다. 인용이 안 붙은 찾은 곳은 원문이 없다 (페이지 글은 암호화되어 온다)
  web(c: Candidate, query: string, sources: readonly { title: string; url: string }[]): void {
    try {
      put(c, {
        sources: sources.map((s, i) => {
          const text = webCitedTextOf(s);
          return { id: `web:${i}`, grade: "outside" as const, ...(typeof text === "string" && text ? { text: cut(text, GROUND_TEXT_MAX) } : {}) };
        }),
        search: { query, hits: sources.length },
      });
    } catch {
      /* 안 던진다 */
    }
  },
  // 먼저 꺼내기의 찾아보기 (web.ts lookup): 모델이 기록과 자료 전체를 읽고 근거 id를 댄다 (기록 리서치와 같은 찾기). 실제로 있는 근거 id 수를 찾은 수로 본다.
  // 후보는 이 찾기 뒤에 sayProactive 안에서 생긴다 (여럿이면 newCandidate, 1:1이면 sayNow). 그래서 lookup이 sayProactive를 부르기 바로 앞에 회의마다 하나 맡겨 두고,
  // 그 안에서 처음 생긴 리서치 후보(plan)가 가져가며, 부름이 끝나면 lookupEnd가 남은 것을 비운다 (후보가 안 생긴 길의 것이 다음 후보로 새지 않게)
  lookup(m: Meeting, query: string, ids: readonly string[]): void {
    try {
      const real = ids.filter((id) => m.ctx?.nodes?.has(id) || m.ctx?.facts?.has(id));
      pendingPlan.set(m, { sources: real.map((id) => ({ id, grade: "material" as const })), search: { query, hits: real.length } });
    } catch {
      /* 안 던진다 */
    }
  },
  plan(m: Meeting, c: Candidate): void {
    try {
      if (c.kind !== "research") return;
      const g = pendingPlan.get(m);
      if (!g) return;
      pendingPlan.delete(m);
      put(c, g);
    } catch {
      /* 안 던진다 */
    }
  },
  lookupEnd(m: Meeting): void {
    try {
      pendingPlan.delete(m);
    } catch {
      /* 안 던진다 */
    }
  },
  // 노션 리서치 (lookup.ts lookupAnswer): 답 쓰기에 쓴 페이지(used)의 글을 모델에 넣은 길이만큼. 찾은 페이지 수(hits)가 찾기 결과
  notion(c: Candidate, query: string, hits: readonly LookupHit[], used: readonly LookupHit[]): void {
    try {
      put(c, { sources: used.map((h, i) => ({ id: `notion:${i}`, grade: "material" as const, text: `${cut(h.title, GROUND_TITLE_MAX)} ${cut(h.text, GROUND_TEXT_MAX)}` })), search: { query, hits: hits.length } });
    } catch {
      /* 안 던진다 */
    }
  },
  // 들고 있던 결과를 나중에 말하는 후보 (web.ts webGapTick, 들고 있기는 research와 webResearch), 그리고 끊긴 말을 다시 말하는 후보
  // (turns.ts respeak, 남은 문장으로 새 후보를 만든다): 처음 후보에 실은 것을 그대로 옮긴다
  copy(from: object, to: object): void {
    try {
      const g = groundCarryOf(from);
      if (g) put(to, g);
    } catch {
      /* 안 던진다 */
    }
  },
  // 들고 있는 결과에 기록·자료 근거를 같이 싣는다 (기록 리서치는 근거 id를 후보 칸 nodeIds, factIds로 들고 있어서 새 후보로 옮길 때 빠진다)
  held(c: Candidate, h: object): void {
    try {
      const g = groundCarryOf(c);
      const sources: GroundSource[] = [];
      for (const id of c.nodeIds ?? []) sources.push({ id, grade: "material" });
      for (const id of c.factIds ?? []) sources.push({ id, grade: "material" });
      put(h, { ...(g ?? {}), ...(sources.length ? { sources: [...sources, ...(g?.sources ?? [])] } : {}) });
    } catch {
      /* 안 던진다 */
    }
  },
};

// ── 발언의 수 (발언 객체마다 한 번) ─────────────────────────
// 열쇠는 회의의 발언 객체다. 글이 바뀌었으면 다시 뽑는다. 발언은 고치지 않는다
const uttNumbers = new WeakMap<object, { text: string; nums: readonly NumberMention[] }>();
function numbersOfUtt(u: Utt): readonly NumberMention[] {
  const text = u.text ?? "";
  const hit = uttNumbers.get(u);
  if (hit && hit.text === text) return hit.nums;
  const nums = koreanNumbers(text);
  uttNumbers.set(u, { text, nums });
  return nums;
}
// 판정에 넘기는 발언. 수(numbers)는 판정이 숫자를 볼 때만 읽어서 그때 뽑는다
function uttView(u: Utt): GroundUtterance {
  return {
    id: String(u.id),
    text: u.text ?? "",
    grade: gradeOfUtt(u),
    get numbers() {
      return numbersOfUtt(u);
    },
  };
}

// 발언의 출처 등급: 입구 그림자(MEETY_ENTRY=shadow)가 실은 등급이 있으면 그것, 없으면 미티가 말하던 동안 들어온 말은 미티 자신의 말일 수 있어 self(근거가 못 됨)
function gradeOfUtt(u: Utt): GroundGrade {
  const g = (u as { entry?: { grade?: unknown } }).entry?.grade;
  if (typeof g === "string" && (GROUND_GRADES as readonly string[]).includes(g)) return g as GroundGrade;
  return u.echo ? "self" : "meeting_talk";
}

// 후보가 실제로 들고 있는 것: 역할, 내보내는 글, 이 후보를 세운 발화(uttId), 기록 id(nodeIds), 자료 사실 id(factIds),
// 근거 표시(evidence. 웹과 노션은 제목과 주소만), 그리고 그림자에서 실은 후보 안 칸(c.ground). words는 카드처럼 후보의 문장과 다른 글이 나가는 자리에서만 준다
export function groundInputOf(m: Meeting, c: Candidate, words?: readonly string[]): GroundInput {
  const all = m.utts ?? [];
  const from = Math.max(0, all.length - UTT_WINDOW);
  const recent = all.slice(from);
  const utterances: GroundUtterance[] = recent.map(uttView);
  const anchor = c.uttId > 0 ? String(c.uttId) : undefined;
  if (anchor && !recent.some((u) => String(u.id) === anchor)) {
    const u = all.find((x) => String(x.id) === anchor);
    if (u) utterances.push(uttView(u));
  }
  const memory: GroundMemory[] = [];
  const memIds: string[] = [];
  for (const id of c.nodeIds ?? []) {
    memIds.push(id);
    const n = m.ctx?.nodes?.get(id);
    if (n) memory.push({ id, text: [n.title, n.body, n.quote].filter(Boolean).join(" "), grade: "material", confirmed: isConfirmed(n) });
  }
  for (const id of c.factIds ?? []) {
    memIds.push(id);
    const f = m.ctx?.facts?.get(id);
    // 올린 자료의 사실은 적힌 그대로의 기록이라 확정 항목으로 본다 (3절 어긋남의 닻이 "자료 사실 id"를 받는다)
    if (f) memory.push({ id, text: [f.text, f.quote].filter(Boolean).join(" "), grade: "material", confirmed: true });
  }
  const carry = groundCarryOf(c);
  if (carry?.sources) {
    // 후보를 만든 자리가 실은 근거: 코드가 붙인 등급과 코드가 쥔 원문. 이미 넣은 기록·자료 id는 건너뛰고, 원문이 없는 기록·자료 id는 회의 맥락에서 찾는다
    for (const s of carry.sources) {
      if (!s || typeof s.id !== "string" || memIds.includes(s.id)) continue;
      memIds.push(s.id);
      const n = s.text === undefined ? m.ctx?.nodes?.get(s.id) : undefined;
      const f = s.text === undefined && !n ? m.ctx?.facts?.get(s.id) : undefined;
      if (n) memory.push({ id: s.id, text: [n.title, n.body, n.quote].filter(Boolean).join(" "), grade: s.grade, confirmed: isConfirmed(n) });
      else if (f) memory.push({ id: s.id, text: [f.text, f.quote].filter(Boolean).join(" "), grade: s.grade, confirmed: true });
      else memory.push({ id: s.id, grade: s.grade, ...(typeof s.text === "string" ? { text: s.text } : {}), ...(typeof s.confirmed === "boolean" ? { confirmed: s.confirmed } : {}) });
    }
  } else {
    // 후보 안 칸이 없는 후보 (그림자 전에 만든 후보, 칸을 싣지 않는 자리): 기록도 자료도 아닌 근거 표시는 제목과 주소(loc)만 있다.
    // 등급은 라벨로 짐작한다 (노션으로 시작하면 material, 아니면 outside). 원문은 없다
    (c.evidence ?? []).forEach((e, i) => {
      if (!e || e.nodeId || e.docId || !e.loc) return;
      const id = `ext:${i}`;
      memIds.push(id);
      memory.push({ id, grade: /^노션/.test(e.label ?? "") ? "material" : "outside" });
    });
  }
  const sentences = words ?? c.sentences ?? [];
  // "없다" (target.md 9절): 말이 찾아도 없다고 하고 후보가 그 길의 찾기 결과를 들고 왔으면 그것을 구조화된 칸으로 넘긴다.
  // 찾기를 도는 길(리서치)인데 결과가 없으면 못 본 칸(search). 찾기가 없는 길은 문장 꼴이라 실패로 남는다
  const claimsNone = NONE_SENTENCE.test(sentences.join(" "));
  const search = carry?.search;
  const notCarried: readonly GroundField[] = SEARCHING.has(c.kind) && !search ? [...NOT_CARRIED, "search"] : NOT_CARRIED;
  return {
    kind: c.kind,
    sentences,
    evidence: { utterances: anchor ? [anchor] : [], memory: memIds },
    ...(claimsNone && search ? { none: { query: search.query, hits: search.hits } } : {}),
    utterances,
    memory,
    notCarried,
  };
}

// ── 표 ─────────────────────────────────────────────────
export interface GroundRoleTally {
  checked: number;
  pass: number;
  fail: number;
  notCheckable: number; // 실패는 없고 못 본 칸이 있었던 수
  outsideOnly: number; // 바깥 글에만 선 말
  reasons: Partial<Record<GroundReason, number>>; // 실패마다 까닭 코드 (한 번에 여럿일 수 있다)
  missing: Partial<Record<GroundField, number>>; // 못 본 칸 (실패한 판정에도 센다: 어느 칸이 없는지 보려고)
  sites: Partial<Record<GroundSite, number>>;
}
export interface GroundShadowTable {
  checked: number;
  errors: number; // 그림자 계산이 던진 수 (지금 코드는 그대로 간다)
  skipped: number; // 역할이 아닌 말 (부름 답, 설정 대답)
  roles: Partial<Record<RoleKind, GroundRoleTally>>;
}

const tables = new WeakMap<object, GroundShadowTable>();
export function groundShadowOf(owner: object): GroundShadowTable | undefined {
  return tables.get(owner);
}
function tableOf(owner: object): GroundShadowTable {
  let t = tables.get(owner);
  if (!t) {
    t = { checked: 0, errors: 0, skipped: 0, roles: {} };
    tables.set(owner, t);
  }
  return t;
}
function noteError(owner: object) {
  try {
    tableOf(owner).errors++;
  } catch {
    /* 그림자는 두뇌로 안 던진다 */
  }
}
const REASON_SET: ReadonlySet<string> = new Set(GROUND_REASONS);
const FIELD_SET: ReadonlySet<string> = new Set(GROUND_FIELDS);

function tally(t: GroundShadowTable, role: RoleKind, site: GroundSite, v: GroundVerdict) {
  const r = (t.roles[role] ??= { checked: 0, pass: 0, fail: 0, notCheckable: 0, outsideOnly: 0, reasons: {}, missing: {}, sites: {} });
  t.checked++;
  r.checked++;
  if (v.status === "pass") r.pass++;
  else if (v.status === "fail") r.fail++;
  else r.notCheckable++;
  if (v.outsideOnly) r.outsideOnly++;
  for (const f of v.reasons) if (REASON_SET.has(f.code)) r.reasons[f.code] = (r.reasons[f.code] ?? 0) + 1;
  for (const f of v.notCheckable) if (FIELD_SET.has(f)) r.missing[f] = (r.missing[f] ?? 0) + 1;
  r.sites[site] = (r.sites[site] ?? 0) + 1;
}

// 내보내는 자리 하나에서: 입력을 만들고 판정하고 센다. 막지 않는다
// scope: 사설 자리는 그 사설의 받는 사람 범위(private:<받는 사람>)를 넘긴다. 사설 자리에서 범위가 없으면 가장 좁게("private:") 적는다 (target.md 6절, 9절 사설 누출 0)
function observe(m: Meeting, c: Candidate, site: GroundSite, words?: readonly string[], scope?: TrailScope): void {
  try {
    const t = tableOf(m);
    if (!isTrailRole(c.kind)) {
      t.skipped++;
      return;
    }
    const role = c.kind as RoleKind;
    const v = ground(groundInputOf(m, c, words));
    tally(t, role, site, v);
    if (TRAIL.on)
      append(m, Date.now(), {
        ...(typeof m.id === "string" ? { meetingId: m.id } : {}),
        ...(FORM_OF[site] === "private" ? { scope: scope && scope.startsWith("private:") ? scope : ("private:" as const) } : {}),
        kind: "ground",
        body: { role, site, form: FORM_OF[site], status: v.status, reasons: v.reasons.map((f) => f.code), missing: v.notCheckable, grades: v.grades, outsideOnly: v.outsideOnly, actionId: c.actionId, uttId: c.uttId },
      });
  } catch {
    noteError(m);
  }
}

// ── 자리마다 부르는 함수 ───────────────────────────────────
// 부르는 쪽은 언제나 `if (GROUND.mode === "shadow")` 안에서 부른다. 객체로 묶어 둔 것은 시험이 엿보게 하려는 것이다
export const groundShadow = {
  out(m: Meeting, c: Candidate, site: GroundSite, words?: readonly string[], scope?: TrailScope) {
    observe(m, c, site, words, scope);
  },
};
