// 지금 두뇌의 진짜 함수(turns.ts tryDeliver, onGap, speak.ts expireStale)를 손으로 만든 회의 위에서 돌려
// 무엇이 나갔는지(소리, 손, 아무것도 안 함) 본다. 같은 순간을 decideFloor 입력으로 옮겨 CURRENT 답과 견주려고 쓴다.
// 모델은 부르지 않는다. 어긋남 후보는 뒤에 진짜 말이 없게 만들어 다시 확인(runVerify)으로 가지 않게 한다.
import type { Intensity, RoleKind } from "../../../src/lib/live/contract";
import type { Utt } from "../../../src/lib/live/context";
import { profileOf, resolveBudget, resolveRoles, type Channel } from "../../../src/lib/live/roles";
import type { Candidate, Meeting } from "../../../src/lib/live/brain/state";
import { applyDial, onGap, tryDeliver } from "../../../src/lib/live/brain/turns";
import { chan, expireStale } from "../../../src/lib/live/brain/speak";
import { latestRealId } from "../../../src/lib/live/brain/memory";
import type { FloorInput } from "../../../src/lib/live/floor";
import { floorInputOf, formFor, formOf } from "../../../src/lib/live/floor-shadow";

export const NOW = 1_800_000_000_000;
export const FINISHED_TEXT = "발표는 금요일이에요.";
export const UNFINISHED_TEXT = "그래서 이번에는";
export const BACKCHANNEL_TEXT = "네네";

export interface TodayCase {
  participation: number;
  intensity?: Intensity; // 없으면 다이얼이 준 강도
  solo?: boolean;
  quietAsked?: boolean;
  kind: RoleKind;
  verified?: boolean;
  hold?: boolean;
  handOnly?: boolean;
  asked?: boolean;
  staleAfter?: number;
  texts: string[]; // 발화 글 (id는 1부터)
  candAt?: number; // 후보를 만든 발화 id (없으면 마지막 진짜 말)
  path: "ready" | "gap";
  // ready 길: 지금 m.lastGap (age는 몇 ms 전에 받았나), 틈 뒤 누가 말을 시작했나
  gap?: { afterId: number; ms: number; age: number } | null;
  speechAfterGap?: boolean;
  // gap 길: 지금 막 받은 틈
  gapEvent?: { afterId: number; ms: number };
  cooldownAgoMs?: number | null; // 쿨다운을 세는 때가 몇 ms 전인가
  budget?: { voicePer10Min: number; used: number } | null;
  dialAfter?: number; // 후보가 준비된 뒤 다이얼을 바꿈 (turns.ts applyDial)
}

export type TodayOutcome = "sound" | "hand" | "wait";

// 꼴 옮기기와 입력 옮기기는 src/lib/live/floor-shadow.ts 한 곳에 있다 (그림자 배선과 이 시험이 같은 것을 쓴다)
export { formFor, formOf };

const utt = (id: number, text: string): Utt => ({ id, t0: id, t1: id + 1, text, speaker: id % 2 ? "기헌" : "준영", receivedAt: NOW - 1000 });

export function fakeMeeting(tc: TodayCase): Meeting {
  const profile = profileOf(tc.participation);
  return {
    id: "floor-test",
    spaceId: "floor-space",
    title: "문 시험",
    ctx: { nodes: new Map(), facts: new Map(), text: "", searchFacts: false },
    utts: tc.texts.map((t, i) => utt(i + 1, t)),
    cands: [],
    shadow: new Set(),
    shadowLog: [],
    events: [],
    subs: new Set(),
    profile,
    participation: profile.participation,
    intensity: tc.intensity ?? profile.intensity,
    roles: resolveRoles(profile, undefined),
    solo: !!tc.solo,
    quietAsked: !!tc.quietAsked,
    lastGap: null,
    lastSpeechAt: 0,
    lastConflictAt: 0,
    budget: undefined,
    voiceLedger: [],
    spoken: [],
    flagged: new Set(),
    meetyActedAtUtt: -10,
    conflictsSpoken: 0,
    ended: false,
    lastPartial: new Map(),
    lastPartialAt: 0,
    webJobs: [],
    webHeld: [],
    webLog: [],
    answering: false,
    answerQ: [],
    batch: [],
    health: { state: "ok", fails: 0, pausedUntil: 0, budgetHit: false, skipped: 0 },
    participants: ["기헌", "준영", "민지"],
    openingIds: new Set(),
    templates: new Map(),
    errors: [],
    stats: [],
    busy: 0,
  } as unknown as Meeting;
}

function candidate(tc: TodayCase, uttId: number): Candidate {
  return {
    actionId: "cand-under-test",
    kind: tc.kind,
    uttId,
    state: "ready",
    said: "",
    against: "",
    nodeIds: [],
    factIds: [],
    sentences: ["확인해 볼 게 하나 있어요."],
    evidence: [],
    verified: !!tc.verified,
    hold: !!tc.hold,
    handOnly: tc.handOnly,
    asked: tc.asked,
    queued: false,
    staleAfter: tc.staleAfter,
    t: { final: NOW - 1000, ready: NOW - 500 },
  };
}

// 회의와 후보를 차리고 쿨다운과 팀 상한까지 넣는다 (아직 아무것도 돌리지 않음)
export function setUp(tc: TodayCase): { m: Meeting; c: Candidate } {
  const m = fakeMeeting(tc);
  const c = candidate(tc, tc.candAt ?? latestRealId(m));
  m.cands.push(c);
  if (tc.cooldownAgoMs !== undefined && tc.cooldownAgoMs !== null) {
    // 어긋남은 어긋남을 말한 때부터, 다른 역할은 lastConflictAt부터 (turns.ts cooldownFrom)
    if (tc.kind === "conflict") m.cands.push({ ...candidate(tc, 0), actionId: "spoken-before", state: "spoken", t: { final: 0, delivered: NOW - tc.cooldownAgoMs } });
    else m.lastConflictAt = NOW - tc.cooldownAgoMs;
  }
  if (tc.budget) {
    m.budget = resolveBudget({ voicePer10Min: tc.budget.voicePer10Min, maxSentences: 6 });
    if (tc.budget.used > 0) m.voiceLedger.push({ at: NOW - 1000, cost: tc.budget.used, kind: "suggest" });
  }
  if (tc.dialAfter !== undefined) applyDial(m, tc.dialAfter);
  return { m, c };
}

// 지금 회의 상태를 decideFloor 입력으로 옮긴다. 옮김은 floor-shadow.ts floorInputOf 하나다 (MEETY_FLOOR=shadow 배선이 쓰는 것과 같다).
// 여기서는 틈과 말 시작 때만 시험이 정해 준다
export function inputFrom(m: Meeting, c: Candidate, gap: Meeting["lastGap"], lastSpeechAt: number): FloorInput {
  const input = floorInputOf(m, c, { gap, lastSpeechAt });
  if (!input) throw new Error(`채널이 꺼진 후보는 견주지 않는다: ${c.kind}`);
  return input;
}

// 지금 두뇌를 돌리고 무엇이 나갔는지 본다. 시계는 부르는 쪽이 NOW로 멈춰 둔다
export function runToday(tc: TodayCase): { outcome: TodayOutcome; input: FloorInput; channel: Channel } {
  const { m, c } = setUp(tc);
  const channel = chan(m, c.kind);
  let input: FloorInput;
  if (tc.path === "ready") {
    // 대사가 준비된 순간 (conflict.ts markReady → tryDeliver)
    m.lastGap = tc.gap ? { afterId: tc.gap.afterId, ms: tc.gap.ms, at: NOW - tc.gap.age } : null;
    m.lastSpeechAt = tc.speechAfterGap && m.lastGap ? m.lastGap.at + 1 : 0;
    input = inputFrom(m, c, m.lastGap, m.lastSpeechAt);
    tryDeliver(m);
  } else {
    // 틈이 오기 전에 준비됐고(그때 tryDeliver), 그 뒤 틈이 옴 (onGap). 문은 틈을 받은 순간의 상태로 본다
    const g = tc.gapEvent!;
    input = inputFrom(m, c, { afterId: g.afterId, ms: g.ms, at: NOW }, 0);
    tryDeliver(m);
    onGap(m, g.afterId, g.ms);
  }
  if (c.state === "delivering") throw new Error("다시 확인으로 갔다 — 견줄 수 없는 경우를 만들었다");
  const mine = m.events.map((e) => e.ev).filter((ev) => "actionId" in ev && ev.actionId === c.actionId);
  const outcome: TodayOutcome = mine.some((ev) => ev.type === "speak") ? "sound" : mine.some((ev) => ev.type === "hand_raise") ? "hand" : "wait";
  return { outcome, input, channel };
}

// 발언 수 낡음: 진짜 expireStale로 버려지나
export function runExpire(tc: TodayCase): { cancelled: boolean; input: FloorInput } {
  const { m, c } = setUp(tc);
  const input = inputFrom(m, c, null, 0);
  expireStale(m);
  return { cancelled: c.state === "cancelled", input };
}
