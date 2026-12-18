// 회의 여는 말 규칙 (개선 루프 주기 3, T1-opening-race, decisions.md D36과 D37).
//
// 지금 길(race): 화면이 붙고 1.5초 뒤 openMeeting이 상태 메모(state)와 먼저 꺼내기 판단(plan)을 차례로 부르고, 답이 오면
// sayNow로 문 없이 바로 소리로 낸다. 접는 조건은 답이 온 때에 "첫 발화의 final이 이미 왔나"뿐이다 (proactive.ts plan의
// latestRealId 검사, partial 검사). 그래서 같은 대본도 두 모델 호출이 첫 final보다 0.2~0.5초 먼저 끝나면 나가고 늦으면 접힌다.
//
// 이 파일의 규칙(rule, rule_voice): 낼지 말지를 회의 사실로 정한다.
//   1. 미티가 준비된 때(화면이 붙고 미리 만든 말 준비가 끝난 때, readyAt)부터 잰다.
//   2. 회의가 시작된 뒤 사람이 한 번이라도 말했으면(말 시작 /speech, 중간 글, final, 사람 말 뒤 틈) 여는 말은 영영 안 낸다.
//   3. 사람이 아무도 말하지 않은 채 readyAt + quietMs가 지나야 낸다. 줄이 그보다 먼저 와도 그때까지 쥐고 있는다.
//   4. readyAt + maxMs가 지나도록 줄이 안 오면 버린다 (늦음).
//   5. 낼 때는 발언권 문(floor.ts decideFloor)을 지난다. 지금 값(CURRENT)에 "말이 없던 회의 첫머리도 틈"(silentStartIsGap)만 켠다.
// 판단 시각이 모두 readyAt에서 정해진 거리라서, 모델 응답 속도는 줄이 maxMs 안에 오는지에만 걸린다.
//
// 기획이 엇갈린다: meety-plan.md 7절은 "회의 시작 안내는 자막 한 줄만(음성 공지 금지)", 12절(10/31 기헌)은 "미티가 회의 열기".
// 조심스러운 쪽을 규칙의 기본으로 둔다: rule은 여는 말을 소리 없이 화면 카드로 낸다 (6절의 자막 줄이 아니라 캔버스 카드). 소리로 여는 것은 rule_voice로만.
//
// 스위치 MEETY_OPENING (기본 race)
//   race        지금 그대로. 모델 입력과 내보내는 사건이 이 파일이 없던 때와 글자 그대로 같다 (tests/live/opening/)
//   shadow      동작은 race. 규칙이라면 낼지 말지를 회의마다 적기만 한다 (busy에 안 들고, 사건과 모델 입력을 안 바꾼다).
//               MEETY_TRAIL=on이면 회의마다 기록 한 줄(kind "opening", shadow: true)로 남는다. 발언권 문은 그림자에서 안 본다
//   rule        규칙으로 정하고, 낼 때는 화면 카드(제목 "회의 시작", 캔버스 글 카드)로. 캐릭터 밑 자막 줄이 아니다
//   rule_voice  규칙으로 정하고, 낼 때는 문이 소리를 주면 소리로, 아니면 카드로
// 상태는 회의 객체를 열쇠로 한 WeakMap에 둔다 (Meeting에 칸을 더하지 않으니 되살리기, snapshot, 저장에 섞이지 않는다).
import { evidenceFor } from "./context";
import type { ActionKind } from "./contract";
import { splitSentences } from "./rules";
import { CURRENT, decideFloor, type FloorCode, type FloorConfig, type FloorForm } from "./floor";
import { floorInputOf } from "./floor-shadow";
import { TRAIL, append, fire, hold, type HoldCode } from "./trail";
import { TIMING, type Candidate, type Meeting } from "./brain/state";
import { emit, fail, track } from "./brain/runtime";
import { updateState } from "./brain/memory";
import { newCandidate } from "./brain/conflict";
import { deliver, frontReady } from "./brain/speak";
import { OPEN_TRIGGER, keepThought, pace, plan } from "./brain/proactive";

// ── 스위치 ─────────────────────────────────────────────
export const OPENING_MODES = ["race", "shadow", "rule", "rule_voice"] as const;
export type OpeningMode = (typeof OPENING_MODES)[number];
export function openingModeOf(raw: string | undefined): OpeningMode {
  const v = raw?.trim();
  return v === "shadow" || v === "rule" || v === "rule_voice" ? v : "race";
}
export const OPENING: { mode: OpeningMode } = { mode: openingModeOf(process.env.MEETY_OPENING) };
export const openingRuled = (): boolean => OPENING.mode === "rule" || OPENING.mode === "rule_voice";

// 규칙의 시간 값 (ms). 시험이 바꿔 볼 수 있게 객체로 둔다
//   lookMs   준비된 뒤 이만큼 지나 처음 본다. 이때 이미 누가 말했으면 판단 모델도 안 부른다
//   quietMs  준비된 뒤 아무도 말하지 않은 채 이만큼 지나야 연다 (정해진 조용한 틈)
//   maxMs    준비된 뒤 이만큼 지나도록 줄이 안 오면 버린다
export const OPENING_RULE = { lookMs: 500, quietMs: 3000, maxMs: 20_000 };

// 여는 말이 지나는 발언권 문: 지금 값 그대로에 회의 첫머리의 조용함만 틈으로 친다 (TARGET의 silentStartIsGap과 같은 뜻)
export const OPENING_FLOOR: FloorConfig = { ...CURRENT, name: "opening", silentStartIsGap: true };

// ── 결정 (순수 함수) ────────────────────────────────────
// 까닭 코드 (닫힌 목록). opened만 나감이다. lookup: 여는 판단이 찾아보기(LOOKUP)를 내서 생각으로 보관함 (규칙 길은 찾아보기로 열지 않는다)
export const OPENING_CODES = ["opened", "human_first", "no_text", "late", "floor", "ended", "role_off", "lookup"] as const;
export type OpeningCode = (typeof OPENING_CODES)[number];

export interface OpeningFacts {
  now: number;
  readyAt: number | null; // 미티가 준비된 때 (아직이면 null)
  humanSpoke: boolean; // 회의가 시작된 뒤 사람이 한 번이라도 말했나
  ended: boolean;
  eligible: boolean; // 먼저 꺼내기를 하는 다이얼이고 발표 꼴이 아님 (race의 openMeeting 첫 조건과 같다)
  text: "pending" | "ready" | "none"; // 여는 줄: 아직 안 옴, 왔음, 모델이 안 냄(NONE이나 접음)
}
export type OpeningDecision = { act: "go" } | { act: "drop"; code: Exclude<OpeningCode, "opened" | "lookup"> } | { act: "wait"; until: number | null };

export function decideOpening(f: OpeningFacts, cfg: typeof OPENING_RULE = OPENING_RULE): OpeningDecision {
  if (!f.eligible) return { act: "drop", code: "role_off" };
  if (f.ended) return { act: "drop", code: "ended" };
  if (f.humanSpoke) return { act: "drop", code: "human_first" }; // 사람이 먼저 말했으면 영영 안 연다 (meety-plan 7절)
  if (f.readyAt === null) return { act: "wait", until: null };
  if (f.text === "none") return { act: "drop", code: "no_text" };
  if (f.now >= f.readyAt + cfg.maxMs) return { act: "drop", code: "late" };
  if (f.now < f.readyAt + cfg.quietMs) return { act: "wait", until: f.readyAt + cfg.quietMs };
  if (f.text === "pending") return { act: "wait", until: null };
  return { act: "go" };
}

// 회의가 시작된 뒤 사람이 한 번이라도 말했나. 사람 final, 중간 글, 말 시작(/speech), 사람 말 뒤의 틈 가운데 하나.
// 한 번 선 뒤 지워지지 않는다는 것은 지금의 음성 서버에 기대는 사실이다: onGap은 lastSpeechAt을 0으로 되돌리는데,
// 그 틈의 after_id가 1 이상이라(voice/server.py가 받아쓴 조각 번호를 넣는다) lastGap.afterId > 0으로 남는다.
// after_id 0인 틈(말 시작만 있고 받아쓴 조각이 없는 틈)이 오면 이 사실이 지워질 수 있다
export function humanSpoke(m: Meeting): boolean {
  return m.utts.some((u) => !u.echo) || m.firstPartialAt.size > 0 || m.lastSpeechAt > 0 || (m.lastGap?.afterId ?? 0) > 0;
}
const eligible = (m: Meeting) => !!pace(m) && m.mode !== "presentation";

// ── 회의마다의 상태 ─────────────────────────────────────
interface Line {
  tag: string;
  sentences: string[];
  ids: string[];
}
export interface OpeningOutcome {
  go: boolean;
  code: OpeningCode;
  at: number; // 정한 때 (readyAt 기준 ms는 at - readyAt)
  form?: "card" | "sound";
  floor?: FloorCode; // 문을 지날 때 문의 코드
  actionId?: string;
}
export interface OpeningRecord {
  mode: OpeningMode;
  subAt: number;
  readyAt: number | null;
  line?: Line | null; // undefined: 아직 안 옴, null: 모델이 안 냄
  lookup?: boolean; // 여는 판단이 찾아보기(LOOKUP)를 내서 생각으로 보관했다 (규칙 길만)
  outcome?: OpeningOutcome; // rule, rule_voice: 실제로 한 것
  would?: OpeningOutcome; // shadow: 규칙이라면 했을 것 (줄이 제때 왔다고 치고, 발언권 문은 안 보고)
}
const records = new WeakMap<Meeting, OpeningRecord>();
export function openingOf(m: Meeting): Readonly<OpeningRecord> | undefined {
  return records.get(m);
}
function recordFor(m: Meeting): OpeningRecord {
  let r = records.get(m);
  if (!r) records.set(m, (r = { mode: OPENING.mode, subAt: Date.now(), readyAt: null }));
  return r;
}
const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, Math.max(0, ms)));

// proactive.ts sayProactive가 규칙 길의 여는 줄을 여기 맡긴다 (그 자리에서는 아무것도 내보내지 않는다)
export function stashOpening(m: Meeting, tag: string, sentences: string[], ids: string[]) {
  recordFor(m).line = { tag, sentences, ids };
}
// proactive.ts plan이 규칙 길의 여는 판단에서 찾아보기(LOOKUP)가 나오면 찾아보기를 부르지 않고 여기 맡긴다.
// race처럼 찾아보기 길로 보내면 그 결과가 규칙(조용한 틈, 사람이 먼저 말함)을 거치지 않고 모델 속도대로 나가기 때문이다.
// 찾을 거리는 생각으로 보관한다 (다음 먼저 꺼내기 판단이 "아까 떠올려 둔 생각"으로 본다). 여는 말은 안 낸다
export function keepOpeningLookup(m: Meeting, query: string, atId: number) {
  recordFor(m).lookup = true;
  keepThought(m, "LOOKUP", query, atId);
}

// 사건 기록 까닭 코드 (닫힌 목록 trail.ts에 있는 것으로 옮긴다. 여는 말 코드는 body.opening에 그대로).
// 판단 모델이 낸 여는 줄을 규칙이 접을 때만 판정(hold)을 적는다. 그때만 쓰이는 코드
const HOLD_OF: Partial<Record<OpeningCode, HoldCode>> = {
  human_first: "speaking",
  late: "stale_think",
  floor: "speaking",
  ended: "ended",
  role_off: "role_off",
};

// 회의마다 기록 한 줄 (kind "opening", 판정이 아니다. 역할 채점과 네 갈래 셈은 이 줄을 안 읽는다). 글은 없고 코드와 시각만
function note(m: Meeting, r: OpeningRecord, out: OpeningOutcome, shadow: boolean) {
  if (!TRAIL.on) return;
  append(m, out.at, {
    meetingId: typeof m.id === "string" ? m.id : undefined,
    kind: "opening",
    body: { mode: r.mode, shadow, go: out.go, code: out.code, ...(out.form ? { form: out.form } : {}), ...(out.floor ? { floor: out.floor } : {}), msFromReady: r.readyAt === null ? null : out.at - r.readyAt, ...(shadow ? {} : { line: r.line === undefined ? "pending" : r.line === null ? "none" : "ready" }), ...(r.lookup ? { lookup: true } : {}) },
  });
}

// 정한 뒤에는 쥐고 있던 여는 줄의 글을 비운다 (상태에 회의 글을 남기지 않는다)
const forget = (r: OpeningRecord) => {
  if (r.line) r.line = { tag: r.line.tag, sentences: [], ids: [] };
};
// 판정(hold)은 판단 모델이 낸 여는 줄을 규칙이 접을 때만 적는다. 판단을 안 불렀으면(race도 그때는 안 적는다) 안 적고,
// 판단이 줄을 안 냈으면 판단(plan)이 이미 제 까닭으로 적었으니 또 안 적는다. 그래야 race와 같은 셈이 된다
function settle(m: Meeting, r: OpeningRecord, out: OpeningOutcome) {
  r.outcome = out;
  const code = HOLD_OF[out.code];
  if (TRAIL.on && !out.go && r.line && r.line.sentences.length && code) hold(m, out.at, "suggest", code, { uttId: 0, via: "opening", opening: out.code });
  note(m, r, out, false);
  forget(r);
}

const facts = (m: Meeting, r: OpeningRecord, text: OpeningFacts["text"]): OpeningFacts => ({ now: Date.now(), readyAt: r.readyAt, humanSpoke: humanSpoke(m), ended: m.ended, eligible: eligible(m), text });
const textOf = (r: OpeningRecord): OpeningFacts["text"] => (r.line === undefined ? "pending" : r.line === null ? "none" : "ready");

// ── 규칙 길 (rule, rule_voice) ───────────────────────────
// runtime.ts subscribe가 race 대신 부른다. 상태 메모는 race와 같은 때 같은 조건으로 부른다 (다른 역할이 읽는 메모가 스위치로 안 바뀌게)
export function startOpeningRule(m: Meeting) {
  const r = recordFor(m);
  r.mode = OPENING.mode;
  r.subAt = Date.now();
  const memo = new Promise<void>((done) => {
    setTimeout(() => {
      // race의 openMeeting 앞 절반과 같은 조건 (이 판단은 상태 메모를 부를지만 정한다. 여는 말은 아래 규칙이 정한다)
      const talking = m.utts.length > 0 || m.firstPartialAt.size > 0;
      if (!pace(m) || m.mode === "presentation" || talking || m.ended) return done();
      void track(m, updateState(m, "회의 시작 전"))
        .catch((e) => fail(m, "plan", e))
        .finally(done);
    }, TIMING.openingDelayMs);
  });
  // 준비된 때와 처음 보는 때까지는 busy에 안 든다 (사람이 먼저 말한 회의에서는 race와 같은 때에 같은 것만 돈다)
  void m.templatesReady.then(() => {
    r.readyAt = Date.now();
    setTimeout(() => {
      const d = decideOpening(facts(m, r, "pending"));
      if (d.act === "drop") return settle(m, r, { go: false, code: d.code, at: Date.now() });
      void track(m, openLater(m, r, memo)).catch((e) => fail(m, "plan", e));
    }, OPENING_RULE.lookMs);
  });
}

// 아직 아무도 말하지 않았다: 줄을 만들고 조용한 틈이 끝날 때까지 쥐었다가 문을 지나 낸다
async function openLater(m: Meeting, r: OpeningRecord, memo: Promise<void>): Promise<void> {
  await memo; // 상태 메모가 끝난 뒤에 판단 (race와 같은 차례)
  let d = decideOpening(facts(m, r, "pending"));
  if (d.act === "drop") return settle(m, r, { go: false, code: d.code, at: Date.now() });
  await plan(m, OPEN_TRIGGER, 0, true); // 줄이 나오면 sayProactive가 stashOpening으로 맡긴다
  if (r.line === undefined) r.line = null; // 모델이 NONE이거나 plan이 접었다 (찾아보기를 냈으면 생각으로 보관했다)
  if (r.lookup && !r.line) return settle(m, r, { go: false, code: "lookup", at: Date.now() });
  for (;;) {
    d = decideOpening(facts(m, r, textOf(r)));
    if (d.act !== "wait") break;
    if (d.until === null) break; // 줄은 이미 정해졌으니 오지 않는다 (막힘 막이)
    await pause(d.until - Date.now());
  }
  if (d.act === "wait") return settle(m, r, { go: false, code: "no_text", at: Date.now() });
  if (d.act === "drop") return settle(m, r, { go: false, code: d.code, at: Date.now() });
  openNow(m, r);
}

// 문을 지나 낸다. rule은 화면 카드만, rule_voice는 소리를 먼저 보고 안 되면 카드로 (사다리는 아래로만)
function openNow(m: Meeting, r: OpeningRecord) {
  const line = r.line!;
  const now = Date.now();
  const kind: ActionKind = "suggest"; // 여는 말은 제안·추천 (찾아보기 LOOKUP으로 열지는 않지만 와도 제안으로 낸다)
  const sentences = line.sentences.flatMap(splitSentences);
  const probe = { actionId: "opening", kind, uttId: 0, state: "ready", t: { ready: now }, verified: true, hold: false, sentences } as unknown as Candidate;
  const gate = (form: FloorForm) => {
    const input = floorInputOf(m, probe, { path: "self", form, front: !frontReady(m), now });
    return input ? decideFloor(input, OPENING_FLOOR) : null;
  };
  let d = OPENING.mode === "rule_voice" ? gate("sound") : null;
  if (!d || d.act !== "sound") d = gate("card");
  if (!d || (d.act !== "sound" && d.act !== "card")) return settle(m, r, { go: false, code: "floor", at: now, ...(d ? { floor: d.code } : {}) });
  const nodeIds = line.ids.filter((id) => m.ctx.nodes.has(id));
  const factIds = line.ids.filter((id) => m.ctx.facts.has(id));
  const evidence = evidenceFor(m.ctx, nodeIds, factIds);
  m.proposed.push({ text: line.sentences.join(" "), ids: line.ids, tag: line.tag });
  const u = { id: 0, t0: 0, t1: 0, text: "", receivedAt: now };
  const c = newCandidate(m, u, kind, { sentences, evidence, nodeIds, factIds, verified: true });
  m.openingIds.add(c.actionId);
  if (d.act === "sound") {
    c.state = "ready";
    c.t.ready = now;
    deliver(m, c, "ready");
  } else {
    c.state = "shown";
    c.t.delivered = now;
    emit(m, { type: "show", actionId: c.actionId, canvas: { kind: "text", title: "회의 시작", lines: sentences }, ttlMs: 90_000 });
    if (TRAIL.on) fire(m, now, "suggest", "card", { actionId: c.actionId, uttId: 0, via: "opening" });
  }
  r.outcome = { go: true, code: "opened", at: now, form: d.act, floor: d.code, actionId: c.actionId };
  note(m, r, r.outcome, false);
  forget(r);
}

// ── 그림자 (shadow) ──────────────────────────────────────
// 동작은 race가 정한다. 같은 회의에서 규칙이라면 lookMs와 quietMs에 무엇을 정했을지 적는다.
// 줄은 race 길이 만드니 "줄이 제때 왔다면"으로 적는다. 발언권 문은 안 본다 (race의 여는 말이 이미 나갔으면 그 소리가
// 쿨다운과 미티 말 상태를 바꿔 규칙이라면 받았을 문 답을 여기서는 알 수 없다). 그래서 would가 opened여도 rule은 floor로 접을 수 있다.
// MEETY_TRAIL=on이면 정한 때에 기록 한 줄(kind "opening", shadow: true)을 남긴다. 타이머는 busy에 안 들고 프로세스를 붙잡지 않는다
export function startOpeningShadow(m: Meeting) {
  const r = recordFor(m);
  r.mode = "shadow";
  r.subAt = Date.now();
  const later = (ms: number, fn: () => void) => (setTimeout(fn, ms) as unknown as { unref?: () => void }).unref?.();
  void m.templatesReady.then(() => {
    r.readyAt = Date.now();
    later(OPENING_RULE.lookMs, () => {
      if (r.would) return;
      const d = decideOpening(facts(m, r, "pending"));
      if (d.act === "drop") note(m, r, (r.would = { go: false, code: d.code, at: Date.now() }), true);
    });
    later(OPENING_RULE.quietMs, () => {
      if (r.would) return;
      const d = decideOpening({ ...facts(m, r, "ready"), now: r.readyAt! + OPENING_RULE.quietMs });
      r.would = d.act === "go" ? { go: true, code: "opened", at: Date.now() } : { go: false, code: d.act === "drop" ? d.code : "no_text", at: Date.now() };
      note(m, r, r.would, true);
    });
  });
}

// 그림자 회의 하나의 한 줄 요약: 규칙이라면 낼 것인가, race가 실제로 냈는가
export function openingShadowRow(m: Meeting): { would: boolean | null; code: OpeningCode | null; raceOpened: boolean } {
  const r = records.get(m);
  return { would: r?.would ? r.would.go : null, code: r?.would?.code ?? null, raceOpened: m.openingIds.size > 0 };
}
