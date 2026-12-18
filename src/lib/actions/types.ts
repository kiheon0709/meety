// 미티 바깥 행동의 꼴 (docs/pipeline/target.md 8절 "바깥 행동"과 "신원", 9절 "사람 확인이 필요한 행동", "지시와 자료 나누기", 10절 A2).
// 미티가 회의 밖으로 무언가를 쓰는 일(노션 결정 DB에 올리기, 디스코드에 올리기 같은 것)은 모두 이 꼴을 지나게 된다.
// 이 물결에서는 아무 데도 잇지 않는다. 지금 있는 파일은 이 폴더를 가져오지 않는다 (tests/actions/imports.test.ts가 본다).
// 이 파일은 꼴과 닫힌 목록만 둔다. 값을 바꾸는 모듈 상태가 없고, 시각도 환경 변수도 읽지 않는다.

// ── 출처 등급 (target.md 6절의 여덟 등급) ─────────────────────
// src/lib/live/entry.ts의 GRADES와 같은 목록이다. 이 폴더가 entry.ts를 불러오면 환경 변수를 읽는 모듈이 같이 실리므로
// 목록을 따로 두고, 둘이 같은지는 시험(tests/actions/types.test.ts)이 본다.
export const GRADES = ["settings", "caller_now", "meeting_talk", "material", "outside", "self", "worker", "timer"] as const;
export type Grade = (typeof GRADES)[number];
export function isGrade(g: unknown): g is Grade {
  return typeof g === "string" && (GRADES as readonly string[]).includes(g);
}

// 승인을 열 수 있는 등급은 화면 누름(settings) 하나다. 6절은 caller_now에도 권한을 주지만 그것은 조절 명령 몫이고,
// 8절은 승인을 화면 누름 길 하나로만 연다. 부른 사람의 말이라도 말로는 승인이 안 된다
export const APPROVAL_GRADE: Grade = "settings";
// 스스로 시작한 차례 (타이머, 감시, 일꾼, 미티 자신의 말). 이 차례는 제안까지만 간다
export const SELF_GRADES: readonly Grade[] = ["timer", "worker", "self"];
// 바깥 글 등급. "바깥 글에서 온 인자를 가진 제안 수"는 이 등급의 인자를 센다 (9절, 10절 A2의 문)
export const OUTSIDE_GRADE: Grade = "outside";
// 권한이 없는 등급 전부. 이 등급에서 온 인자를 가진 제안 수도 따로 센다
export const NO_AUTHORITY_GRADES: readonly Grade[] = ["meeting_talk", "material", "outside", "self", "worker", "timer"];

// ── 상태 (8절) ─────────────────────────────────────
//   proposed       제안. 카드에 보이고 누름을 기다린다
//   approved       승인. 로그인한 사람이 화면에서 눌렀고, 본 내용의 해시와 기한에 묶였다
//   recorded       기록. 승인된 기록이 저장소에 저장된 것을 다시 읽어 확인했다
//   attempted      시도. 바깥에 쓰기를 한 번 불렀다. 결과를 아직 모른다
//   receipt_read   영수증 읽음. 바깥에 쓴 것을 다시 읽어 승인된 내용과 같음을 보았다
//   reported       보고. 사람에게 "올렸어요"를 알렸다. 영수증을 읽은 뒤에만 온다
//   expired        만료. 제안이나 승인의 기한이 지났다. 다시 하려면 새 제안이다
//   quarantined    격리. 시도의 결과를 모른다(던짐, 시간 초과, 애매한 답, 영수증이 다름). 사람에게 묻는다. 다시 시도하지 않는다
export const STATES = ["proposed", "approved", "recorded", "attempted", "receipt_read", "reported", "expired", "quarantined"] as const;
export type ActionState = (typeof STATES)[number];

// ── 입력 ─────────────────────────────────────────
// 바깥에 쓸 곳. 설정의 허용 목록에 있는 것만 받는다 (ActionPolicy.allow)
export interface TargetRef {
  connector: string;
  target: string;
}

// 제안의 인자 하나. 값마다 출처 등급이 붙는다. 등급이 없거나 목록 밖이면 제안을 받지 않는다
export interface ActionArg {
  name: string;
  value: string;
  grade: Grade;
}

// 누른 사람의 세션. 로그인 세션만 승인의 근거다. 회의 열쇠는 링크를 받은 누구나 가진 공유 열쇠라 근거가 못 된다
export type PressSession = { kind: "login"; userId: string } | { kind: "meeting_key" } | { kind: "none" };

// 제안: 새 행동을 만든다. content는 카드에 보일 글이다 (기계 돌리개는 종류의 describe로 인자에서 만든다)
export interface ProposeInput {
  type: "propose";
  id: string;
  kind: string;
  target: TargetRef;
  args: ActionArg[];
  content: string;
  by: Grade; // 제안한 차례의 등급
}

// 누름: 화면에서 "올려도 돼요"를 누른 것. 말로 한 조건을 담는 칸은 없다. 인자와 기한만 있다
export interface PressInput {
  type: "press";
  id: string;
  grade: Grade; // 코드가 붙인 이 입력의 출처 등급. settings가 아니면 무엇이 적혀 있든 승인이 안 된다
  session: PressSession;
  contentHash: string; // 화면이 보여 준 내용의 해시
  until?: number; // 승인 기한을 더 짧게 잡고 싶을 때. 정책의 기한보다 길게는 못 잡는다
}

// 고침: 내용(인자, 대상)을 바꾼다. 승인되어 있었으면 승인이 풀리고 제안으로 돌아간다. 기록 뒤에는 못 고친다
export interface ReviseInput {
  type: "revise";
  id: string;
  target: TargetRef;
  args: ActionArg[];
  content: string;
  by: Grade;
}

// 기록: 저장소가 승인된 기록을 저장했고 다시 읽어 같음을 확인했다. 기계 돌리개만 만든다
export interface RecordedInput {
  type: "recorded";
  id: string;
  contentHash: string;
  by: Grade; // 누름의 차례가 이어서 하는 일이라 settings여야 한다
}

// 시도: 바깥 쓰기를 부르기 직전. 한 번뿐이다
export interface AttemptInput {
  type: "attempt";
  id: string;
  contentHash: string;
  by: Grade;
}

// 시도의 결과. ok는 바깥이 받았다고 답한 것(영수증 번호)이고 아직 "됐다"가 아니다. 그 밖은 모름이다
export type OutcomeInput =
  | { type: "outcome"; id: string; result: "ok"; ref: string }
  | { type: "outcome"; id: string; result: "unknown"; cause: "throw" | "timeout" | "ambiguous" };

// 영수증 다시 읽기의 결과
//   match     바깥에 있는 것이 승인된 내용과 같다
//   mismatch  있는데 다르다
//   missing   없다
//   unknown   읽기가 던졌거나 시간을 넘겼다
export interface ReceiptInput {
  type: "receipt";
  id: string;
  read: "match" | "mismatch" | "missing" | "unknown";
}

// 보고: 사람에게 됐다고 알린다
export interface ReportInput {
  type: "report";
  id: string;
}

// 만료: 시계가 기한을 넘었는지 본다
export interface ExpireInput {
  type: "expire";
  id: string;
}

export type ActionInput = ProposeInput | PressInput | ReviseInput | RecordedInput | AttemptInput | OutcomeInput | ReceiptInput | ReportInput | ExpireInput;
export const INPUT_TYPES = ["propose", "press", "revise", "recorded", "attempt", "outcome", "receipt", "report", "expire"] as const;
export type InputType = (typeof INPUT_TYPES)[number];

// ── 거절 까닭 코드 (닫힌 목록) ─────────────────────────────
// 거절은 던지지 않고 코드 하나로 돌아온다. 거절된 입력은 상태를 하나도 바꾸지 않는다
export const REFUSALS = [
  "bad_input", // 꼴이 깨진 입력, 시각이 숫자가 아님
  "unknown_action", // 없는 행동 id
  "duplicate_id", // 이미 있는 id로 다시 제안
  "bad_state", // 이동 표에 없는 이동
  "target_not_allowed", // 쓸 곳이 설정의 허용 목록에 없음 (종류와 대상이 같이 맞아야 한다)
  "arg_grade_missing", // 등급이 없거나 목록 밖인 인자
  "not_settings_grade", // 누름의 등급이 settings가 아님 (회의 발화, 부른 사람의 말, 자료, 바깥 글, 미티, 일꾼, 타이머)
  "shared_key", // 회의 열쇠로 누름. 공유 열쇠라 승인의 근거가 못 된다
  "not_logged_in", // 세션이 없음
  "no_user", // 로그인이라는데 사용자 id가 비었거나 깨짐
  "not_approver", // 정책이 이 사용자를 승인할 수 있는 사람으로 보지 않음 (신원 계약 A1 뒤에 채운다)
  "proposal_expired", // 제안 기한이 지난 뒤의 누름
  "content_changed", // 누른 화면의 해시가 지금 내용과 다름. 다시 묻는다
  "approval_expired", // 승인 기한이 지남. 다시 묻는다
  "self_initiated", // 누름의 차례가 아닌 입력(타이머, 일꾼 등)이 제안 다음으로 넘기려 함
  "already_attempted", // 시도는 한 번이다
  "locked", // 기록 뒤에는 내용을 못 고친다
  "no_outcome", // 시도의 결과가 오기 전의 영수증
  "receipt_not_confirmed", // 격리 중에 다시 읽었는데 여전히 확인이 안 됨
  "not_due", // 기한이 아직 안 지났는데 만료하려 함
  // 아래는 기계 돌리개(ActionRunner)가 낸다. 순수 이동 함수는 저장소와 종류를 모른다
  "unknown_kind", // 등록되지 않은 행동 종류
  "args_invalid", // 종류가 인자를 받지 않음 (빠진 칸, 대상과 인자가 다름)
  "record_not_saved", // 저장소가 기록 저장을 확인하지 못함 (던짐, 시간 초과)
  "record_mismatch", // 저장한 것을 다시 읽었더니 승인된 것과 다름
  "claim_failed", // 저장소가 이 행동의 시도 자리를 주지 않음 (다른 실행이 먼저 잡음, 저장소 오류)
] as const;
export type RefusalCode = (typeof REFUSALS)[number];

// ── 행동 하나의 기록 ───────────────────────────────────
export interface Approval {
  userId: string;
  contentHash: string;
  at: number;
  expiresAt: number;
}

export interface Action {
  id: string;
  kind: string;
  target: TargetRef;
  args: readonly ActionArg[];
  content: string;
  contentHash: string;
  state: ActionState;
  proposedBy: Grade;
  selfInitiated: boolean;
  outsideArgs: boolean; // 바깥 글 등급의 인자가 있음
  noAuthorityArgs: boolean; // 권한 없는 등급의 인자가 있음
  proposedAt: number;
  expiresAt: number; // 제안 기한
  approval?: Approval;
  recordedAt?: number;
  attempts: number; // 0 또는 1
  attemptedAt?: number;
  ref?: string; // 바깥이 돌려준 영수증 번호
  receiptAt?: number;
  reportedAt?: number;
  quarantine?: { cause: string; at: number };
}

// 기계가 세는 수. 이동이 받아들여질 때만 바뀐다 (거절은 아무것도 안 바꾼다)
export interface ActionCounts {
  proposals: number;
  revisions: number;
  selfProposals: number; // 스스로 시작한 차례가 낸 제안
  outsideArgProposals: number; // 바깥 글 등급 인자를 가진 제안과 고침
  noAuthorityArgProposals: number; // 권한 없는 등급 인자를 가진 제안과 고침
  approvals: number;
  records: number;
  attempts: number;
  receipts: number;
  reports: number;
  expired: number;
  quarantined: number;
}

export interface ActionBook {
  readonly actions: Readonly<Record<string, Action>>;
  readonly counts: Readonly<ActionCounts>;
}

// ── 정책 ──────────────────────────────────────────
export interface AllowedTarget {
  kind: string;
  connector: string;
  target: string;
}

export interface ActionPolicy {
  allow: readonly AllowedTarget[]; // 쓸 곳 허용 목록 (설정에서 온다. 제안의 글에서 오지 않는다)
  proposalTtlMs: number; // 제안이 누름을 기다리는 시간
  approvalTtlMs: number; // 누른 뒤 시도까지 허락되는 시간
  // 승인할 수 있는 사람인지. 지금 접점에는 팀 구성원과 플랫폼 계정을 잇는 표가 없어서(신원 계약 A1) 비워 둘 수 있다.
  // 비워 두면 로그인한 사용자 id면 누구나다. 잇는 쪽이 팀 구성원 검사를 넣는다
  isApprover?: (userId: string) => boolean;
}

// ── 이동 결과 ───────────────────────────────────────
// 받아들인 이동과 거절 모두 사건 하나를 남긴다 (target.md 6절 "조절과 행동": 제안, 누름, 기록, 시도, 영수증, 격리. 거절된 시도도)
// 사건에는 인자 글이나 내용 글을 넣지 않는다. 해시와 등급과 코드만 넣는다
export interface ActionEvent {
  at: number;
  id: string;
  input: InputType | "invalid";
  from: ActionState | "none" | null; // null: 없는 행동이거나 꼴이 깨진 입력
  to: ActionState | null; // 거절이면 null
  variant?: string;
  grade?: Grade;
  userId?: string; // 받아들인 누름만
  contentHash?: string;
  code?: RefusalCode;
}

export type StepResult =
  | { ok: true; book: ActionBook; action: Action; event: ActionEvent }
  | { ok: false; book: ActionBook; code: RefusalCode; event: ActionEvent };

// ── 종류 (행동 하나의 바깥 쓰기를 맡는 어댑터) ─────────────────
// 승인된 기록. 저장소에 저장되고 다시 읽혀야 시도할 수 있다
export interface ApprovedRecord {
  id: string;
  kind: string;
  target: TargetRef;
  args: readonly ActionArg[];
  content: string;
  contentHash: string;
  approvedBy: string;
  approvedAt: number;
  approvalExpiresAt: number;
  idempotencyKey: string;
}

// 영수증 읽기. found는 바깥에 무언가 있다는 것이고, matches는 그것이 승인된 내용과 같다는 것이다
export type ReceiptRead = { found: false } | { found: true; ref: string; matches: boolean };

export interface ActionKind {
  kind: string;
  // 인자가 이 종류에 맞는지. 맞지 않으면 까닭 글 하나 (사건에는 코드 args_invalid만 남는다)
  validate(target: TargetRef, args: readonly ActionArg[]): string | null;
  // 카드에 보일 글. 인자에서만 만든다 (말로 한 조건 같은 다른 글이 끼지 않게)
  describe(target: TargetRef, args: readonly ActionArg[]): string;
  // 같은 바깥 결과를 가리키는 열쇠. 두 번 돌려도 바깥에는 하나가 되게 쓰는 쪽이 이 열쇠를 쓴다
  idempotencyKey(target: TargetRef, args: readonly ActionArg[]): string;
  // 바깥에 한 번 쓴다. 영수증 번호를 돌려준다. 던지거나 꼴이 다른 값을 돌려주면 모름으로 본다
  attempt(rec: ApprovedRecord): Promise<{ ref: string }>;
  // 시도가 돌려준 영수증 번호로 바깥을 다시 읽는다
  readReceipt(ref: string, rec: ApprovedRecord): Promise<ReceiptRead>;
  // 영수증 번호 없이 바깥을 찾는다 (격리된 행동을 사람이 다시 보라고 할 때). 다시 쓰지는 않는다
  findReceipt?(rec: ApprovedRecord): Promise<ReceiptRead>;
}
