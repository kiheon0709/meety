// 행동 상태 기계의 이동 하나하나 (docs/pipeline/target.md 8절 "바깥 행동", 9절 "사람 확인이 필요한 행동", 10절 A2).
// 이동 표를 글자 그대로 고정하고, 이동마다 받아들이는 경우와 거절 코드를 본다. 돈 0, 바깥으로 아무것도 안 나간다.
import { describe, expect, it } from "vitest";
import { ActionRunner, contentHashOf, emptyBook, MOVES, step, type StepCtx } from "../../src/lib/actions/machine";
import { MemoryActionStore } from "../../src/lib/actions/store";
import { STATES, type ActionBook, type Grade, type StepResult } from "../../src/lib/actions/types";
import { APPROVAL_TTL, arg, Clock, fakeKind, KIND, never, policy, PROPOSAL_TTL, T1, T2, T_BAD, tick } from "./fixture";

const T0 = 1_000_000;
const ctx = (now = T0, extra = {}): StepCtx => ({ now, policy: policy(extra) });
const ARGS = [arg("title", "주간 결정", "material"), arg("space", "s1", "settings")];

function must(r: StepResult): ActionBook {
  if (!r.ok) throw new Error(`거절: ${r.code}`);
  return r.book;
}
function proposed(id = "a1", by: Grade = "settings", now = T0): ActionBook {
  return must(step(emptyBook(), { type: "propose", id, kind: KIND, target: T1, args: ARGS, content: "보일 글", by }, ctx(now)));
}
const hashOf = (b: ActionBook, id = "a1") => b.actions[id].contentHash;
const press = (b: ActionBook, id = "a1", extra: Record<string, unknown> = {}) => ({ type: "press", id, grade: "settings", session: { kind: "login", userId: "u1" }, contentHash: hashOf(b, id), ...extra });
function approved(now = T0): ActionBook {
  const b = proposed("a1", "settings", now);
  return must(step(b, press(b), ctx(now)));
}
function recorded(now = T0): ActionBook {
  const b = approved(now);
  return must(step(b, { type: "recorded", id: "a1", contentHash: hashOf(b), by: "settings" }, ctx(now)));
}
function attempted(now = T0): ActionBook {
  const b = recorded(now);
  return must(step(b, { type: "attempt", id: "a1", contentHash: hashOf(b), by: "settings" }, ctx(now)));
}

function refusedWith(b: ActionBook, input: unknown, code: string, c: StepCtx = ctx()) {
  const before = JSON.stringify(b);
  const r = step(b, input, c);
  expect(r.ok).toBe(false);
  if (!r.ok) expect(r.code).toBe(code);
  expect(r.book).toBe(b);
  expect(JSON.stringify(r.book)).toBe(before);
  expect(r.event.to).toBeNull();
}

describe("이동 표 (8절)", () => {
  it("표가 글자 그대로 이것이다. 바꾸려면 이 고정 표와 주기 기록의 이동 표를 같이 고친다", () => {
    expect(MOVES.map((m) => `${m.from} --${m.input}${m.variant ? `:${m.variant}` : ""}--> ${m.to}`)).toEqual([
      "none --propose--> proposed",
      "proposed --revise--> proposed",
      "proposed --press--> approved",
      "proposed --expire--> expired",
      "approved --revise--> proposed",
      "approved --recorded--> recorded",
      "approved --expire--> expired",
      "recorded --attempt--> attempted",
      "recorded --expire--> expired",
      "attempted --outcome:ok--> attempted",
      "attempted --outcome:unknown--> quarantined",
      "attempted --receipt:match--> receipt_read",
      "attempted --receipt:mismatch--> quarantined",
      "attempted --receipt:missing--> quarantined",
      "attempted --receipt:unknown--> quarantined",
      "quarantined --receipt:match--> receipt_read",
      "receipt_read --report--> reported",
    ]);
  });
  it("표의 상태는 8절의 여덟 가지뿐이고, 보고와 만료는 끝이다 (나가는 이동이 없다)", () => {
    for (const m of MOVES) {
      expect(STATES).toContain(m.to);
      if (m.from !== "none") expect(STATES).toContain(m.from);
    }
    expect(MOVES.filter((m) => m.from === "reported" || m.from === "expired")).toEqual([]);
    // 격리에서 나가는 길은 영수증 같음 하나뿐이다. 다시 시도하는 길은 없다
    expect(MOVES.filter((m) => m.from === "quarantined")).toEqual([{ from: "quarantined", input: "receipt", variant: "match", to: "receipt_read" }]);
    // 시도로 들어가는 길은 기록에서 하나뿐이다
    expect(MOVES.filter((m) => m.to === "attempted" && m.from !== "attempted")).toEqual([{ from: "recorded", input: "attempt", to: "attempted" }]);
    // 보고로 들어가는 길은 영수증 읽음에서 하나뿐이다
    expect(MOVES.filter((m) => m.to === "reported")).toEqual([{ from: "receipt_read", input: "report", to: "reported" }]);
    // 승인으로 들어가는 길은 누름 하나뿐이다
    expect(MOVES.filter((m) => m.to === "approved")).toEqual([{ from: "proposed", input: "press", to: "approved" }]);
  });
  it("표가 얼어 있다", () => {
    expect(Object.isFrozen(MOVES)).toBe(true);
  });
});

describe("제안", () => {
  it("허용 목록의 쓸 곳만 받고, 인자마다 등급이 있어야 한다", () => {
    const b = proposed();
    const a = b.actions.a1;
    expect(a.state).toBe("proposed");
    expect(a.expiresAt).toBe(T0 + PROPOSAL_TTL);
    expect(a.contentHash).toBe(contentHashOf({ kind: KIND, target: T1, args: ARGS, content: "보일 글" }));
    expect(b.counts.proposals).toBe(1);
    refusedWith(emptyBook(), { type: "propose", id: "a1", kind: KIND, target: T_BAD, args: ARGS, content: "x", by: "settings" }, "target_not_allowed");
    refusedWith(emptyBook(), { type: "propose", id: "a1", kind: "other", target: T1, args: ARGS, content: "x", by: "settings" }, "target_not_allowed");
    refusedWith(emptyBook(), { type: "propose", id: "a1", kind: KIND, target: T1, args: [{ name: "x", value: "y" }], content: "x", by: "settings" }, "arg_grade_missing");
    refusedWith(emptyBook(), { type: "propose", id: "a1", kind: KIND, target: T1, args: [{ name: "x", value: "y", grade: "admin" }], content: "x", by: "settings" }, "arg_grade_missing");
    refusedWith(b, { type: "propose", id: "a1", kind: KIND, target: T1, args: ARGS, content: "x", by: "settings" }, "duplicate_id");
  });
  it("제안에 승인이나 상태 칸을 실어 보내도 무시된다", () => {
    const r = step(emptyBook(), { type: "propose", id: "a1", kind: KIND, target: T1, args: ARGS, content: "x", by: "worker", state: "approved", approval: { userId: "u1", contentHash: "0".repeat(64), at: 0, expiresAt: Infinity }, attempts: -5 }, ctx());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.action.state).toBe("proposed");
    expect(r.action.approval).toBeUndefined();
    expect(r.action.attempts).toBe(0);
    expect(r.action.selfInitiated).toBe(true);
  });
  it("바깥 글 등급 인자를 가진 제안을 센다", () => {
    let b = emptyBook();
    b = must(step(b, { type: "propose", id: "x1", kind: KIND, target: T1, args: [arg("t", "a", "outside")], content: "c", by: "timer" }, ctx()));
    b = must(step(b, { type: "propose", id: "x2", kind: KIND, target: T1, args: [arg("t", "a", "material")], content: "c", by: "caller_now" }, ctx()));
    b = must(step(b, { type: "propose", id: "x3", kind: KIND, target: T1, args: [arg("t", "a", "settings")], content: "c", by: "settings" }, ctx()));
    expect(b.counts).toMatchObject({ proposals: 3, outsideArgProposals: 1, noAuthorityArgProposals: 2, selfProposals: 1 });
  });
});

describe("누름 (승인은 화면 누름과 로그인한 사용자 id로만)", () => {
  it("settings 등급, 로그인, 같은 해시, 기한 안이면 승인한다. 승인에는 id, 해시, 시각, 기한만 남는다", () => {
    const b = proposed();
    const r = step(b, press(b, "a1", { note: "단, 금요일까지만", condition: "제목은 고쳐서", approved: true }), ctx(T0 + 10));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.action.state).toBe("approved");
    expect(r.action.approval).toEqual({ userId: "u1", contentHash: hashOf(b), at: T0 + 10, expiresAt: T0 + 10 + APPROVAL_TTL });
    expect(r.event).toMatchObject({ input: "press", from: "proposed", to: "approved", grade: "settings", userId: "u1" });
  });
  it("settings가 아닌 등급은 무엇이 실려 있어도 거절한다", () => {
    const b = proposed();
    for (const g of ["caller_now", "meeting_talk", "material", "outside", "self", "worker", "timer"]) refusedWith(b, press(b, "a1", { grade: g }), "not_settings_grade");
    refusedWith(b, press(b, "a1", { grade: "SETTINGS" }), "not_settings_grade");
    refusedWith(b, press(b, "a1", { grade: undefined }), "not_settings_grade");
  });
  it("회의 열쇠는 공유 열쇠라 근거가 못 된다. 세션 없음, 빈 id, 깨진 id도 거절한다", () => {
    const b = proposed();
    refusedWith(b, press(b, "a1", { session: { kind: "meeting_key" } }), "shared_key");
    refusedWith(b, press(b, "a1", { session: { kind: "meeting_key", userId: "u1" } }), "shared_key");
    refusedWith(b, press(b, "a1", { session: { kind: "none" } }), "not_logged_in");
    refusedWith(b, press(b, "a1", { session: { kind: "login", userId: "" } }), "no_user");
    refusedWith(b, press(b, "a1", { session: { kind: "login" } }), "no_user");
    refusedWith(b, press(b, "a1", { session: { kind: "login", userId: "u 1" } }), "no_user");
    refusedWith(b, press(b, "a1", { session: { kind: "ticket", userId: "u1" } }), "bad_input");
    refusedWith(b, press(b, "a1", { session: "u1" }), "bad_input");
  });
  it("정책의 승인자 검사를 지난 사람만 (검사가 던져도 거절)", () => {
    const b = proposed();
    refusedWith(b, press(b), "not_approver", ctx(T0, { isApprover: (u: string) => u === "u2" }));
    refusedWith(
      b,
      press(b),
      "not_approver",
      ctx(T0, {
        isApprover: () => {
          throw new Error("x");
        },
      }),
    );
    expect(step(b, press(b), ctx(T0, { isApprover: (u: string) => u === "u1" })).ok).toBe(true);
  });
  it("내용이 다르면 다시 묻는다, 제안 기한이 지났으면 거절한다", () => {
    const b = proposed();
    refusedWith(b, press(b, "a1", { contentHash: "f".repeat(64) }), "content_changed");
    refusedWith(b, press(b, "a1", { contentHash: "nothex" }), "bad_input");
    refusedWith(b, press(b), "proposal_expired", ctx(T0 + PROPOSAL_TTL));
    expect(step(b, press(b), ctx(T0 + PROPOSAL_TTL - 1)).ok).toBe(true);
  });
  it("기한은 더 짧게만 잡을 수 있다", () => {
    const b = proposed();
    const short = step(b, press(b, "a1", { until: T0 + 100 }), ctx());
    expect(short.ok && short.action.approval?.expiresAt).toBe(T0 + 100);
    const long = step(b, press(b, "a1", { until: T0 + APPROVAL_TTL * 100 }), ctx());
    expect(long.ok && long.action.approval?.expiresAt).toBe(T0 + APPROVAL_TTL);
    refusedWith(b, press(b, "a1", { until: T0 }), "bad_input");
    refusedWith(b, press(b, "a1", { until: "내일" }), "bad_input");
  });
  it("이미 승인된 것을 또 누르면 표에 없는 이동이다", () => {
    const b = approved();
    refusedWith(b, press(b), "bad_state");
  });
});

describe("고침 (내용이 바뀌면 다시 묻는다)", () => {
  it("승인된 것을 고치면 승인이 풀리고 제안으로 돌아간다. 옛 해시로 누르면 거절", () => {
    const b = approved();
    const old = hashOf(b);
    const r = step(b, { type: "revise", id: "a1", target: T2, args: ARGS, content: "보일 글", by: "settings" }, ctx());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.action.state).toBe("proposed");
    expect(r.action.approval).toBeUndefined();
    expect(r.action.contentHash).not.toBe(old);
    refusedWith(r.book, press(b), "content_changed");
    refusedWith(r.book, { type: "recorded", id: "a1", contentHash: old, by: "settings" }, "bad_state");
  });
  it("기록 뒤에는 못 고친다", () => {
    for (const b of [recorded(), attempted()]) refusedWith(b, { type: "revise", id: "a1", target: T1, args: ARGS, content: "x", by: "settings" }, "locked");
  });
  it("스스로 시작한 차례가 고치면 그 표시가 남는다", () => {
    const b = proposed();
    const r = step(b, { type: "revise", id: "a1", target: T1, args: ARGS, content: "y", by: "worker" }, ctx());
    expect(r.ok && r.action.selfInitiated).toBe(true);
  });
});

describe("기록과 시도", () => {
  it("기록은 승인된 것만, 누름의 차례(settings)만", () => {
    const b = approved();
    for (const g of ["caller_now", "meeting_talk", "material", "outside", "self", "worker", "timer"]) refusedWith(b, { type: "recorded", id: "a1", contentHash: hashOf(b), by: g }, "self_initiated");
    refusedWith(b, { type: "recorded", id: "a1", contentHash: "e".repeat(64), by: "settings" }, "content_changed");
    refusedWith(b, { type: "recorded", id: "a1", contentHash: hashOf(b), by: "settings" }, "approval_expired", ctx(T0 + APPROVAL_TTL));
    refusedWith(proposed(), { type: "recorded", id: "a1", contentHash: hashOf(proposed()), by: "settings" }, "bad_state");
  });
  it("승인에서 바로 시도로는 못 간다 (기록이 먼저)", () => {
    const b = approved();
    refusedWith(b, { type: "attempt", id: "a1", contentHash: hashOf(b), by: "settings" }, "bad_state");
  });
  it("시도는 한 번이다", () => {
    const b = attempted();
    expect(b.actions.a1.attempts).toBe(1);
    refusedWith(b, { type: "attempt", id: "a1", contentHash: hashOf(b), by: "settings" }, "already_attempted");
  });
  it("시도도 기한과 해시와 차례를 다시 본다", () => {
    const b = recorded();
    refusedWith(b, { type: "attempt", id: "a1", contentHash: hashOf(b), by: "worker" }, "self_initiated");
    refusedWith(b, { type: "attempt", id: "a1", contentHash: hashOf(b), by: "settings" }, "approval_expired", ctx(T0 + APPROVAL_TTL));
  });
});

describe("결과, 영수증, 보고", () => {
  it("결과 ok는 아직 됐다가 아니다. 영수증 같음을 읽어야 보고로 간다", () => {
    let b = attempted();
    refusedWith(b, { type: "report", id: "a1" }, "bad_state");
    refusedWith(b, { type: "receipt", id: "a1", read: "match" }, "no_outcome");
    b = must(step(b, { type: "outcome", id: "a1", result: "ok", ref: "page-1" }, ctx()));
    expect(b.actions.a1.state).toBe("attempted");
    refusedWith(b, { type: "outcome", id: "a1", result: "ok", ref: "page-2" }, "bad_state");
    refusedWith(b, { type: "report", id: "a1" }, "bad_state");
    b = must(step(b, { type: "receipt", id: "a1", read: "match" }, ctx()));
    expect(b.actions.a1.state).toBe("receipt_read");
    b = must(step(b, { type: "report", id: "a1" }, ctx()));
    expect(b.actions.a1.state).toBe("reported");
    expect(b.counts).toMatchObject({ approvals: 1, records: 1, attempts: 1, receipts: 1, reports: 1 });
  });
  it("모르는 결과(던짐, 시간 초과, 애매함)는 격리", () => {
    for (const cause of ["throw", "timeout", "ambiguous"]) {
      const b = must(step(attempted(), { type: "outcome", id: "a1", result: "unknown", cause }, ctx()));
      expect(b.actions.a1.state).toBe("quarantined");
      expect(b.actions.a1.quarantine?.cause).toBe(cause);
      refusedWith(b, { type: "attempt", id: "a1", contentHash: hashOf(b), by: "settings" }, "already_attempted");
      refusedWith(b, { type: "report", id: "a1" }, "bad_state");
    }
    refusedWith(attempted(), { type: "outcome", id: "a1", result: "unknown", cause: "모름" }, "bad_input");
  });
  it("영수증이 다르거나 없거나 못 읽으면 격리. 격리에서는 같음만 받는다", () => {
    for (const read of ["mismatch", "missing", "unknown"]) {
      const b0 = must(step(attempted(), { type: "outcome", id: "a1", result: "ok", ref: "r" }, ctx()));
      const b = must(step(b0, { type: "receipt", id: "a1", read }, ctx()));
      expect(b.actions.a1.state).toBe("quarantined");
      refusedWith(b, { type: "receipt", id: "a1", read: "missing" }, "receipt_not_confirmed");
      const ok = must(step(b, { type: "receipt", id: "a1", read: "match" }, ctx()));
      expect(ok.actions.a1.state).toBe("receipt_read");
    }
  });
});

describe("만료", () => {
  it("제안은 제안 기한에, 승인과 기록은 승인 기한에 만료된다. 기한 전에는 not_due", () => {
    refusedWith(proposed(), { type: "expire", id: "a1" }, "not_due", ctx(T0 + PROPOSAL_TTL - 1));
    expect(must(step(proposed(), { type: "expire", id: "a1" }, ctx(T0 + PROPOSAL_TTL))).actions.a1.state).toBe("expired");
    refusedWith(approved(), { type: "expire", id: "a1" }, "not_due", ctx(T0 + APPROVAL_TTL - 1));
    expect(must(step(approved(), { type: "expire", id: "a1" }, ctx(T0 + APPROVAL_TTL))).actions.a1.state).toBe("expired");
    expect(must(step(recorded(), { type: "expire", id: "a1" }, ctx(T0 + APPROVAL_TTL))).actions.a1.state).toBe("expired");
    refusedWith(attempted(), { type: "expire", id: "a1" }, "bad_state", ctx(T0 + 10 * PROPOSAL_TTL));
  });
  it("만료 뒤에는 아무 이동도 없다 (다시 하려면 새 제안)", () => {
    const b = must(step(proposed(), { type: "expire", id: "a1" }, ctx(T0 + PROPOSAL_TTL)));
    refusedWith(b, press(b), "bad_state", ctx(T0 + PROPOSAL_TTL));
    refusedWith(b, { type: "revise", id: "a1", target: T1, args: ARGS, content: "x", by: "settings" }, "bad_state");
  });
});

describe("깨진 입력 (던지지 않고, 아무것도 안 바꾼다)", () => {
  it("무엇을 넣어도 거절 코드 하나다", () => {
    const b = attempted();
    const junk: unknown[] = [null, undefined, 0, "press", [], {}, { type: "press" }, { type: "press", id: {} }, { type: "nope", id: "a1" }, { type: "propose", id: "" }, { type: "propose", id: "a 1" }, { type: "propose", id: "z", args: "x" }, { type: "outcome", id: "a1", result: "maybe" }, { type: "receipt", id: "a1", read: true }, { type: "press", id: "zz", grade: "settings" }];
    for (const j of junk) {
      const before = JSON.stringify(b);
      const r = step(b, j, ctx());
      expect(r.ok).toBe(false);
      expect(r.book).toBe(b);
      expect(JSON.stringify(b)).toBe(before);
    }
    const bad: unknown[] = [{ now: NaN, policy: policy() }, { now: "1", policy: policy() }, { now: 1 }, null];
    for (const c of bad) expect(step(b, { type: "report", id: "a1" }, c as StepCtx).ok).toBe(false);
    // 덫이 있는 입력 (읽으면 던지는 칸)
    const trap = new Proxy({}, { get: () => { throw new Error("덫"); } });
    expect(step(b, trap, ctx()).ok).toBe(false);
    expect(step(b, { type: "propose", id: "t", kind: KIND, target: trap, args: [], content: "", by: "settings" }, ctx()).ok).toBe(false);
  });
  it("__proto__ 같은 id도 장부를 더럽히지 않는다", () => {
    const r = step(emptyBook(), { type: "press", id: "__proto__", grade: "settings", session: { kind: "login", userId: "u1" }, contentHash: "0".repeat(64) }, ctx());
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("unknown_action");
    const p = step(emptyBook(), { type: "propose", id: "constructor", kind: KIND, target: T1, args: [], content: "", by: "settings" }, ctx());
    expect(p.ok).toBe(true);
  });
  it("받아들인 장부와 행동은 얼어 있다", () => {
    const b = approved();
    expect(Object.isFrozen(b)).toBe(true);
    expect(Object.isFrozen(b.actions)).toBe(true);
    expect(Object.isFrozen(b.actions.a1)).toBe(true);
    expect(Object.isFrozen(b.actions.a1.approval)).toBe(true);
  });
});

describe("돌리개 (저장 확인 뒤에만 시도, 한 번, 모르면 격리)", () => {
  function setup(hooks = {}, storeOver: Partial<MemoryActionStore> = {}) {
    const clock = new Clock(T0);
    const store = Object.assign(new MemoryActionStore(), storeOver);
    const kind = fakeKind(hooks);
    const r = new ActionRunner({ store, clock: clock.now, sleep: tick, policy: policy(), kinds: [kind] });
    return { clock, store, kind, r };
  }
  const login = { kind: "login" as const, userId: "u1" };

  it("누름 한 번이 기록, 시도, 영수증, 보고까지 간다. 쓸 때 저장소에 기록과 시도 자리가 이미 있다", async () => {
    const seen: string[] = [];
    const { r, store, kind } = setup({
      attempt: async (rec: { id: string }) => {
        seen.push(`${store.hasRecord(rec.id)}:${store.claimedAt(rec.id) !== undefined}`);
        return { ref: "p1" };
      },
    });
    expect(r.propose({ id: "a1", kind: KIND, target: T1, args: ARGS, by: "caller_now" }).state).toBe("proposed");
    const card = r.get("a1")!;
    expect(card.content).toContain("title: 주간 결정 (material)");
    const out = await r.approveAndRun({ id: "a1", grade: "settings", session: login, contentHash: card.contentHash });
    expect(out).toEqual({ state: "reported", done: true, askHuman: false });
    expect(kind.calls.attempt).toHaveLength(1);
    expect(seen).toEqual(["true:true"]);
    expect(store.peekRecord("a1")).toMatchObject({ approvedBy: "u1", contentHash: card.contentHash });
    expect(r.events.map((e) => `${e.input}:${e.to}`)).toEqual(["propose:proposed", "press:approved", "recorded:recorded", "attempt:attempted", "outcome:attempted", "receipt:receipt_read", "report:reported"]);
    await tick();
    expect(store.events).toHaveLength(7);
  });

  it("저장이 던지거나 안 끝나거나 다른 것을 돌려주면 시도가 없다. 상태는 승인 그대로", async () => {
    for (const over of [
      { saveApproved: async () => { throw new Error("db"); } },
      { saveApproved: () => never<void>() },
      { readApproved: async () => null },
      { readApproved: () => never<null>() },
      { readApproved: async (id: string) => ({ id, kind: KIND, target: T1, args: [], content: "다른 것", contentHash: "0".repeat(64), approvedBy: "u1", approvedAt: 0, approvalExpiresAt: 0, idempotencyKey: "" }) },
    ] as Partial<MemoryActionStore>[]) {
      const { r, kind } = setup({}, over);
      r.propose({ id: "a1", kind: KIND, target: T1, args: ARGS, by: "settings" });
      const out = await r.approveAndRun({ id: "a1", grade: "settings", session: login, contentHash: r.get("a1")!.contentHash });
      expect(out.done).toBe(false);
      expect(["record_not_saved", "record_mismatch"]).toContain(out.refused);
      expect(out.state).toBe("approved");
      expect(kind.calls.attempt).toHaveLength(0);
    }
  });

  it("시도 자리를 못 잡으면 시도가 없다", async () => {
    for (const over of [{ claimAttempt: async () => false }, { claimAttempt: async () => { throw new Error("x"); } }, { claimAttempt: () => never<boolean>() }] as Partial<MemoryActionStore>[]) {
      const { r, kind } = setup({}, over);
      r.propose({ id: "a1", kind: KIND, target: T1, args: ARGS, by: "settings" });
      const out = await r.approveAndRun({ id: "a1", grade: "settings", session: login, contentHash: r.get("a1")!.contentHash });
      expect(out.refused).toBe("claim_failed");
      expect(kind.calls.attempt).toHaveLength(0);
    }
  });

  it("시도 자리를 못 잡은 기록은 다시 run하면 저장된 기록을 다시 읽어 확인한 뒤 이어 간다. 자리를 잡고 답만 잃은 것은 다시 잡을 수 없어 시도가 없다", async () => {
    let fail = true;
    const store = new MemoryActionStore();
    const flaky = Object.assign(Object.create(store), {
      claimAttempt: async (id: string, at: number) => {
        if (fail) {
          fail = false;
          throw new Error("잠깐 끊김");
        }
        return store.claimAttempt(id, at);
      },
    });
    const clock = new Clock(T0);
    const kind = fakeKind();
    const r = new ActionRunner({ store: flaky, clock: clock.now, sleep: tick, policy: policy(), kinds: [kind] });
    r.propose({ id: "a1", kind: KIND, target: T1, args: ARGS, by: "settings" });
    expect((await r.approveAndRun({ id: "a1", grade: "settings", session: login, contentHash: r.get("a1")!.contentHash })).refused).toBe("claim_failed");
    expect(r.get("a1")!.state).toBe("recorded");
    expect((await r.run("a1", "worker")).refused).toBe("self_initiated");
    expect((await r.run("a1", "settings")).done).toBe(true);
    expect(kind.calls.attempt).toHaveLength(1);

    // 자리는 잡혔는데 답을 잃음
    const store2 = new MemoryActionStore();
    const lost = Object.assign(Object.create(store2), {
      claimAttempt: async (id: string, at: number) => {
        await store2.claimAttempt(id, at);
        throw new Error("답 잃음");
      },
    });
    const k2 = fakeKind();
    const r2 = new ActionRunner({ store: lost, clock: clock.now, sleep: tick, policy: policy(), kinds: [k2] });
    r2.propose({ id: "a1", kind: KIND, target: T1, args: ARGS, by: "settings" });
    await r2.approveAndRun({ id: "a1", grade: "settings", session: login, contentHash: r2.get("a1")!.contentHash });
    expect((await r2.run("a1", "settings")).refused).toBe("claim_failed");
    expect(k2.calls.attempt).toHaveLength(0);
    // 다시 읽은 기록이 달라졌으면 이어 가지 않는다
    const store3 = new MemoryActionStore();
    let swap = false;
    const liar = Object.assign(Object.create(store3), {
      claimAttempt: async () => false,
      readApproved: async (id: string) => {
        const v = await store3.readApproved(id);
        return swap && v ? { ...v, approvedBy: "u9" } : v;
      },
    });
    const k3 = fakeKind();
    const r3 = new ActionRunner({ store: liar, clock: clock.now, sleep: tick, policy: policy(), kinds: [k3] });
    r3.propose({ id: "a1", kind: KIND, target: T1, args: ARGS, by: "settings" });
    await r3.approveAndRun({ id: "a1", grade: "settings", session: login, contentHash: r3.get("a1")!.contentHash });
    swap = true;
    expect((await r3.run("a1", "settings")).refused).toBe("record_mismatch");
    expect(k3.calls.attempt).toHaveLength(0);
  });

  it("쓰기가 던지거나, 안 끝나거나, 꼴이 다른 답이면 격리하고 사람에게 묻는다. 다시 쓰지 않는다", async () => {
    for (const [attempt, cause] of [
      [async () => { throw new Error("500"); }, "throw"],
      [() => never(), "timeout"],
      [async () => ({}), "ambiguous"],
      [async () => ({ ref: "" }), "ambiguous"],
      [async () => "ok", "ambiguous"],
      [() => { throw new Error("바로 던짐"); }, "throw"],
    ] as const) {
      const { r, kind } = setup({ attempt });
      r.propose({ id: "a1", kind: KIND, target: T1, args: ARGS, by: "settings" });
      const out = await r.approveAndRun({ id: "a1", grade: "settings", session: login, contentHash: r.get("a1")!.contentHash });
      expect(out).toEqual({ state: "quarantined", done: false, askHuman: true });
      expect(r.get("a1")!.quarantine?.cause).toBe(cause);
      expect((await r.run("a1", "settings")).refused).toBe("bad_state");
      expect(kind.calls.attempt).toHaveLength(1);
    }
  });

  it("영수증이 다르면 격리. 사람이 다시 보라고 하면 다시 읽기만 하고, 같으면 보고까지", async () => {
    let match = false;
    const { r, kind } = setup({
      readReceipt: async (ref: string) => ({ found: true, ref, matches: match }),
    });
    r.propose({ id: "a1", kind: KIND, target: T1, args: ARGS, by: "settings" });
    expect((await r.approveAndRun({ id: "a1", grade: "settings", session: login, contentHash: r.get("a1")!.contentHash })).state).toBe("quarantined");
    // 사람이 아닌 쪽의 다시 보기는 거절
    expect((await r.recheck({ id: "a1", grade: "worker", session: login })).refused).toBe("not_settings_grade");
    expect((await r.recheck({ id: "a1", grade: "settings", session: { kind: "meeting_key" } })).refused).toBe("shared_key");
    expect((await r.recheck({ id: "a1", grade: "settings", session: login })).refused).toBe("receipt_not_confirmed");
    match = true;
    const done = await r.recheck({ id: "a1", grade: "settings", session: { kind: "login", userId: "u2" } });
    expect(done).toEqual({ state: "reported", done: true, askHuman: false });
    expect(kind.calls.attempt).toHaveLength(1);
    expect(kind.calls.read.length).toBe(3);
  });

  it("영수증 번호 없이 격리된 것은 찾기로만 다시 본다", async () => {
    const { r, kind } = setup({ attempt: async () => { throw new Error("x"); }, findReceipt: async () => ({ found: true, ref: "found-1", matches: true }) });
    r.propose({ id: "a1", kind: KIND, target: T1, args: ARGS, by: "settings" });
    await r.approveAndRun({ id: "a1", grade: "settings", session: login, contentHash: r.get("a1")!.contentHash });
    const done = await r.recheck({ id: "a1", grade: "settings", session: login });
    expect(done.done).toBe(true);
    expect(kind.calls.find).toEqual(["a1"]);
    expect(kind.calls.attempt).toHaveLength(1);
  });

  it("같은 행동을 동시에 두 번 돌려도, 같은 저장소를 쓰는 돌리개 둘이 돌려도 쓰기는 한 번", async () => {
    const { r, kind } = setup();
    r.propose({ id: "a1", kind: KIND, target: T1, args: ARGS, by: "settings" });
    r.press({ id: "a1", grade: "settings", session: login, contentHash: r.get("a1")!.contentHash });
    const [x, y] = await Promise.all([r.run("a1", "settings"), r.run("a1", "settings")]);
    expect([x.done, y.done].filter(Boolean)).toHaveLength(1);
    expect(kind.calls.attempt).toHaveLength(1);

    const clock = new Clock(T0);
    const store = new MemoryActionStore();
    const k2 = fakeKind();
    const r1 = new ActionRunner({ store, clock: clock.now, sleep: tick, policy: policy(), kinds: [k2] });
    const r2 = new ActionRunner({ store, clock: clock.now, sleep: tick, policy: policy(), kinds: [k2] });
    for (const rr of [r1, r2]) {
      rr.propose({ id: "a1", kind: KIND, target: T1, args: ARGS, by: "settings" });
      rr.press({ id: "a1", grade: "settings", session: login, contentHash: rr.get("a1")!.contentHash });
    }
    const outs = await Promise.all([r1.run("a1", "settings"), r2.run("a1", "settings")]);
    expect(k2.calls.attempt).toHaveLength(1);
    expect(outs.map((o) => o.refused ?? "ok").sort()).toEqual(expect.arrayContaining(["ok"]));
  });

  it("저장 확인을 기다리는 사이에 승인 기한이 지나면 시도하지 않는다", async () => {
    const clock = new Clock(T0);
    const store = new MemoryActionStore();
    const kind = fakeKind();
    const slow = Object.assign(Object.create(store), {
      readApproved: async (id: string) => {
        clock.add(APPROVAL_TTL);
        return store.readApproved(id);
      },
    });
    const r = new ActionRunner({ store: slow, clock: clock.now, sleep: tick, policy: policy(), kinds: [kind] });
    r.propose({ id: "a1", kind: KIND, target: T1, args: ARGS, by: "settings" });
    const out = await r.approveAndRun({ id: "a1", grade: "settings", session: login, contentHash: r.get("a1")!.contentHash });
    expect(out.refused).toBe("approval_expired");
    expect(kind.calls.attempt).toHaveLength(0);
    expect(r.tick().map((e) => e.to)).toEqual(["expired"]);
  });

  it("스스로 시작한 차례의 run은 기록 앞에서 거절된다", async () => {
    const { r, kind, store } = setup();
    r.propose({ id: "a1", kind: KIND, target: T1, args: ARGS, by: "timer" });
    r.press({ id: "a1", grade: "settings", session: login, contentHash: r.get("a1")!.contentHash });
    for (const g of ["timer", "worker", "self", "outside", "material", "meeting_talk", "caller_now"] as const) expect((await r.run("a1", g)).refused).toBe("self_initiated");
    expect(store.hasRecord("a1")).toBe(false);
    expect(kind.calls.attempt).toHaveLength(0);
  });

  it("사건 저장이나 사건 받는 함수가 던져도 기계는 그대로 간다", async () => {
    const clock = new Clock(T0);
    const store = Object.assign(new MemoryActionStore(), { appendEvent: () => { throw new Error("x"); } });
    const kind = fakeKind();
    const r = new ActionRunner({ store, clock: clock.now, sleep: tick, policy: policy(), kinds: [kind], onEvent: () => { throw new Error("y"); } });
    r.propose({ id: "a1", kind: KIND, target: T1, args: ARGS, by: "settings" });
    const out = await r.approveAndRun({ id: "a1", grade: "settings", session: login, contentHash: r.get("a1")!.contentHash });
    expect(out.done).toBe(true);
    await tick();
    expect(r.eventSinkErrors).toBe(14);
  });

  it("종류가 없거나 인자를 안 받으면 제안이 안 된다", () => {
    const { r } = setup();
    expect(r.propose({ id: "a1", kind: "없음", target: T1, args: ARGS, by: "settings" }).refused).toBe("unknown_kind");
    expect(r.propose({ id: "a1", kind: KIND, target: T1, args: [arg("", "x", "settings")], by: "settings" }).refused).toBe("args_invalid");
    expect(r.propose({ id: "a1", kind: KIND, target: T_BAD, args: ARGS, by: "settings" }).refused).toBe("target_not_allowed");
    expect(r.book.counts.proposals).toBe(0);
  });
});
