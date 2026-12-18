// 근거 검사 그림자의 판정 하나에 드는 시간 (지휘 보고용). 발언 2000개 회의에서 숫자가 든 역할 말을 여러 번 내보내며 잰다.
// 시계는 진짜 시계(performance.now)다. 기계가 바쁘면 값이 흔들린다. 시험은 이 값으로 붙거나 떨어지지 않는다.
// 글은 이 시험에서 지어낸 것이다.
import { performance } from "node:perf_hooks";
import { groundShadow } from "../../../src/lib/live/ground-shadow";
import type { Candidate, Meeting } from "../../../src/lib/live/brain/state";

const PHRASES = ["예산은 30만원으로 하죠", "참가자는 열두 명이에요", "3/22까지 내요", "재료비가 절반이에요", "두 배로 늘려요", "10:30에 모여요", "좋아요", "그건 1억 2천만 원이래요"];

export function benchMeeting(n: number): Meeting {
  const utts = Array.from({ length: n }, (_, i) => ({ id: i + 1, t0: i, t1: i + 1, text: `${PHRASES[i % PHRASES.length]} ${i}번째 말`, receivedAt: 0 }));
  return { id: `mt_bench_${n}`, utts, ctx: { nodes: new Map(), facts: new Map() } } as unknown as Meeting;
}

const cand = (i: number, uttId: number): Candidate =>
  ({ actionId: `b${i}`, kind: "owner_gap", uttId, state: "ready", said: "", against: "", nodeIds: [], factIds: [], sentences: ["30만원으로 열두 명이면 누가 맡을까요?"], evidence: [], verified: true, hold: false, queued: false, t: { final: 0 } }) as Candidate;

// 판정 하나마다 걸린 밀리초. 처음 것은 그 회의에서 처음 내보낸 말이다
export function benchEmissions(m: Meeting, emissions: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < emissions; i++) {
    const c = cand(i, m.utts.length);
    const t0 = performance.now();
    groundShadow.out(m, c, "deliver");
    out.push(performance.now() - t0);
  }
  return out;
}

export function summary(xs: number[]): { first: number; rest: { mean: number; p50: number; max: number } } {
  const rest = xs.slice(1).sort((a, b) => a - b);
  const r2 = (x: number) => Math.round(x * 100) / 100;
  return { first: r2(xs[0]), rest: { mean: r2(rest.reduce((a, b) => a + b, 0) / Math.max(1, rest.length)), p50: r2(rest[Math.floor(rest.length / 2)] ?? 0), max: r2(rest.at(-1) ?? 0) } };
}
