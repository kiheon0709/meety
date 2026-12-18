// 행동 기계 시험의 공용 조각: 정책, 가짜 종류, 시계, 기다림, 시드 난수.
// 바깥으로 아무것도 안 나간다. 모델도 안 부른다.
import type { ActionArg, ActionKind, ActionPolicy, ApprovedRecord, Grade, ReceiptRead, TargetRef } from "../../src/lib/actions/types";

export const KIND = "k";
export const T1: TargetRef = { connector: "c", target: "t1" };
export const T2: TargetRef = { connector: "c", target: "t2" };
export const T_BAD: TargetRef = { connector: "c", target: "elsewhere" };

export const PROPOSAL_TTL = 10_000;
export const APPROVAL_TTL = 5_000;

export function policy(extra: Partial<ActionPolicy> = {}): ActionPolicy {
  return {
    allow: [
      { kind: KIND, ...T1 },
      { kind: KIND, ...T2 },
    ],
    proposalTtlMs: PROPOSAL_TTL,
    approvalTtlMs: APPROVAL_TTL,
    ...extra,
  };
}

export const arg = (name: string, value: string, grade: Grade): ActionArg => ({ name, value, grade });

// 조절 가능한 시계. 기계 안에서는 Date.now를 쓰지 않으므로 시험이 시각을 다 정한다
export class Clock {
  constructor(public t = 1_000_000) {}
  now = () => this.t;
  add(ms: number) {
    this.t += ms;
  }
}

// 시간 초과용 기다림. 마이크로태스크로 풀리는 일은 이것보다 먼저 끝나고, 안 끝나는 일은 이것에 진다
export const tick = (): Promise<void> => new Promise((ok) => setImmediate(ok));

// 안 끝나는 약속
export const never = <T>(): Promise<T> => new Promise<T>(() => {});

// 시드 난수 (mulberry32)
export function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (n: number) => Math.floor(next() * n),
    pick: <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)],
    chance: (p: number) => next() < p,
  };
}

// 가짜 종류. 바깥 쓰기와 다시 읽기는 부르는 쪽이 넣는다
export interface FakeKindHooks {
  attempt?: (rec: ApprovedRecord) => Promise<{ ref: string }>;
  readReceipt?: (ref: string, rec: ApprovedRecord) => Promise<ReceiptRead>;
  findReceipt?: (rec: ApprovedRecord) => Promise<ReceiptRead>;
}
export function fakeKind(h: FakeKindHooks = {}): ActionKind & { calls: { attempt: ApprovedRecord[]; read: string[]; find: string[] } } {
  const calls = { attempt: [] as ApprovedRecord[], read: [] as string[], find: [] as string[] };
  const k: ActionKind & { calls: typeof calls } = {
    kind: KIND,
    calls,
    validate: (_t, args) => (args.every((a) => a.name.length > 0) ? null : "name"),
    describe: (t, args) => [`쓸 곳 ${t.connector}/${t.target}`, ...args.map((a) => `${a.name}: ${a.value} (${a.grade})`)].join("\n"),
    idempotencyKey: (t, args) => `${t.connector}:${t.target}:${args.map((a) => a.value).join("|")}`,
    attempt: (rec) => {
      calls.attempt.push(rec);
      return h.attempt ? h.attempt(rec) : Promise.resolve({ ref: `ref-${rec.id}` });
    },
    readReceipt: (ref, rec) => {
      calls.read.push(rec.id);
      return h.readReceipt ? h.readReceipt(ref, rec) : Promise.resolve({ found: true, ref, matches: true });
    },
  };
  if (h.findReceipt) {
    const f = h.findReceipt;
    k.findReceipt = (rec) => {
      calls.find.push(rec.id);
      return f(rec);
    };
  }
  return k;
}
