// 발언권 문 속성 시험의 임의 입력, 임의 설정, 임의 사건 줄.
import { CURRENT, TARGET, type FloorConfig, type FloorForm, type FloorInput } from "../../../src/lib/live/floor";
import type { Rng } from "./rng";

const FORMS: FloorForm[] = ["sound", "hand", "card", "private"];

// 칸 하나하나를 넓게 흔든 입력. over로 몇 칸을 고정한다
export function randomInput(r: Rng, over: Partial<FloorInput> = {}): FloorInput {
  const now = 1_000_000_000 + r.int(0, 3_600_000);
  const lastRealId = r.int(0, 30);
  const gap = r.chance(0.75)
    ? { afterId: Math.max(0, lastRealId + r.pick([1, 0, 0, 0, -1, -2])), ms: r.pick([300, 800, 1200, 1500]), at: now - r.pick([0, 50, 400, 2000, 5999, 6000, 12_000]) }
    : null;
  const lastSpeechAt = r.chance(0.5) ? 0 : gap && r.chance(0.6) ? gap.at + r.int(-500, 500) : now - r.int(0, 10_000);
  const form = r.pick(FORMS);
  const path = r.chance(0.85) ? "self" : r.pick(["call", "accepted", "direct"] as const);
  const times = (n: number, span: number) => Array.from({ length: r.int(0, n) }, () => now - r.int(0, span));
  return {
    now,
    id: `c${r.int(1, 1e6)}`,
    path,
    form,
    readyAt: r.chance(0.9) ? now - r.pick([0, 500, 5000, 29_999, 30_000, 60_000, 89_999, 90_000, 200_000]) : undefined,
    raisedAt: form === "hand" && r.chance(0.25) ? now - r.pick([0, 1000, 59_999, 60_000, 120_000]) : undefined,
    front: r.chance(0.9),
    verified: r.chance(0.7),
    hold: r.chance(0.2),
    handOnly: r.chance(0.1),
    asked: r.chance(0.1),
    roleOn: r.chance(0.95),
    checkFailed: r.chance(0.03),
    saidByHuman: r.chance(0.03),
    replaced: r.chance(0.03),
    judgeFailed: r.chance(0.03),
    turnsSince: r.int(0, 4),
    staleAfter: r.pick([undefined, 1, 2, 3, 99]),
    thinkLag: r.pick([undefined, 0, 1, 2, 3, 4, 5]),
    agendaChanged: r.chance(0.05),
    intensity: r.pick(["high", "mid", "low"] as const),
    participation: r.int(0, 10),
    quiet: r.chance(0.2),
    gap,
    lastRealId,
    lastSpeechAt,
    partialOpen: r.chance(0.3),
    lastUnfinished: r.chance(0.3),
    meetySpeaking: r.chance(0.2),
    handed: r.chance(0.2) ? { at: now - r.int(0, 8000), answered: r.chance(0.3) } : null,
    phase: r.pick([undefined, "discussion", "decision", "presentation", "procedure"]),
    monologueMs: r.pick([undefined, 0, 10_000, 39_999, 40_000, 90_000]),
    topShare: r.chance(0.5) ? r.next() : undefined,
    boundary: r.chance(0.2),
    humanUttsSinceAnswer: r.pick([undefined, 0, 1, 2, 3, 5]),
    solo: r.chance(0.15),
    participants: r.pick([undefined, 1, 2, 3, 4, 6]),
    // 이미 나간 것: 끊긴 소리와 낮춰 다시 내는 것 (드물게)
    cut: r.chance(0.06) ? { playedMs: r.pick([undefined, 0, 1999, 2000, 4999, 5000, 9000]), restLeft: r.chance(0.8), respoken: r.chance(0.2) } : undefined,
    lowered: r.chance(0.06) ? { at: now - r.pick([0, 5000, 14_999, 15_000, 40_000]) } : undefined,
    cooldownSince: r.chance(0.3) ? 0 : now - r.pick([0, 5000, 15_000, 19_999, 30_000, 120_000]),
    teamBudgetOk: r.chance(0.85),
    recentSounds: times(8, 40 * 60_000),
    recentVisible: times(5, 4 * 60_000),
    ...over,
  };
}

// 칸마다 CURRENT나 TARGET의 값을 골라 섞은 설정
export function randomConfig(r: Rng): FloorConfig {
  const keys = Object.keys(CURRENT) as (keyof FloorConfig)[];
  const out = { ...CURRENT, name: "mix" } as Record<keyof FloorConfig, unknown>;
  for (const k of keys) if (k !== "name") out[k] = r.chance(0.5) ? CURRENT[k] : TARGET[k];
  return out as unknown as FloorConfig;
}

// 사건 줄: 세상 상태를 사건 하나씩 바꾼다. 후보 칸은 시험이 따로 들고 간다
export type World = Omit<FloorInput, "form" | "id" | "readyAt" | "raisedAt" | "verified" | "hold" | "handOnly" | "asked" | "turnsSince" | "staleAfter" | "path">;
export type WorldEvent = "tick" | "speech_start" | "final" | "backchannel" | "gap" | "quiet_on" | "quiet_off" | "answer" | "handed" | "handed_reply" | "meety_on" | "meety_off" | "agenda" | "present_on" | "present_off" | "boundary";
const EVENTS: WorldEvent[] = ["tick", "tick", "speech_start", "final", "final", "backchannel", "gap", "gap", "gap", "quiet_on", "quiet_off", "answer", "handed", "handed_reply", "meety_on", "meety_off", "agenda", "present_on", "present_off", "boundary"];

export function startWorld(r: Rng): World {
  return {
    now: 2_000_000_000,
    intensity: r.pick(["high", "mid", "low"] as const),
    participation: r.int(0, 10),
    quiet: false,
    gap: null,
    lastRealId: 0,
    lastSpeechAt: 0,
    partialOpen: false,
    lastUnfinished: false,
    meetySpeaking: false,
    handed: null,
    phase: undefined,
    monologueMs: 0,
    topShare: 0,
    boundary: false,
    humanUttsSinceAnswer: undefined,
    cooldownSince: 0,
    teamBudgetOk: true,
    recentSounds: [],
    recentVisible: [],
    thinkLag: 0,
    agendaChanged: false,
  };
}

// 사건 하나를 적용한 새 세상 (앞 세상은 고치지 않는다). 후보에 닿는 것(새 발화 수)은 따로 돌려준다
export function step(r: Rng, w: World): { w: World; ev: WorldEvent; newTurn: boolean } {
  const ev = r.pick(EVENTS);
  const n: World = { ...w, boundary: false };
  let newTurn = false;
  switch (ev) {
    case "tick":
      n.now = w.now + r.pick([50, 300, 800, 2000, 7000, 31_000]);
      n.monologueMs = w.partialOpen ? (w.monologueMs ?? 0) + (n.now - w.now) : w.monologueMs;
      break;
    case "speech_start":
      n.now = w.now + r.int(1, 400);
      n.lastSpeechAt = n.now;
      n.partialOpen = true;
      break;
    case "final":
      n.now = w.now + r.int(100, 3000);
      n.lastRealId = w.lastRealId + 1;
      n.partialOpen = false;
      n.lastUnfinished = r.chance(0.3);
      n.thinkLag = (w.thinkLag ?? 0) + 1;
      n.humanUttsSinceAnswer = w.humanUttsSinceAnswer === undefined ? undefined : w.humanUttsSinceAnswer + 1;
      if (w.handed && r.chance(0.5)) n.handed = { ...w.handed, answered: true };
      newTurn = true;
      break;
    case "backchannel":
      // 맞장구는 진짜 말 번호를 안 올린다 (latestRealId)
      n.now = w.now + r.int(100, 800);
      n.partialOpen = false;
      break;
    case "gap":
      n.now = w.now + r.int(0, 100);
      n.gap = { afterId: w.lastRealId, ms: r.pick([300, 800, 1500]), at: n.now };
      n.lastSpeechAt = 0; // turns.ts onGap
      n.partialOpen = false;
      break;
    case "quiet_on":
      n.quiet = true;
      break;
    case "quiet_off":
      n.quiet = false;
      break;
    case "answer":
      n.humanUttsSinceAnswer = 0;
      break;
    case "handed":
      n.handed = { at: w.now, answered: false };
      break;
    case "handed_reply":
      n.handed = w.handed ? { ...w.handed, answered: true } : null;
      break;
    case "meety_on":
      n.meetySpeaking = true;
      break;
    case "meety_off":
      n.meetySpeaking = false;
      break;
    case "agenda":
      n.agendaChanged = true;
      n.boundary = true;
      break;
    case "present_on":
      n.phase = "presentation";
      break;
    case "present_off":
      n.phase = undefined;
      n.boundary = true;
      break;
    case "boundary":
      n.boundary = true;
      break;
  }
  return { w: n, ev, newTurn };
}
