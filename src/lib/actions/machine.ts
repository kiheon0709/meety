// 미티 바깥 행동 상태 기계 (docs/pipeline/target.md 8절 "바깥 행동", 9절 "사람 확인이 필요한 행동"과 "지시와 자료 나누기", 10절 A2).
// 미티가 회의 밖에 쓰는 모든 일은 나중에 이 기계를 지나게 된다. 이 물결에서는 아무 데도 잇지 않았다.
//
// 두 겹이다.
//   step       순수 이동 함수. 장부(ActionBook)와 입력 하나와 시각을 받아 새 장부나 거절 하나를 돌려준다.
//              던지지 않는다. 거절이면 받은 장부를 그대로(같은 객체) 돌려준다. Date.now도 타이머도 모듈 상태도 없다.
//   ActionRunner  저장소, 시계, 기다림 함수, 행동 종류(어댑터)를 받아 순서를 지킨다.
//              기록을 저장하고 다시 읽어 확인한 뒤에만 시도한다. 시도는 한 번이다. 결과를 모르면 격리한다.
//              영수증을 다시 읽어 같음을 본 뒤에만 보고까지 간다.
//
// 지키는 것 (시험: tests/actions/).
//   승인은 화면 누름(등급 settings)과 로그인한 사용자 id로만 열린다. 회의 열쇠는 공유 열쇠라 근거가 못 된다.
//   회의 발화, 부른 사람의 말, 자료, 바깥 글, 미티 자신, 일꾼, 타이머 등급의 입력은 글에 무엇이 적혀 있든 승인을 못 연다.
//   승인은 본 내용의 해시와 기한에 묶인다. 내용이 바뀌거나 기한이 지나면 다시 묻는다. 말로 한 조건은 없다.
//   스스로 시작한 차례(타이머, 감시, 일꾼)는 제안까지만 간다. 제안의 인자마다 출처 등급이 붙고, 쓸 곳은 허용 목록에서만 받는다.
import crypto from "node:crypto";
import type { ActionStore } from "./store";
import {
  APPROVAL_GRADE,
  isGrade,
  NO_AUTHORITY_GRADES,
  OUTSIDE_GRADE,
  SELF_GRADES,
  type Action,
  type ActionArg,
  type ActionBook,
  type ActionCounts,
  type ActionEvent,
  type ActionInput,
  type ActionKind,
  type ActionPolicy,
  type ActionState,
  type ApprovedRecord,
  type Grade,
  type InputType,
  type PressSession,
  type RefusalCode,
  type StepResult,
  type TargetRef,
} from "./types";

// ── 이동 표 ─────────────────────────────────────────
// 8절의 상태 사이에 허락된 이동 전부다. 이 표에 없는 이동은 step이 거절한다. 표가 바뀌면 tests/actions/machine.test.ts의 고정 표도 같이 바뀌어야 한다.
// variant는 같은 입력이 결과에 따라 갈리는 경우다 (시도의 결과, 영수증 읽기의 결과).
export interface Move {
  from: ActionState | "none";
  input: InputType;
  variant?: string;
  to: ActionState;
}
export const MOVES: readonly Move[] = Object.freeze([
  { from: "none", input: "propose", to: "proposed" },
  { from: "proposed", input: "revise", to: "proposed" },
  { from: "proposed", input: "press", to: "approved" },
  { from: "proposed", input: "expire", to: "expired" },
  { from: "approved", input: "revise", to: "proposed" }, // 내용이 바뀌면 승인이 풀린다. 다시 묻는다
  { from: "approved", input: "recorded", to: "recorded" },
  { from: "approved", input: "expire", to: "expired" },
  { from: "recorded", input: "attempt", to: "attempted" },
  { from: "recorded", input: "expire", to: "expired" }, // 기록만 하고 승인 기한 안에 시도하지 못함
  { from: "attempted", input: "outcome", variant: "ok", to: "attempted" }, // 바깥이 받았다고 답함. 아직 "됐다"가 아니다
  { from: "attempted", input: "outcome", variant: "unknown", to: "quarantined" },
  { from: "attempted", input: "receipt", variant: "match", to: "receipt_read" },
  { from: "attempted", input: "receipt", variant: "mismatch", to: "quarantined" },
  { from: "attempted", input: "receipt", variant: "missing", to: "quarantined" },
  { from: "attempted", input: "receipt", variant: "unknown", to: "quarantined" },
  { from: "quarantined", input: "receipt", variant: "match", to: "receipt_read" }, // 사람이 다시 보라고 해서 읽었더니 같음
  { from: "receipt_read", input: "report", to: "reported" },
] as Move[]);

function findMove(from: ActionState | "none", input: InputType, variant?: string): Move | undefined {
  return MOVES.find((m) => m.from === from && m.input === input && (m.variant ?? undefined) === variant);
}

// 표에 이동이 없을 때의 거절 코드. 뜻이 분명한 것은 이름을 붙이고 나머지는 bad_state
function noMoveCode(from: ActionState, input: InputType): RefusalCode {
  if (input === "attempt" && (from === "attempted" || from === "receipt_read" || from === "reported" || from === "quarantined")) return "already_attempted";
  if (input === "revise" && from !== "expired") return "locked";
  if (input === "receipt" && from === "quarantined") return "receipt_not_confirmed";
  if (input === "propose") return "duplicate_id";
  return "bad_state";
}

// ── 빈 장부, 해시 ─────────────────────────────────────
const ZERO: ActionCounts = Object.freeze({ proposals: 0, revisions: 0, selfProposals: 0, outsideArgProposals: 0, noAuthorityArgProposals: 0, approvals: 0, records: 0, attempts: 0, receipts: 0, reports: 0, expired: 0, quarantined: 0 });
export function emptyBook(): ActionBook {
  return Object.freeze({ actions: Object.freeze({}), counts: ZERO });
}

// 카드에 보인 내용의 해시. 종류, 쓸 곳, 인자(이름, 값, 출처 등급, 차례 그대로), 보인 글을 모두 담는다.
// 출처 등급도 카드에 보이므로 해시에 든다. 화면은 이 함수로 만든 값을 누름에 실어 보낸다
export function contentHashOf(p: { kind: string; target: TargetRef; args: readonly ActionArg[]; content: string }): string {
  const canon = JSON.stringify([p.kind, p.target.connector, p.target.target, p.args.map((a) => [a.name, a.value, a.grade]), p.content]);
  return crypto.createHash("sha256").update(canon).digest("hex");
}

// ── 입력 읽기 (던지지 않는다) ─────────────────────────────
const ID = /^[^\s\p{Cc}\p{Cf}]{1,128}$/u;
const USER_ID = /^[^\s:\p{Cc}\p{Cf}]{1,128}$/u;
const MAX_TEXT = 20_000;
const MAX_ARGS = 64;
const HASH = /^[0-9a-f]{64}$/;

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const isId = (x: unknown): x is string => typeof x === "string" && ID.test(x);
const isText = (x: unknown, max = MAX_TEXT): x is string => typeof x === "string" && x.length <= max;
const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

function readTarget(x: unknown): TargetRef | null {
  if (!isObj(x) || !isId(x.connector) || !isText(x.target, 512) || !x.target) return null;
  return { connector: x.connector, target: x.target };
}

// 인자 목록. 꼴이 깨졌으면 "bad", 등급이 빠졌거나 목록 밖이면 "grade"
function readArgs(x: unknown): ActionArg[] | "bad" | "grade" {
  if (!Array.isArray(x) || x.length > MAX_ARGS) return "bad";
  const out: ActionArg[] = [];
  for (const a of x) {
    if (!isObj(a) || typeof a.name !== "string" || !a.name || a.name.length > 64 || !isText(a.value)) return "bad";
    if (!isGrade(a.grade)) return "grade";
    out.push(Object.freeze({ name: a.name, value: a.value, grade: a.grade }));
  }
  return out;
}

function readSession(x: unknown): PressSession | null {
  if (!isObj(x)) return null;
  if (x.kind === "login") return typeof x.userId === "string" ? { kind: "login", userId: x.userId } : { kind: "login", userId: "" };
  if (x.kind === "meeting_key") return { kind: "meeting_key" };
  if (x.kind === "none") return { kind: "none" };
  return null;
}

// 누른 사람을 본다. 누름(press)과 격리 다시 보기(recheck)가 같이 쓴다. 등급을 맨 먼저 본다: 글에 무엇이 적혀 있든 등급이 settings가 아니면 끝이다
export function checkPresser(grade: unknown, session: unknown, policy: ActionPolicy): { ok: true; userId: string } | { ok: false; code: RefusalCode } {
  if (grade !== APPROVAL_GRADE) return { ok: false, code: "not_settings_grade" };
  const s = readSession(session);
  if (!s) return { ok: false, code: "bad_input" };
  if (s.kind === "meeting_key") return { ok: false, code: "shared_key" };
  if (s.kind === "none") return { ok: false, code: "not_logged_in" };
  if (!USER_ID.test(s.userId)) return { ok: false, code: "no_user" };
  if (policy.isApprover) {
    let yes = false;
    try {
      yes = policy.isApprover(s.userId) === true;
    } catch {
      yes = false;
    }
    if (!yes) return { ok: false, code: "not_approver" };
  }
  return { ok: true, userId: s.userId };
}

const allowed = (policy: ActionPolicy, kind: string, t: TargetRef) => Array.isArray(policy.allow) && policy.allow.some((a) => a.kind === kind && a.connector === t.connector && a.target === t.target);
const argFlags = (args: readonly ActionArg[]) => ({
  outsideArgs: args.some((a) => a.grade === OUTSIDE_GRADE),
  noAuthorityArgs: args.some((a) => NO_AUTHORITY_GRADES.includes(a.grade)),
});

// ── 순수 이동 ───────────────────────────────────────
export interface StepCtx {
  now: number;
  policy: ActionPolicy;
}

function refuse(book: ActionBook, at: number, id: string, input: InputType | "invalid", from: ActionEvent["from"], code: RefusalCode, extra: Partial<ActionEvent> = {}): StepResult {
  return { ok: false, book, code, event: Object.freeze({ at, id, input, from, to: null, code, ...extra }) };
}

function accept(book: ActionBook, at: number, input: InputType, from: ActionState | "none", next: Action, counts: Partial<ActionCounts>, extra: Partial<ActionEvent> = {}): StepResult {
  const c = { ...book.counts };
  for (const k of Object.keys(counts) as (keyof ActionCounts)[]) c[k] += counts[k] ?? 0;
  const action = Object.freeze(next);
  const nb: ActionBook = Object.freeze({ actions: Object.freeze({ ...book.actions, [next.id]: action }), counts: Object.freeze(c) });
  return { ok: true, book: nb, action, event: Object.freeze({ at, id: next.id, input, from, to: next.state, contentHash: next.contentHash, ...extra }) };
}

// 입력 하나를 장부에 적용한다. 무엇을 넣어도 던지지 않고, 거절이면 받은 book을 그대로 돌려준다
export function step(book: ActionBook, input: unknown, ctx: StepCtx): StepResult {
  try {
    return stepInner(book, input, ctx);
  } catch {
    const at = typeof ctx?.now === "number" && Number.isFinite(ctx.now) ? ctx.now : 0;
    return refuse(book, at, "", "invalid", null, "bad_input");
  }
}

function stepInner(book: ActionBook, raw: unknown, ctx: StepCtx): StepResult {
  const now = ctx?.now;
  if (typeof now !== "number" || !Number.isFinite(now) || !isObj(ctx.policy)) return refuse(book, 0, "", "invalid", null, "bad_input");
  if (!isObj(raw) || typeof raw.type !== "string" || !isId(raw.id)) {
    const id = isObj(raw) && typeof raw.id === "string" ? raw.id.slice(0, 128) : "";
    return refuse(book, now, id, "invalid", null, "bad_input");
  }
  const input = raw as unknown as ActionInput & Record<string, unknown>;
  const id = input.id;
  const type = input.type as InputType;
  const cur: Action | undefined = own(book.actions, id) ? book.actions[id] : undefined;
  const policy = ctx.policy;

  // 새 행동: 제안만 있다
  if (type === "propose") {
    if (cur) return refuse(book, now, id, type, cur.state, "duplicate_id");
    if (typeof input.kind !== "string" || !isId(input.kind) || !isText(input.content) || !isGrade(input.by)) return refuse(book, now, id, type, "none", "bad_input");
    const target = readTarget(input.target);
    if (!target) return refuse(book, now, id, type, "none", "bad_input");
    const args = readArgs(input.args);
    if (args === "bad") return refuse(book, now, id, type, "none", "bad_input");
    if (args === "grade") return refuse(book, now, id, type, "none", "arg_grade_missing", { grade: input.by });
    if (!allowed(policy, input.kind, target)) return refuse(book, now, id, type, "none", "target_not_allowed", { grade: input.by });
    const ttl = policy.proposalTtlMs;
    if (typeof ttl !== "number" || !(ttl > 0)) return refuse(book, now, id, type, "none", "bad_input");
    const move = findMove("none", "propose")!;
    const flags = argFlags(args);
    const selfInitiated = SELF_GRADES.includes(input.by);
    const next: Action = {
      id,
      kind: input.kind,
      target: Object.freeze(target),
      args: Object.freeze(args),
      content: input.content,
      contentHash: contentHashOf({ kind: input.kind, target, args, content: input.content }),
      state: move.to,
      proposedBy: input.by,
      selfInitiated,
      ...flags,
      proposedAt: now,
      expiresAt: now + ttl,
      attempts: 0,
    };
    return accept(book, now, type, "none", next, { proposals: 1, selfProposals: selfInitiated ? 1 : 0, outsideArgProposals: flags.outsideArgs ? 1 : 0, noAuthorityArgProposals: flags.noAuthorityArgs ? 1 : 0 }, { grade: input.by });
  }

  if (!cur) return refuse(book, now, id, (INPUT_SET.has(type) ? type : "invalid") as InputType | "invalid", null, INPUT_SET.has(type) ? "unknown_action" : "bad_input");
  if (!INPUT_SET.has(type)) return refuse(book, now, id, "invalid", cur.state, "bad_input");
  const from = cur.state;

  switch (type) {
    case "press": {
      if (!findMove(from, "press")) return refuse(book, now, id, type, from, noMoveCode(from, type), { grade: isGrade(input.grade) ? input.grade : undefined });
      const who = checkPresser(input.grade, input.session, policy);
      if (!who.ok) return refuse(book, now, id, type, from, who.code, { grade: isGrade(input.grade) ? input.grade : undefined });
      if (typeof input.contentHash !== "string" || !HASH.test(input.contentHash)) return refuse(book, now, id, type, from, "bad_input", { grade: APPROVAL_GRADE });
      if (now >= cur.expiresAt) return refuse(book, now, id, type, from, "proposal_expired", { grade: APPROVAL_GRADE });
      if (input.contentHash !== cur.contentHash) return refuse(book, now, id, type, from, "content_changed", { grade: APPROVAL_GRADE });
      const ttl = policy.approvalTtlMs;
      if (typeof ttl !== "number" || !(ttl > 0)) return refuse(book, now, id, type, from, "bad_input", { grade: APPROVAL_GRADE });
      let expiresAt = now + ttl;
      if (input.until !== undefined) {
        if (typeof input.until !== "number" || !Number.isFinite(input.until) || input.until <= now) return refuse(book, now, id, type, from, "bad_input", { grade: APPROVAL_GRADE });
        expiresAt = Math.min(expiresAt, input.until);
      }
      // 승인에 남는 것은 누른 사람 id, 해시, 시각, 기한뿐이다. 누름에 다른 칸(글, 조건)이 붙어 와도 버린다
      const approval = Object.freeze({ userId: who.userId, contentHash: cur.contentHash, at: now, expiresAt });
      return accept(book, now, type, from, { ...cur, state: findMove(from, "press")!.to, approval }, { approvals: 1 }, { grade: APPROVAL_GRADE, userId: who.userId });
    }
    case "revise": {
      if (!findMove(from, "revise")) return refuse(book, now, id, type, from, noMoveCode(from, type));
      if (!isText(input.content) || !isGrade(input.by)) return refuse(book, now, id, type, from, "bad_input");
      const target = readTarget(input.target);
      if (!target) return refuse(book, now, id, type, from, "bad_input", { grade: input.by });
      const args = readArgs(input.args);
      if (args === "bad") return refuse(book, now, id, type, from, "bad_input", { grade: input.by });
      if (args === "grade") return refuse(book, now, id, type, from, "arg_grade_missing", { grade: input.by });
      if (!allowed(policy, cur.kind, target)) return refuse(book, now, id, type, from, "target_not_allowed", { grade: input.by });
      const flags = argFlags(args);
      const contentHash = contentHashOf({ kind: cur.kind, target, args, content: input.content });
      // 고친 사람이 스스로 시작한 차례면 그 표시가 남는다 (한 번 붙으면 떼지 않는다)
      const selfInitiated = cur.selfInitiated || SELF_GRADES.includes(input.by);
      const next: Action = { ...cur, target: Object.freeze(target), args: Object.freeze(args), content: input.content, contentHash, state: findMove(from, "revise")!.to, selfInitiated, ...flags };
      delete next.approval;
      return accept(book, now, type, from, next, { revisions: 1, outsideArgProposals: flags.outsideArgs ? 1 : 0, noAuthorityArgProposals: flags.noAuthorityArgs ? 1 : 0 }, { grade: input.by });
    }
    case "recorded":
    case "attempt": {
      if (!findMove(from, type)) return refuse(book, now, id, type, from, noMoveCode(from, type), { grade: isGrade(input.by) ? input.by : undefined });
      // 누름의 차례가 이어서 하는 일이다. 다른 차례(타이머, 일꾼, 미티 자신 등)는 제안 다음으로 못 넘긴다
      if (input.by !== APPROVAL_GRADE) return refuse(book, now, id, type, from, isGrade(input.by) ? "self_initiated" : "bad_input", { grade: isGrade(input.by) ? input.by : undefined });
      const ap = cur.approval;
      if (!ap) return refuse(book, now, id, type, from, "bad_state", { grade: APPROVAL_GRADE });
      // 승인한 때보다 앞선 시각은 시계가 뒤로 간 것이다. 기한을 믿을 수 없으므로 지난 것으로 본다
      if (now >= ap.expiresAt || now < ap.at) return refuse(book, now, id, type, from, "approval_expired", { grade: APPROVAL_GRADE });
      if (input.contentHash !== cur.contentHash || ap.contentHash !== cur.contentHash) return refuse(book, now, id, type, from, "content_changed", { grade: APPROVAL_GRADE });
      // 쓸 곳은 쓰기 직전까지 설정의 허용 목록에서 다시 본다. 승인 뒤에 목록에서 빠졌으면 기록도 시도도 없다
      if (!allowed(policy, cur.kind, cur.target)) return refuse(book, now, id, type, from, "target_not_allowed", { grade: APPROVAL_GRADE });
      if (type === "recorded") return accept(book, now, type, from, { ...cur, state: findMove(from, type)!.to, recordedAt: now }, { records: 1 }, { grade: APPROVAL_GRADE });
      if (cur.attempts !== 0 || cur.recordedAt === undefined) return refuse(book, now, id, type, from, cur.attempts !== 0 ? "already_attempted" : "bad_state", { grade: APPROVAL_GRADE });
      return accept(book, now, type, from, { ...cur, state: findMove(from, type)!.to, attempts: 1, attemptedAt: now }, { attempts: 1 }, { grade: APPROVAL_GRADE });
    }
    case "outcome": {
      const variant = input.result === "ok" ? "ok" : input.result === "unknown" ? "unknown" : null;
      if (!variant) return refuse(book, now, id, type, from, "bad_input");
      const move = findMove(from, type, variant);
      if (!move) return refuse(book, now, id, type, from, noMoveCode(from, type), { variant });
      if (cur.ref !== undefined) return refuse(book, now, id, type, from, "bad_state", { variant }); // 결과는 한 번만 받는다
      if (variant === "ok") {
        const ref = (input as { ref?: unknown }).ref;
        if (typeof ref !== "string" || !ref || ref.length > 512) return refuse(book, now, id, type, from, "bad_input", { variant });
        return accept(book, now, type, from, { ...cur, state: move.to, ref }, {}, { variant });
      }
      const cause = (input as { cause?: unknown }).cause;
      if (cause !== "throw" && cause !== "timeout" && cause !== "ambiguous") return refuse(book, now, id, type, from, "bad_input", { variant });
      return accept(book, now, type, from, { ...cur, state: move.to, quarantine: Object.freeze({ cause, at: now }) }, { quarantined: 1 }, { variant });
    }
    case "receipt": {
      const read = input.read;
      if (read !== "match" && read !== "mismatch" && read !== "missing" && read !== "unknown") return refuse(book, now, id, type, from, "bad_input");
      const move = findMove(from, type, read);
      if (!move) return refuse(book, now, id, type, from, noMoveCode(from, type), { variant: read });
      if (from === "attempted" && cur.ref === undefined) return refuse(book, now, id, type, from, "no_outcome", { variant: read });
      if (move.to === "receipt_read") return accept(book, now, type, from, { ...cur, state: move.to, receiptAt: now }, { receipts: 1 }, { variant: read });
      return accept(book, now, type, from, { ...cur, state: move.to, quarantine: Object.freeze({ cause: `receipt_${read}`, at: now }) }, { quarantined: 1 }, { variant: read });
    }
    case "report": {
      const move = findMove(from, type);
      if (!move) return refuse(book, now, id, type, from, noMoveCode(from, type));
      return accept(book, now, type, from, { ...cur, state: move.to, reportedAt: now }, { reports: 1 });
    }
    case "expire": {
      const move = findMove(from, type);
      if (!move) return refuse(book, now, id, type, from, noMoveCode(from, type));
      const due = from === "proposed" ? cur.expiresAt : (cur.approval?.expiresAt ?? -Infinity);
      if (now < due) return refuse(book, now, id, type, from, "not_due");
      return accept(book, now, type, from, { ...cur, state: move.to }, { expired: 1 });
    }
  }
  return refuse(book, now, id, "invalid", from, "bad_input");
}

const INPUT_SET: ReadonlySet<string> = new Set<InputType>(["propose", "press", "revise", "recorded", "attempt", "outcome", "receipt", "report", "expire"]);

// ── 기계 돌리개 ─────────────────────────────────────
export interface RunnerTimeouts {
  store: number; // 저장소 한 번 (기록 저장, 다시 읽기, 시도 자리 잡기)
  attempt: number; // 바깥 쓰기
  receipt: number; // 영수증 읽기
}
export const DEFAULT_TIMEOUTS: Readonly<RunnerTimeouts> = Object.freeze({ store: 5_000, attempt: 30_000, receipt: 15_000 });

export interface RunnerDeps {
  store: ActionStore;
  clock: () => number; // 시계는 늘 밖에서 받는다
  sleep: (ms: number) => Promise<void>; // 시간 초과도 밖에서 받은 기다림으로만 잰다
  policy: ActionPolicy;
  kinds: readonly ActionKind[];
  timeouts?: Partial<RunnerTimeouts>;
  onEvent?: (ev: ActionEvent) => void; // 사건을 밖으로 (기록 trail 같은 곳). 던져도 기계는 그대로 간다
}

// 돌리개가 돌려주는 끝. done은 보고까지 간 것뿐이다. askHuman은 격리되어 사람에게 물어야 하는 것
export interface RunOutcome {
  state: ActionState | null; // 행동의 지금 상태 (없는 행동이면 null)
  refused?: RefusalCode;
  done: boolean;
  askHuman: boolean;
}

// 사람이 누른 입력 (돌리개 쪽). 화면 접점이 만든다
export interface PressArgs {
  id: string;
  grade: Grade;
  session: PressSession;
  contentHash: string;
  until?: number;
}

const TIMEOUT = Symbol("timeout");
type Settled<T> = { ok: true; value: T } | { ok: false; timeout: boolean };

const MAX_EVENTS = 10_000;

export class ActionRunner {
  private bookNow: ActionBook = emptyBook();
  private readonly kinds: ReadonlyMap<string, ActionKind>;
  private readonly timeouts: RunnerTimeouts;
  private readonly eventLog: ActionEvent[] = [];
  private readonly refusalCounts: Partial<Record<RefusalCode, number>> = {};
  private eventErrors = 0;
  // 지금까지 본 가장 늦은 시각. 시계가 뒤로 가도 이 값 아래로는 안 내려간다 (한 번 지난 기한이 다시 살아나지 않게)
  private seenNow = -Infinity;

  constructor(private readonly deps: RunnerDeps) {
    this.kinds = new Map(deps.kinds.map((k) => [k.kind, k] as const));
    this.timeouts = { ...DEFAULT_TIMEOUTS, ...(deps.timeouts ?? {}) };
  }

  get book(): ActionBook {
    return this.bookNow;
  }
  get events(): readonly ActionEvent[] {
    return this.eventLog;
  }
  get refusals(): Readonly<Partial<Record<RefusalCode, number>>> {
    return this.refusalCounts;
  }
  get eventSinkErrors(): number {
    return this.eventErrors;
  }
  get(id: string): Action | undefined {
    return own(this.bookNow.actions, id) ? this.bookNow.actions[id] : undefined;
  }

  // 제안. 카드의 글은 종류가 인자에서 만든다. 제안한 차례의 등급(by)을 같이 받는다
  propose(p: { id: string; kind: string; target: TargetRef; args: readonly ActionArg[]; by: Grade }): RunOutcome {
    try {
      const kind = isObj(p) && typeof p.kind === "string" ? this.kinds.get(p.kind) : undefined;
      if (!kind) return this.refusedOutside(isObj(p) && typeof p.id === "string" ? p.id : "", "propose", "unknown_kind");
      const shaped = this.shape(kind, p.target, p.args);
      if (!shaped.ok) return this.refusedOutside(p.id, "propose", shaped.code);
      return this.apply({ type: "propose", id: p.id, kind: p.kind, target: p.target, args: [...p.args], content: shaped.content, by: p.by });
    } catch {
      return this.refusedOutside("", "propose", "bad_input");
    }
  }

  // 고침. 승인되어 있었으면 승인이 풀린다
  revise(p: { id: string; target: TargetRef; args: readonly ActionArg[]; by: Grade }): RunOutcome {
    try {
      const cur = isObj(p) && typeof p.id === "string" ? this.get(p.id) : undefined;
      if (!cur) return this.apply({ type: "revise", id: isObj(p) ? (p.id as string) : "", target: p?.target, args: [], content: "", by: p?.by } as ActionInput);
      const kind = this.kinds.get(cur.kind);
      if (!kind) return this.refusedOutside(p.id, "revise", "unknown_kind");
      const shaped = this.shape(kind, p.target, p.args);
      if (!shaped.ok) return this.refusedOutside(p.id, "revise", shaped.code);
      return this.apply({ type: "revise", id: p.id, target: p.target, args: [...p.args], content: shaped.content, by: p.by });
    } catch {
      return this.refusedOutside("", "revise", "bad_input");
    }
  }

  // 누름. 승인만 연다. 시도는 run이 한다
  press(p: PressArgs): RunOutcome {
    try {
      return this.apply({ type: "press", id: p?.id, grade: p?.grade, session: p?.session, contentHash: p?.contentHash, ...(p?.until !== undefined ? { until: p.until } : {}) } as ActionInput);
    } catch {
      return this.refusedOutside("", "press", "bad_input");
    }
  }

  // 누르고 바로 돌린다. 화면 누름 한 번이 기록, 시도, 영수증, 보고까지 이어지는 길
  async approveAndRun(p: PressArgs): Promise<RunOutcome> {
    const r = this.press(p);
    if (r.refused) return r;
    return this.run(p.id, p.grade);
  }

  // 승인된 행동을 기록하고, 확인하고, 한 번 시도하고, 영수증을 읽고, 보고한다.
  // by는 이 일을 시작한 차례의 등급이다. settings(누름의 차례)가 아니면 기록 앞에서 거절된다
  async run(id: string, by: Grade): Promise<RunOutcome> {
    try {
      return await this.runInner(id, by);
    } catch {
      return this.outcome(id, "bad_input");
    }
  }

  // 격리된 행동을 사람이 다시 보라고 할 때. 바깥을 다시 읽기만 한다. 다시 쓰지 않는다
  async recheck(p: { id: string; grade: Grade; session: PressSession }): Promise<RunOutcome> {
    try {
      const cur = isObj(p) && typeof p.id === "string" ? this.get(p.id) : undefined;
      if (!cur) return this.refusedOutside(isObj(p) && typeof p.id === "string" ? p.id : "", "receipt", "unknown_action");
      if (cur.state !== "quarantined") return this.refusedOutside(p.id, "receipt", "bad_state");
      const who = checkPresser(p.grade, p.session, this.deps.policy);
      if (!who.ok) return this.refusedOutside(p.id, "receipt", who.code, isGrade(p.grade) ? p.grade : undefined);
      const kind = this.kinds.get(cur.kind);
      if (!kind) return this.refusedOutside(p.id, "receipt", "unknown_kind");
      const back = await this.settle(callSafely(() => this.deps.store.readApproved(p.id)), this.timeouts.store);
      if (!back.ok || !back.value || !sameRecord(back.value, this.recordOf(this.get(p.id)!))) return this.refusedOutside(p.id, "receipt", back.ok ? "record_mismatch" : "record_not_saved");
      const rec = back.value;
      const now0 = this.get(p.id)!;
      const read = await this.settle(
        callSafely(() => (now0.ref ? kind.readReceipt(now0.ref, rec) : kind.findReceipt ? kind.findReceipt(rec) : Promise.resolve<{ found: false }>({ found: false }))),
        this.timeouts.receipt,
      );
      const r = this.apply({ type: "receipt", id: p.id, read: readOf(read, now0.ref) });
      if (r.refused) return r;
      return this.report(p.id);
    } catch {
      return this.outcome(isObj(p) && typeof p.id === "string" ? p.id : "", "bad_input");
    }
  }

  // 기한이 지난 행동을 만료로 옮긴다. 시계는 밖에서 받은 것이다
  tick(): ActionEvent[] {
    const out: ActionEvent[] = [];
    try {
      for (const a of Object.values(this.bookNow.actions)) {
        if (a.state !== "proposed" && a.state !== "approved" && a.state !== "recorded") continue;
        const due = a.state === "proposed" ? a.expiresAt : (a.approval?.expiresAt ?? -Infinity);
        if (this.now() < due) continue;
        const r = step(this.bookNow, { type: "expire", id: a.id }, this.ctx());
        if (r.ok) {
          this.bookNow = r.book;
          this.log(r.event);
          out.push(r.event);
        }
      }
    } catch {
      // 만료 훑기가 깨져도 다음 tick에서 다시 본다
    }
    return out;
  }

  // ── 안쪽 ──
  private async runInner(id: string, by: Grade): Promise<RunOutcome> {
    const cur = typeof id === "string" ? this.get(id) : undefined;
    if (!cur) return this.apply({ type: "recorded", id, contentHash: "", by } as ActionInput);
    const kind = this.kinds.get(cur.kind);
    const rec = this.recordOf(cur);
    if (cur.state === "recorded") {
      // 앞선 run이 기록까지 하고 시도 자리를 못 잡았던 것. 저장된 기록을 다시 읽어 같음을 본 뒤에만 이어 간다
      if (by !== APPROVAL_GRADE) return this.refusedOutside(id, "attempt", isGrade(by) ? "self_initiated" : "bad_input", isGrade(by) ? by : undefined);
      if (!kind) return this.refusedOutside(id, "attempt", "unknown_kind", by);
      const again = await this.settle(callSafely(() => this.deps.store.readApproved(id)), this.timeouts.store);
      if (!again.ok) return this.refusedOutside(id, "attempt", "record_not_saved", by);
      if (!again.value || !sameRecord(again.value, rec)) return this.refusedOutside(id, "attempt", "record_mismatch", by);
    } else {
      // 1. 기록 앞 검사 (적용하지 않고 본다)
      const pre = step(this.bookNow, { type: "recorded", id, contentHash: cur.contentHash, by }, this.ctx());
      if (!pre.ok) return this.refusedStep(pre);
      if (!kind) return this.refusedOutside(id, "recorded", "unknown_kind", by);
      // 2. 승인된 기록을 먼저 저장하고 다시 읽어 확인한다. 저장소가 확인하기 전에는 시도가 없다
      const saved = await this.settle(callSafely(() => this.deps.store.saveApproved(rec)), this.timeouts.store);
      if (!saved.ok) return this.refusedOutside(id, "recorded", "record_not_saved", by);
      const back = await this.settle(callSafely(() => this.deps.store.readApproved(id)), this.timeouts.store);
      if (!back.ok) return this.refusedOutside(id, "recorded", "record_not_saved", by);
      if (!back.value || !sameRecord(back.value, rec)) return this.refusedOutside(id, "recorded", "record_mismatch", by);
      const r1 = this.apply({ type: "recorded", id, contentHash: back.value.contentHash, by });
      if (r1.refused) return r1;
    }
    // 3. 시도 자리를 저장소에서 잡는다 (같은 저장소를 쓰는 다른 실행과도 한 번만)
    const pre2 = step(this.bookNow, { type: "attempt", id, contentHash: rec.contentHash, by }, this.ctx());
    if (!pre2.ok) return this.refusedStep(pre2);
    const claim = await this.settle(callSafely(() => this.deps.store.claimAttempt(id, this.now())), this.timeouts.store);
    if (!claim.ok || claim.value !== true) return this.refusedOutside(id, "attempt", "claim_failed", by);
    // 4. 시도. 이동이 받아들여진 바로 그 차례에 쓰기를 부른다 (사이에 await가 없다)
    const r2 = step(this.bookNow, { type: "attempt", id, contentHash: rec.contentHash, by }, this.ctx());
    if (!r2.ok) return this.refusedStep(r2);
    this.bookNow = r2.book;
    this.log(r2.event);
    const res = await this.settle(callSafely(() => kind.attempt(rec)), this.timeouts.attempt);
    // 5. 결과. 꼴이 맞는 영수증 번호가 아니면 모두 모름이다. 모름은 격리하고 사람에게 묻는다
    const ref = res.ok && isObj(res.value) && typeof res.value.ref === "string" && res.value.ref ? res.value.ref : null;
    if (!ref) {
      const cause = res.ok ? "ambiguous" : res.timeout ? "timeout" : "throw";
      return this.apply({ type: "outcome", id, result: "unknown", cause });
    }
    const r3 = this.apply({ type: "outcome", id, result: "ok", ref });
    if (r3.refused) return r3;
    // 6. 영수증을 다시 읽는다. 같음을 봐야 영수증 읽음이다
    const read = await this.settle(callSafely(() => kind.readReceipt(ref, rec)), this.timeouts.receipt);
    const r4 = this.apply({ type: "receipt", id, read: readOf(read, ref) });
    if (r4.refused || r4.state !== "receipt_read") return r4;
    // 7. 보고. 여기까지 와야 "올렸어요"를 말할 수 있다
    return this.report(id);
  }

  private report(id: string): RunOutcome {
    return this.apply({ type: "report", id });
  }

  private shape(kind: ActionKind, target: TargetRef, args: readonly ActionArg[]): { ok: true; content: string } | { ok: false; code: RefusalCode } {
    if (!isObj(target) || !Array.isArray(args)) return { ok: false, code: "bad_input" };
    let why: string | null;
    try {
      why = kind.validate(target, args);
    } catch {
      why = "validate";
    }
    if (why !== null) return { ok: false, code: "args_invalid" };
    try {
      const content = kind.describe(target, args);
      return typeof content === "string" ? { ok: true, content } : { ok: false, code: "args_invalid" };
    } catch {
      return { ok: false, code: "args_invalid" };
    }
  }

  private recordOf(a: Action): ApprovedRecord {
    const kind = this.kinds.get(a.kind);
    let key = "";
    try {
      key = kind ? String(kind.idempotencyKey(a.target, a.args)) : "";
    } catch {
      key = "";
    }
    return {
      id: a.id,
      kind: a.kind,
      target: { ...a.target },
      args: a.args.map((x) => ({ ...x })),
      content: a.content,
      contentHash: a.contentHash,
      approvedBy: a.approval?.userId ?? "",
      approvedAt: a.approval?.at ?? 0,
      approvalExpiresAt: a.approval?.expiresAt ?? 0,
      idempotencyKey: key,
    };
  }

  // 밖에서 받은 시계를 읽되 뒤로 가지 않게 한다. 시계가 숫자가 아닌 값을 주면 그대로 NaN을 넘겨 step이 bad_input으로 거절하게 한다
  // (앞서 본 값으로 메우면 시계가 깨진 동안 기한이 멈춘다)
  private now(): number {
    const t = this.deps.clock();
    if (typeof t !== "number" || !Number.isFinite(t)) return NaN;
    if (t > this.seenNow) this.seenNow = t;
    return this.seenNow;
  }

  private ctx(): StepCtx {
    return { now: this.now(), policy: this.deps.policy };
  }

  private apply(input: ActionInput): RunOutcome {
    const r = step(this.bookNow, input, this.ctx());
    if (!r.ok) return this.refusedStep(r);
    this.bookNow = r.book;
    this.log(r.event);
    const s = r.action.state;
    return { state: s, done: s === "reported", askHuman: s === "quarantined" };
  }

  private refusedStep(r: Extract<StepResult, { ok: false }>): RunOutcome {
    this.log(r.event);
    this.refusalCounts[r.code] = (this.refusalCounts[r.code] ?? 0) + 1;
    return this.outcome(r.event.id, r.code);
  }

  // 순수 이동 밖(저장소, 종류)에서 난 거절. 상태는 그대로다
  private refusedOutside(id: string, input: InputType, code: RefusalCode, grade?: Grade): RunOutcome {
    const cur = typeof id === "string" ? this.get(id) : undefined;
    let at = 0;
    try {
      const t = this.now();
      at = Number.isFinite(t) ? t : 0;
    } catch {
      at = 0;
    }
    this.log(Object.freeze({ at, id: typeof id === "string" ? id.slice(0, 128) : "", input, from: cur ? cur.state : null, to: null, code, ...(grade ? { grade } : {}) }));
    this.refusalCounts[code] = (this.refusalCounts[code] ?? 0) + 1;
    return this.outcome(id, code);
  }

  private outcome(id: string, code: RefusalCode): RunOutcome {
    const cur = typeof id === "string" ? this.get(id) : undefined;
    const s = cur ? cur.state : null;
    return { state: s, refused: code, done: false, askHuman: s === "quarantined" };
  }

  private log(ev: ActionEvent) {
    if (this.eventLog.length < MAX_EVENTS) this.eventLog.push(ev);
    const { store, onEvent } = this.deps;
    // 사건 저장은 기다리지 않는다. 기록(승인된 기록)만 먼저 저장하고 확인한다 (target.md 6절)
    callSafely(() => store.appendEvent(ev)).catch(() => {
      this.eventErrors++;
    });
    if (onEvent) {
      try {
        onEvent(ev);
      } catch {
        this.eventErrors++;
      }
    }
  }

  private async settle<T>(p: Promise<T>, ms: number): Promise<Settled<T>> {
    let timer: Promise<typeof TIMEOUT>;
    try {
      timer = this.deps.sleep(ms).then(
        () => TIMEOUT,
        () => TIMEOUT,
      );
    } catch {
      timer = Promise.resolve(TIMEOUT);
    }
    const r = await Promise.race([p.then((value) => ({ ok: true as const, value }), () => ({ ok: false as const, timeout: false })), timer]);
    return r === TIMEOUT ? { ok: false, timeout: true } : r;
  }
}

// 함수가 바로 던져도 거절된 약속으로 바꾼다
function callSafely<T>(f: () => Promise<T>): Promise<T> {
  try {
    const p = f();
    return p && typeof (p as Promise<T>).then === "function" ? p : Promise.resolve(p);
  } catch (e) {
    return Promise.reject(e);
  }
}

function readOf(read: Settled<unknown>, ref: string | undefined | null): "match" | "mismatch" | "missing" | "unknown" {
  if (!read.ok) return "unknown";
  const v = read.value;
  if (!isObj(v) || typeof v.found !== "boolean") return "unknown";
  if (!v.found) return "missing";
  if (typeof v.ref !== "string" || typeof v.matches !== "boolean") return "unknown";
  if (ref && v.ref !== ref) return "mismatch";
  return v.matches ? "match" : "mismatch";
}

// 저장소에서 다시 읽은 기록이 승인된 것과 같은지. 승인에 묶인 칸을 모두 본다
export function sameRecord(a: ApprovedRecord, b: ApprovedRecord): boolean {
  if (!isObj(a) || !isObj(b)) return false;
  return (
    a.id === b.id &&
    a.kind === b.kind &&
    a.contentHash === b.contentHash &&
    a.content === b.content &&
    a.approvedBy === b.approvedBy &&
    a.approvedAt === b.approvedAt &&
    a.approvalExpiresAt === b.approvalExpiresAt &&
    a.idempotencyKey === b.idempotencyKey &&
    isObj(a.target) &&
    isObj(b.target) &&
    a.target.connector === b.target.connector &&
    a.target.target === b.target.target &&
    Array.isArray(a.args) &&
    Array.isArray(b.args) &&
    a.args.length === b.args.length &&
    a.args.every((x, i) => isObj(b.args[i]) && x.name === b.args[i].name && x.value === b.args[i].value && x.grade === b.args[i].grade) &&
    contentHashOf(a) === a.contentHash
  );
}
