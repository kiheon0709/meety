// 사건 기록 (터, docs/pipeline/target.md 6절과 10절 S0). 두뇌가 무엇을 왜 했는지, 특히 참은 자리마다 까닭 코드를 남긴다.
// 스위치 MEETY_TRAIL=on|off, 기본 끔. 끄면 부르는 자리마다 불 하나(TRAIL.on)만 보고 지나간다.
//
// 지키는 것
// - 기록은 회의마다 메모리 배열에 덧붙이기만 한다. 사건은 얼려서 고치지 못한다. 몸통에 넘긴 배열은 적을 때 베껴 얼린다.
// - 크기에 상한이 있다. 넘치면 새 사건을 버리고 버린 수를 센다 (조용히 버리지 않는다).
//   몫은 셋이다. 발언권 문 그림자 사건(kind "floor")은 TRAIL.floorMax까지, 근거 검사 그림자 사건(kind "ground")은 TRAIL.groundMax까지
//   따로 세고, 나머지 사건(판정, 단계 등)과 holdChanged가 건너뛴 참음(repeats)은 함께 TRAIL.max까지 센다.
//   그래서 floor나 ground가 아무리 많아도 역할 판정을 밀어내지 못한다.
//   메모리 상한: 회의 하나에 사건과 repeats를 합쳐 TRAIL.max + TRAIL.floorMax + TRAIL.groundMax개(지금 6만 개)다.
//   sink 묶음은 프로세스에 하나이고 같은 세 몫으로 세어 많아야 그만큼이며, 매크로태스크마다 비운다.
// - 두뇌 길은 기록을 기다리지 않는다. await이 없고, 약속(Promise)을 만들지 않고, 마이크로태스크 순서를 바꾸지 않는다.
//   시각은 부르는 쪽이 준다 (Date.now()를 여기서 부르지 않는다).
// - 기록은 두뇌에 예외를 던지지 않는다. 기록에서 난 오류는 errors로만 센다.
// - 저장(sink)은 고를 수 있고, 회의마다가 아니라 한 프로세스에 하나다. 사건을 모아 다음 매크로태스크(setTimeout 0)에 묶어 넘긴다.
//   sink가 멈추거나 던지거나 2초 걸려도 두뇌가 무엇을 언제 내보내는지는 바뀌지 않는다. sink를 안 달면 타이머도 안 건다.
//   다만 sink가 동기로 바쁘게 돌면(돌려주지 않고 CPU를 쥐면) 이벤트 루프 자체가 막힌다. sink는 비동기로 짜야 한다.
// - 기록은 emit, 화면, 프롬프트, 저장소(live_events)에 들어가지 않는다. 여기 배열과 sink로만 간다.
//
// target.md 6절 사건 꼴에 더한 것 (보고에 같이 적는다)
// - 까닭 코드 ADDED_CODES: 3절 표에 없던 코드. 지금 두뇌의 참는 자리에 맞춰 더했다 (verify_pending도 여기).
// - 사건 꼴 kind "step"과 닫힌 목록 STEP_KINDS: 판정이 아닌 단계 (리서치 찾기 시작 search_start, 소리로 나간 말이 끊김 barge_in,
//   후보가 틈이나 확인을 기다림 wait, 끝 판정 뒤에 그 후보에 일어난 일 after). 완결성(completeness)에는 안 센다.
// - holdChanged가 건너뛴 참음은 사건 대신 repeats에 (역할, 코드, 발화 번호)만 남긴다.
// - 발언권 문 그림자 사건 kind "floor"(floor-shadow.ts가 적는다)와 근거 검사 그림자 사건 kind "ground"(ground-shadow.ts가 적는다)는
//   상한 몫을 저마다 따로 쓴다.
//
// 후보마다 끝 판정 하나 (target.md 6절 "후보마다 끝 상태 하나와 까닭 코드 하나")
// - 후보(body.actionId가 있는 판정)의 끝 판정은 그 후보에 처음 적힌 나섬이나 참음 하나다. 기록은 actionId마다 끝 판정을 적었는지 기억한다.
// - 같은 후보에 판정이 또 오면(손든 것을 사람이 받거나 거절함, 카드를 보인 뒤 소리나 손으로도 냄, 손든 뒤 확인에서 버림 등)
//   판정이 아니라 단계 after로 적고 parent에 끝 판정의 seq를 단다. 그래서 끝 판정은 후보마다 하나를 넘지 않는다.
// - 기다림(확인 전이라 쥠, 틈이 안 와 안 냄)은 판정이 아니라 단계 wait로 적는다 (wait 함수). 같은 후보의 같은 기다림은 한 번만 적는다.
import type { RoleKind } from "./contract";

export const TRAIL = {
  on: process.env.MEETY_TRAIL === "on",
  max: 20_000, // 회의 하나에 남기는 사건 수 상한 (floor 말고 모든 사건과 repeats를 합쳐서)
  floorMax: 20_000, // 회의 하나에 남기는 floor 사건 수 상한 (따로 센다)
  groundMax: 20_000, // 회의 하나에 남기는 ground 사건 수 상한 (따로 센다)
};

// 사건 꼴 (target.md 6절)
export type TrailScope = "team" | `private:${string}`;
export type TrailGrade = "settings" | "caller_now" | "meeting_talk" | "material" | "outside" | "self" | "worker" | "timer";
export interface TrailEvent {
  readonly seq: number;
  readonly at: number;
  readonly meetingId?: string;
  readonly surface: string;
  readonly scope: TrailScope;
  readonly grade: TrailGrade;
  readonly parent?: number;
  readonly kind: string;
  readonly body: Readonly<Record<string, unknown>>;
}

// ── 까닭 코드: 닫힌 목록 ─────────────────────────────────────────
// 3절 표의 코드가 먼저, 그 뒤에 지금 두뇌의 참는 자리를 적으려고 더한 코드.
export const ROLE_CODES = {
  conflict: ["self_repair", "change_declared", "topic_only", "hedged", "proposal_only", "dup", "phase_hold"],
  owner_gap: ["owner_named", "claimed", "not_action", "asked_once", "stale_turns", "deferred"],
  research: ["answered_by_human", "topic_only", "not_answerable", "no_source", "opinion_q", "rhetorical", "phase_hold", "dup"],
  feedback: ["objection_raised", "debated", "minor", "tentative", "no_source", "steer_guard", "dup", "heated"],
  structure: ["heated", "new_info", "converging", "single_side", "self_repair"],
  quiet_member: ["phase_hold", "unknown_speaker", "too_few", "once", "self_repair"],
  suggest: ["flowing", "deciding", "dup", "suppressed"],
} as const;
export const SHARED_CODES = ["speaking", "handed", "cooldown", "cap", "stale_think", "stale_agenda", "said_by_human", "replaced", "role_off", "muted", "check_fail", "post_answer", "judge_failed", "no_ticket"] as const;
// 더한 코드 (target.md 3절에 없던 것. 보고에 같이 적는다)
export const ADDED_CODES = [
  "no_trigger", // 계기가 안 섬 (말꼴·조건이 안 맞음, 판단이 볼 게 없다고 함)
  "echo_input", // 미티 자신의 말이 받아쓰기로 되돌아옴
  "addressed", // 미티를 부른 말 (부름 길이 맡는다)
  "paused", // 판단을 쉬는 중·꺼짐 (canThink 거짓)
  "budget", // 회의 비용 상한에 닿음
  "model_none", // 모델이 NONE·빈 답·두 칸을 못 채움
  "too_early", // 회의가 아직 짧음 (조용한 멤버 30마디 전)
  "ended", // 회의가 끝남 (판단 중이거나 내보내기 전)
  "busy", // 미티가 다른 말을 하거나 준비하는 중, 또는 방금 미티가 말해서 사람 말을 한 번 더 듣는 중
  "dismissed", // 사람이 화면에서 손든 것을 거절함
  "verify_pending", // 확인이 끝나야 말할 후보가 아직 확인 중이라 쥐고 있음 (turns.ts verifyWait)
] as const;
export const HOLD_CODES = [...new Set([...Object.values(ROLE_CODES).flat(), ...SHARED_CODES, ...ADDED_CODES])] as readonly string[];
export type HoldCode = (typeof ROLE_CODES)[keyof typeof ROLE_CODES][number] | (typeof SHARED_CODES)[number] | (typeof ADDED_CODES)[number];

export const TRAIL_ROLES = ["conflict", "owner_gap", "research", "feedback", "structure", "quiet_member", "suggest", "shared"] as const;
export type TrailRole = RoleKind | "shared";
// 판정을 세는 역할 일곱 (shared는 역할이 아니다)
// 얼려 둔다. 사건 몸통에 그대로 넘겨도 append가 베껴 얼리니 기록과 이 목록이 서로 묶이지 않는다
export const SEVEN_ROLES: readonly RoleKind[] = Object.freeze(TRAIL_ROLES.filter((r): r is RoleKind => r !== "shared"));
export type FireForm = "voice" | "hand" | "card" | "private";
export const FIRE_FORMS: readonly FireForm[] = ["voice", "hand", "card", "private"];
// 판정이 아닌 단계 사건: 닫힌 목록
// - search_start: 리서치가 웹이나 노션 찾기를 시작함 (body.via에 어디서)
// - barge_in: 소리로 나간 역할 말이 사람 말에 끊김 (turns.ts onBarge). 그 후보의 끝 상태는 이미 적은 소리 나섬 하나다
// - wait: 후보가 아직 끝나지 않고 기다림 (body.code에 까닭 코드: verify_pending, speaking, muted). 끝 판정은 나중에 따로 남는다
// - after: 끝 판정을 이미 적은 후보에 또 온 판정 (body.then에 fire 또는 hold, 그리고 form 또는 code). parent는 그 후보의 끝 판정
export const STEP_KINDS = ["search_start", "barge_in", "wait", "after"] as const;
export type StepKind = (typeof STEP_KINDS)[number];

// ── 회의마다의 기록 ────────────────────────────────────────────
// 회의 객체를 열쇠로 쓴다 (WeakMap). Meeting에 칸을 더하지 않으니 되살리기(durableState)·snapshot·저장에 섞이지 않는다
// holdChanged가 사건으로 안 적고 건너뛴 참음 (앞 사건과 같은 역할·같은 코드). 판정은 내렸지만 기록을 줄인 것이라 완결성을 셀 때 판정으로 친다
export interface TrailRepeat {
  readonly role: TrailRole;
  readonly code: string;
  readonly uttId: number;
  readonly roles?: readonly string[];
}
export interface Trail {
  readonly events: readonly TrailEvent[];
  readonly repeats: readonly TrailRepeat[];
  readonly overflow: number; // 상한을 넘어 버린 사건 수 (건너뛴 참음과 floor·ground 사건이 넘친 것도 같이 센다)
  readonly floorOverflow: number; // 그 가운데 floor 몫이 넘쳐 버린 수
  readonly groundOverflow: number; // 그 가운데 ground 몫이 넘쳐 버린 수
  readonly errors: number; // 기록하다 난 오류 수 (두뇌로는 안 던진다)
}
interface TrailState {
  events: TrailEvent[];
  repeats: TrailRepeat[];
  overflow: number;
  floorOverflow: number;
  groundOverflow: number;
  floors: number; // events 가운데 floor 사건 수
  grounds: number; // events 가운데 ground 사건 수
  errors: number;
  seq: number;
  lastHold: Map<string, string>; // 역할마다(후보의 참음이면 역할과 후보마다) 마지막 참음 코드 (holdChanged가 같은 코드를 발화마다 되풀이해 적지 않게)
  finals: Map<string, number>; // 끝 판정을 적은 후보(actionId)와 그 판정의 seq (넘쳐서 못 적었으면 0)
  waits: Map<string, string>; // 후보마다 마지막으로 적은 기다림 코드 (판정이 오면 지운다)
}
const trails = new WeakMap<object, TrailState>();
const EMPTY: Trail = Object.freeze({ events: Object.freeze([]) as readonly TrailEvent[], repeats: Object.freeze([]) as readonly TrailRepeat[], overflow: 0, floorOverflow: 0, groundOverflow: 0, errors: 0 });
const FLOOR_KIND = "floor";
const GROUND_KIND = "ground";
// floor·ground 말고 상한 하나를 같이 쓰는 것의 수: 사건과 repeats
const shared = (s: TrailState) => s.events.length - s.floors - s.grounds + s.repeats.length;

function stateOf(owner: object): TrailState {
  let s = trails.get(owner);
  if (!s) {
    s = { events: [], repeats: [], overflow: 0, floorOverflow: 0, groundOverflow: 0, floors: 0, grounds: 0, errors: 0, seq: 0, lastHold: new Map(), finals: new Map(), waits: new Map() };
    trails.set(owner, s);
  }
  return s;
}

// 읽기 (시험과 나중의 재생·채점이 쓴다). 기록한 적이 없으면 빈 기록
export function trailOf(owner: object): Trail {
  return trails.get(owner) ?? EMPTY;
}

// ── 저장 (sink) ────────────────────────────────────────────────
export type TrailSink = (batch: readonly TrailEvent[]) => unknown;
let sink: TrailSink | undefined;
let pending: TrailEvent[] = [];
let pendingFloor = 0; // pending 가운데 floor 사건 수 (floor 몫을 따로 센다)
let pendingGround = 0; // pending 가운데 ground 사건 수 (ground 몫을 따로 센다)
let flushTimer: ReturnType<typeof setTimeout> | undefined;
let sinkDropped = 0;
let sinkErrors = 0;
export function setTrailSink(fn: TrailSink | undefined) {
  sink = fn;
  if (!fn) {
    pending = [];
    pendingFloor = 0;
    pendingGround = 0;
    if (flushTimer) clearTimeout(flushTimer);
    flushTimer = undefined;
  }
}
// 지금 달린 sink가 fn일 때만 뗀다. 뗐으면 true. 저장 손잡이 하나를 닫아도 다른 손잡이가 단 sink는 그대로 둔다 (trail-store.ts startTrailStore)
export function unsetTrailSink(fn: TrailSink): boolean {
  if (sink !== fn) return false;
  setTrailSink(undefined);
  return true;
}
export function sinkStats() {
  return { pending: pending.length, dropped: sinkDropped, errors: sinkErrors };
}
function flush() {
  flushTimer = undefined;
  const batch = pending;
  pending = [];
  pendingFloor = 0;
  pendingGround = 0;
  const fn = sink;
  if (!fn || !batch.length) return;
  try {
    const r = fn(batch);
    if (r && typeof (r as Promise<unknown>).then === "function") (r as Promise<unknown>).then(undefined, () => void sinkErrors++);
  } catch {
    sinkErrors++;
  }
}
function toSink(ev: TrailEvent) {
  const floor = ev.kind === FLOOR_KIND;
  const grnd = ev.kind === GROUND_KIND;
  if (floor ? pendingFloor >= TRAIL.floorMax : grnd ? pendingGround >= TRAIL.groundMax : pending.length - pendingFloor - pendingGround >= TRAIL.max) {
    sinkDropped++;
    return;
  }
  pending.push(ev);
  if (floor) pendingFloor++;
  if (grnd) pendingGround++;
  if (!flushTimer) {
    flushTimer = setTimeout(flush, 0);
    (flushTimer as { unref?: () => void }).unref?.();
  }
}

// ── 적기 ───────────────────────────────────────────────────────
export interface TrailInput {
  meetingId?: string;
  surface?: string;
  scope?: TrailScope;
  grade?: TrailGrade;
  parent?: number;
  kind: string;
  body: Record<string, unknown>;
}
// 사건 하나를 덧붙이고 seq를 돌려준다. 넘쳤거나 오류면 undefined. 절대 던지지 않는다
export function append(owner: object, at: number, input: TrailInput): number | undefined {
  let s: TrailState | undefined;
  try {
    s = stateOf(owner);
    const floor = input.kind === FLOOR_KIND;
    const grnd = input.kind === GROUND_KIND;
    if (floor ? s.floors >= TRAIL.floorMax : grnd ? s.grounds >= TRAIL.groundMax : shared(s) >= TRAIL.max) {
      s.overflow++;
      if (floor) s.floorOverflow++;
      if (grnd) s.groundOverflow++;
      return undefined;
    }
    const ev: TrailEvent = Object.freeze({
      seq: ++s.seq,
      at,
      ...(input.meetingId !== undefined ? { meetingId: input.meetingId } : {}),
      surface: input.surface ?? "meeting",
      scope: input.scope ?? "team",
      grade: input.grade ?? "self",
      ...(input.parent !== undefined ? { parent: input.parent } : {}),
      kind: input.kind,
      body: frozenBody(input.body),
    });
    s.events.push(ev);
    if (floor) s.floors++;
    if (grnd) s.grounds++;
    if (sink) toSink(ev);
    return ev.seq;
  } catch {
    if (s) s.errors++;
    return undefined;
  }
}

// 몸통을 베껴 얼린다. 맨 위 칸의 배열은 베낀 뒤 얼린다 (넘긴 쪽이 나중에 배열을 바꿔도 기록이 같이 바뀌지 않게, 그리고 기록에서 꺼낸 배열로 넘긴 쪽을 못 바꾸게)
function frozenBody(body: Record<string, unknown>): Readonly<Record<string, unknown>> {
  const out: Record<string, unknown> = { ...body };
  for (const k of Object.keys(out)) {
    const v = out[k];
    if (Array.isArray(v)) out[k] = Object.freeze([...v]);
  }
  return Object.freeze(out);
}

type Owner = { id?: string };
const idOf = (m: Owner): string | undefined => {
  try {
    return typeof m.id === "string" ? m.id : undefined;
  } catch {
    return undefined;
  }
};

// 후보 id: 덧붙일 것의 actionId (글이 아니면 후보의 판정으로 안 본다)
const actionOf = (extra?: Record<string, unknown>): string | undefined => {
  try {
    const id = extra?.actionId;
    return typeof id === "string" ? id : undefined;
  } catch {
    return undefined;
  }
};
// holdChanged가 "같은 참음"을 보는 열쇠: 후보의 참음이면 역할과 후보마다, 아니면 역할마다
const holdKey = (role: TrailRole, actionId: string | undefined) => (actionId === undefined ? role : `${role}\u0000${actionId}`);

// 판정 하나를 적는다. 후보의 판정이면 끝 판정은 하나뿐이다:
// 그 후보에 끝 판정이 이미 있으면 판정 대신 단계 after(then에 원래 판정)로 적고 parent에 끝 판정의 seq를 단다
function verdict(m: Owner, at: number, role: TrailRole, then: "hold" | "fire", what: { code: HoldCode } | { form: FireForm }, extra?: Record<string, unknown>, scope?: TrailScope): number | undefined {
  const actionId = actionOf(extra);
  let s: TrailState | undefined;
  let final: number | undefined;
  try {
    s = stateOf(m);
    if (actionId !== undefined) {
      final = s.finals.get(actionId);
      s.waits.delete(actionId);
    }
  } catch {
    if (s) s.errors++;
    return undefined;
  }
  if (final !== undefined) return append(m, at, { meetingId: idOf(m), kind: "step", ...(scope ? { scope } : {}), ...(final > 0 ? { parent: final } : {}), body: { ...extra, role, step: "after", then, ...what } });
  const seq = append(m, at, { meetingId: idOf(m), kind: "verdict", ...(scope ? { scope } : {}), body: { ...extra, role, verdict: then, ...what } });
  if (actionId !== undefined) {
    try {
      s.finals.set(actionId, seq ?? 0);
    } catch {
      s.errors++;
    }
  }
  return seq;
}

// 참음: 역할, 까닭 코드, 덧붙일 것(발화 번호, actionId 등. 사람 말 원문은 넣지 않는다)
export function hold(m: Owner, at: number, role: TrailRole, code: HoldCode, extra?: Record<string, unknown>): number | undefined {
  try {
    const s = stateOf(m);
    s.lastHold.set(role, code);
    const actionId = actionOf(extra);
    if (actionId !== undefined) s.lastHold.set(holdKey(role, actionId), code);
  } catch {
    /* 기록은 두뇌로 안 던진다 */
  }
  return verdict(m, at, role, "hold", { code }, extra);
}
// 발화마다 도는 규칙 검사의 참음: 그 역할의 마지막 참음 코드와 다를 때만 적는다 (회의 내내 같은 "꺼짐"·"아직 이름"을 마디마다 쌓지 않게).
// 그 역할이 한 번 나서면 다시 적는다. 후보의 참음(extra.actionId)이면 역할이 아니라 후보마다 따로 본다 (같은 역할의 다른 후보가 기록을 잃지 않게)
// 건너뛴 참음은 사건 대신 repeats에 (역할, 코드, 발화 번호)만 남긴다. 완결성(completeness)이 이것도 판정으로 센다.
// repeats는 floor·ground 아닌 사건과 상한 하나(TRAIL.max)를 같이 쓴다. append도 repeats를 같이 세니 둘을 합쳐 TRAIL.max를 넘지 않는다
export function holdChanged(m: Owner, at: number, role: TrailRole, code: HoldCode, extra?: Record<string, unknown>): number | undefined {
  let s: TrailState | undefined;
  try {
    s = stateOf(m);
    if (s.lastHold.get(holdKey(role, actionOf(extra))) === code) {
      const uttId = extra?.uttId;
      if (typeof uttId === "number") {
        if (shared(s) >= TRAIL.max) s.overflow++;
        else s.repeats.push(Object.freeze({ role, code, uttId, ...(Array.isArray(extra?.roles) ? { roles: Object.freeze([...(extra.roles as string[])]) } : {}) }));
      }
      return undefined;
    }
  } catch {
    if (s) s.errors++;
    return undefined;
  }
  return hold(m, at, role, code, extra);
}
// 나섬: 역할과 꼴. 소리 대신 손으로 내렸으면 extra.code에 까닭(cooldown 등). 사설은 scope를 받는 사람으로 좁힌다
export function fire(m: Owner, at: number, role: TrailRole, form: FireForm, extra?: Record<string, unknown>, scope?: TrailScope): number | undefined {
  try {
    const s = stateOf(m);
    s.lastHold.delete(role);
    const actionId = actionOf(extra);
    if (actionId !== undefined) s.lastHold.delete(holdKey(role, actionId));
  } catch {
    /* 기록은 두뇌로 안 던진다 */
  }
  return verdict(m, at, role, "fire", { form }, extra, scope);
}

// 기다림: 후보가 아직 끝나지 않고 쥐고 있음 (확인 전, 틈이 안 옴, 강도 하). 판정이 아니라 단계 wait로 적고 body.code에 까닭 코드를 단다.
// 같은 후보의 같은 기다림은 틱이나 쉼마다 되풀이해 적지 않는다 (후보마다 본다). 끝 판정이 나면 그 후보의 기다림 기억은 지운다
export function wait(m: Owner, at: number, role: TrailRole, code: HoldCode, extra?: Record<string, unknown>): number | undefined {
  let s: TrailState | undefined;
  try {
    s = stateOf(m);
    const actionId = actionOf(extra);
    if (actionId !== undefined) {
      if (s.waits.get(actionId) === code) return undefined;
      s.waits.set(actionId, code);
    }
  } catch {
    if (s) s.errors++;
    return undefined;
  }
  return append(m, at, { meetingId: idOf(m), kind: "step", body: { ...extra, role, step: "wait", code } });
}

// 판정이 아닌 단계 (리서치가 웹·노션 찾기를 시작함, 소리로 나간 말이 끊김). 완결성에는 안 센다
export function step(m: Owner, at: number, role: TrailRole, kind: StepKind, extra?: Record<string, unknown>): number | undefined {
  return append(m, at, { meetingId: idOf(m), kind: "step", body: { ...extra, role, step: kind } });
}

// 자기 역할 이름이면 그대로, 아니면 shared (answer·ack 같은 대답은 역할 판정이 아니다)
const ROLE_SET = new Set<string>(TRAIL_ROLES);
export function isTrailRole(kind: string): kind is TrailRole {
  return ROLE_SET.has(kind) && kind !== "shared";
}

// ── 완결성: 판단(발화 번호)마다 역할 일곱의 판정이 남았나 (target.md 2절 "판단이 한 번 돌 때마다 역할 일곱의 판정이 하나씩") ──
// 순수 함수. 기록을 읽기만 한다. 판정으로 치는 것
// - 그 역할 이름으로 남은 나섬, 또는 닫힌 목록 안의 까닭 코드가 붙은 참음 (body.uttId가 있는 것만)
// - shared 참음 가운데 body.roles에 그 역할이 든 것 (발화가 역할에 닿기 전에 막힌 자리. 예: 미티 말이 되돌아옴, watch를 건너뜀)
// - holdChanged가 사건 대신 repeats에 남긴 같은 코드의 참음
// 판단의 목록은 넘겨준 발화 번호와 기록에 나온 발화 번호를 합친 것이다. uttId 없는 판정(판단 호출 실패 등)은 unattributed로만 센다
// 판정으로 안 치는 것: 단계(step) 사건. 후보의 기다림(wait)과 끝 판정 뒤의 일(after)도 단계라 안 센다.
// candidates: 후보(actionId)별 끝 판정. final은 끝 판정이 있는 후보 수, twice는 같은 후보에 끝 판정이 또 남은 수 (늘 0이어야 한다)
export interface RoleCompleteness {
  judged: number; // 판정이 하나라도 있는 판단 수
  none: number; // 판정이 없는 판단 수
  fire: number; // 그 가운데 나섬이 있는 판단 수
  hold: number; // 참음만 있는 판단 수
}
export interface Completeness {
  judgements: number;
  roles: Record<RoleKind, RoleCompleteness>;
  unattributed: number;
  candidates: { final: number; twice: number };
}
const SEVEN_SET = new Set<string>(SEVEN_ROLES);
const HOLD_SET = new Set<string>(HOLD_CODES);
export function completeness(t: Trail, uttIds: Iterable<number> = []): Completeness {
  const judgements = new Set<number>(uttIds);
  const seen = new Map<RoleKind, Map<number, "fire" | "hold">>(SEVEN_ROLES.map((r) => [r, new Map()]));
  const mark = (role: unknown, roles: unknown, uttId: number, v: "fire" | "hold") => {
    const targets = role === "shared" ? (Array.isArray(roles) ? roles : []) : [role];
    for (const r of targets) {
      if (typeof r !== "string" || !SEVEN_SET.has(r)) continue;
      const one = seen.get(r as RoleKind)!;
      if (one.get(uttId) !== "fire") one.set(uttId, v);
    }
  };
  let unattributed = 0;
  const finals = new Set<string>();
  let twice = 0;
  for (const e of t.events) {
    if (e.kind !== "verdict") continue;
    const b = e.body as { role?: unknown; roles?: unknown; uttId?: unknown; verdict?: unknown; code?: unknown; actionId?: unknown };
    if (typeof b.actionId === "string" && (b.verdict === "fire" || b.verdict === "hold")) {
      if (finals.has(b.actionId)) twice++;
      else finals.add(b.actionId);
    }
    if (typeof b.uttId !== "number") {
      unattributed++;
      continue;
    }
    judgements.add(b.uttId);
    if (b.verdict === "fire") mark(b.role, b.roles, b.uttId, "fire");
    else if (b.verdict === "hold" && typeof b.code === "string" && HOLD_SET.has(b.code)) mark(b.role, b.roles, b.uttId, "hold");
  }
  for (const r of t.repeats) {
    judgements.add(r.uttId);
    if (HOLD_SET.has(r.code)) mark(r.role, r.roles, r.uttId, "hold");
  }
  const roles = {} as Record<RoleKind, RoleCompleteness>;
  for (const r of SEVEN_ROLES) {
    const one = seen.get(r)!;
    let judged = 0;
    let fire = 0;
    for (const id of judgements) {
      const v = one.get(id);
      if (!v) continue;
      judged++;
      if (v === "fire") fire++;
    }
    roles[r] = { judged, none: judgements.size - judged, fire, hold: judged - fire };
  }
  return { judgements: judgements.size, roles, unattributed, candidates: { final: finals.size, twice } };
}
