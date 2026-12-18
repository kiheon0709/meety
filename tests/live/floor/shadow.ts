// 발언권 문 그림자 시험의 도우미: 임의 회의 대본 만들기와 회의별 그림자 표 합치기.
// 임의 회의는 출력 같음 시험의 대본 여섯(tests/live/same-output/scripts.ts)을 조각으로 다시 섞는다. 새 말 글을 쓰지 않는다
// (맞장구 하나만 today.ts의 것을 빌린다). 가짜 모델 답도 그 대본들의 것을 합쳐 쓴다.
import type { ModelRules, Script, Step } from "../same-output/harness";
import { TARGET_DIRS, type FloorShadowTable, type TargetDir } from "../../../src/lib/live/floor-shadow";
import type { Intensity } from "../../../src/lib/live/contract";
import { BACKCHANNEL_TEXT } from "./today";
import type { Rng } from "./rng";

const NAMES = ["기헌", "준영", "태은"];

function mergeRules(a: ModelRules, b: ModelRules): ModelRules {
  const out: Record<string, unknown[]> = {};
  for (const r of [a, b]) for (const [k, v] of Object.entries(r)) out[k] = [...(out[k] ?? []), ...(v as unknown[])];
  return out as ModelRules;
}

// 대본 하나나 둘을 골라 말 순서를 지키며 섞고, 사이사이에 틈, 기다림, 다이얼, 끊김, 손 수락과 거절, 맞장구, 미티 소리 되돌아옴을 넣는다
export function randomScript(r: Rng, base: Script[], i: number): Script {
  const a = r.pick(base);
  const b = r.chance(0.35) ? r.pick(base) : a;
  const saysOf = (s: Script) => s.steps.filter((x) => !("end" in x));
  const qa = saysOf(a);
  const qb = b === a ? [] : saysOf(b);
  const steps: Step[] = [];
  const n = Math.max(qa.length, qb.length);
  const participants = r.pick([NAMES, NAMES, NAMES, NAMES.slice(0, 2), NAMES.slice(0, 1)]);
  const whoOf = (w?: string) => (participants.length === 3 && r.chance(0.8) ? w : r.pick(participants));
  for (let k = 0; k < n; k++) {
    for (const q of [qa, qb]) {
      const s = q[k];
      if (!s || r.chance(0.12)) continue;
      if ("say" in s) steps.push({ ...s, who: whoOf(s.who), after: r.chance(0.6) ? s.after : r.pick([50, 100, 200, 300, 800, 2000]) });
      else if ("gap" in s) steps.push({ gap: r.chance(0.6) ? s.gap : r.pick([300, 800, 900, 1500, 2500]), after: r.chance(0.6) ? s.after : r.pick([100, 300, 1000, 3000, 7000]) });
      else if ("wait" in s) steps.push({ wait: r.chance(0.5) ? s.wait : r.pick([1000, 5000, 30_000]) });
      else steps.push(s);
      // 사이에 넣는 사건
      if (r.chance(0.25)) steps.push({ gap: r.pick([300, 800, 900, 1500, 2500]), after: r.pick([50, 300, 1000, 3000, 7000]) });
      if (r.chance(0.05)) steps.push({ wait: r.pick([2000, 10_000, 25_000]) });
      if (r.chance(0.06)) steps.push({ dial: r.int(0, 10), after: r.pick([100, 500]) });
      if (r.chance(0.06)) steps.push({ barge: r.pick([300, 1500, 2500, 6000]), after: r.pick([100, 500, 3500]) });
      if (r.chance(0.07)) steps.push({ respond: "hand", accept: r.chance(0.6), after: r.pick([100, 500]) });
      if (r.chance(0.08)) steps.push({ say: BACKCHANNEL_TEXT, who: r.pick(participants), after: r.pick([50, 300]) });
      if (r.chance(0.03) && "say" in s) steps.push({ say: s.say, who: r.pick(participants), echo: true, after: 100 });
    }
  }
  if (r.chance(0.75)) steps.push({ end: true });
  const intensity: Intensity | undefined = r.chance(0.25) ? r.pick(["low", "mid", "high"] as const) : a.intensity;
  return {
    ...a,
    name: `rand-${i}`,
    participation: r.chance(0.6) ? r.int(0, 10) : a.participation,
    ...(intensity ? { intensity } : {}),
    participants,
    agent: r.chance(0.2) ? !a.agent : a.agent,
    model: b === a ? a.model : mergeRules(a.model, b.model),
    steps,
  };
}

// ── 표 합치기 ──
export interface Merged {
  meetings: number;
  decisions: number;
  errors: number;
  skipped: number;
  sites: Record<string, { agree: number; disagree: number }>;
  branches: Record<string, number>;
  classes: Record<string, { n: number; example: FloorShadowTable["classes"][string]["example"] }>;
  classOverflow: number;
  target: Record<string, Record<TargetDir, number>>;
  tickets: { current: { checked: number; noTicket: number; warned: number }; target: { checked: number; noTicket: number; warned: number }; callPass: number; noDecision: number; noTicketBy: Record<string, number> };
}
export function emptyMerged(): Merged {
  return { meetings: 0, decisions: 0, errors: 0, skipped: 0, sites: {}, branches: {}, classes: {}, classOverflow: 0, target: {}, tickets: { current: { checked: 0, noTicket: 0, warned: 0 }, target: { checked: 0, noTicket: 0, warned: 0 }, callPass: 0, noDecision: 0, noTicketBy: {} } };
}
export function mergeTable(into: Merged, t: FloorShadowTable | undefined): Merged {
  into.meetings++;
  if (!t) return into;
  into.decisions += t.decisions;
  into.errors += t.errors;
  into.skipped += t.skipped;
  into.classOverflow += t.classOverflow;
  for (const [k, v] of Object.entries(t.sites)) {
    const s = (into.sites[k] ??= { agree: 0, disagree: 0 });
    s.agree += v!.agree;
    s.disagree += v!.disagree;
  }
  for (const [k, v] of Object.entries(t.branches)) into.branches[k] = (into.branches[k] ?? 0) + v!;
  for (const [k, v] of Object.entries(t.classes)) {
    const c = into.classes[k];
    if (c) c.n += v.n;
    else into.classes[k] = { n: v.n, example: v.example };
  }
  for (const [role, row] of Object.entries(t.target)) {
    const o = (into.target[role] ??= Object.fromEntries(TARGET_DIRS.map((d) => [d, 0])) as Record<TargetDir, number>);
    for (const d of TARGET_DIRS) o[d] += row![d];
  }
  for (const w of ["current", "target"] as const) {
    into.tickets[w].checked += t.tickets[w].checked;
    into.tickets[w].noTicket += t.tickets[w].noTicket;
    into.tickets[w].warned += t.tickets[w].warned;
  }
  into.tickets.callPass += t.tickets.callPass;
  into.tickets.noDecision += t.tickets.noDecision;
  for (const [k, v] of Object.entries(t.tickets.noTicketBy)) into.tickets.noTicketBy[k] = (into.tickets.noTicketBy[k] ?? 0) + v;
  return into;
}
