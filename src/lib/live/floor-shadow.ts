// 미티 발언권 문 그림자 (docs/pipeline/target.md 5절, 9절 2행과 3행, 10절 S0, 15절).
// 지금 두뇌(brain/turns.ts, brain/speak.ts)가 스스로 꺼낸 후보를 지금 소리로 낼지, 손으로 낼지, 기다릴지, 낡아서 버릴지
// 정하는 자리마다 같은 순간의 회의 상태를 floor.ts 입력으로 옮겨 decideFloor를 옆에서 돌린다.
// 지금 값(CURRENT)으로 낸 답이 지금 코드가 막 하려는 것과 같은지, 목표 시작값(TARGET)이라면 무엇이 달라질지를 회의마다 센다.
// 동작은 지금 코드가 정한다. 그림자는 아무것도 바꾸지 않는다.
//
// 스위치 MEETY_FLOOR=off|shadow, 기본 off. "on"은 아직 없다 (S4).
// - off면 부르는 자리마다 FLOOR.mode 하나만 보고 지나간다. 인자도 만들지 않는다.
// - shadow에서도 두뇌 길을 기다리게 하지 않는다. await이 없고 약속을 만들지 않으며, 회의 객체와 후보를 고치지 않는다.
//   읽는 함수(frontReady, chan, quiet, cooldownFrom, canSpend, speakingAfter)는 모두 상태를 안 바꾼다. 난수와 actionId를 뽑지 않는다.
// - 그림자에서 난 오류는 표의 errors로만 센다. 두뇌로 던지지 않는다.
// - 표는 회의 객체를 열쇠로 한 WeakMap에 둔다 (Meeting에 칸을 더하지 않으니 되살리기, snapshot, 저장에 섞이지 않는다).
//   표의 크기는 정해져 있다. 자리, 역할, 결정의 가짓수가 닫혀 있고, 다른 판정 갈래와 후보별 표는 상한이 있다. 글은 담지 않는다.
// - MEETY_TRAIL=on이면 그림자 결정마다 사건 하나(kind "floor")를 기록에 덧붙인다.
//
// 일곱 역할(conflict, owner_gap, research, feedback, structure, quiet_member, suggest)이 모두 같은 함수를 지난다.
// 이 파일이 붙는 자리는 소리 슬롯(VOICE_COST가 있는 여섯 역할)과 부름 답, 바로 말하기다. 조용한 멤버 사설과 리서치 카드는
// team-roles.ts에서 바로 나가므로 이 파일의 자리에는 안 온다 (그 자리는 다른 일이 맡는다. 표에는 "안 옴"으로 남는다).
import type { RoleKind } from "./contract";
import { VOICE_COST, type Channel } from "./roles";
import { isBackchannel, isUnfinished } from "./rules";
import { CURRENT, TARGET, EMPTY_TALLY, RUNG, checkTicket, decideFloor, tallyTicket, ticketFor, type FloorAct, type FloorCode, type FloorDecision, type FloorForm, type FloorInput, type FloorState, type FloorTicket, type TicketTally } from "./floor";
import { TRAIL, append, isTrailRole } from "./trail";
import { TIMING, type Candidate, type Meeting } from "./brain/state";
import { chan, frontReady, quiet } from "./brain/speak";
import { canSpend, cooldownFrom } from "./brain/turns";
import { latestId, latestReal, latestRealId } from "./brain/memory";
import { speakingAfter } from "./brain/proactive";

// ── 스위치 ─────────────────────────────────────────────
export type FloorMode = "off" | "shadow";
export function floorModeOf(raw: string | undefined): FloorMode {
  return raw?.trim() === "shadow" ? "shadow" : "off";
}
export const FLOOR: { mode: FloorMode } = { mode: floorModeOf(process.env.MEETY_FLOOR) };

// 목표 시작값은 floor.ts의 TARGET 하나다. 15절(15-3 사설은 틈을 안 기다림, 15-7 ack은 부름 답이 아님과 1:1은 카드로,
// 15-8 몫 규칙은 참석자 셋 이상)은 모두 floor.ts가 지킨다. 여기서는 회의 상태를 그대로 옮기기만 한다

// ── 꼴 옮기기 (tests/live/floor/today.ts가 이것을 쓴다. 한 곳에만 둔다) ──
export function formOf(ch: Channel): FloorForm | null {
  return ch === "voice" ? "sound" : ch === "hand" ? "hand" : ch === "card" ? "card" : ch === "private" ? "private" : null;
}
// 소리 슬롯 후보(VOICE_COST가 있는 역할, 준비 중이거나 준비됨)는 turns.ts tryDeliver와 speakFront가 채널이 "hand"인지만 본다.
// 다이얼을 바꿔(applyDial) 채널이 카드나 꺼짐이 되어도 그 후보는 소리 후보로 남아 틈에 소리로 나가고 발언 수로 낡는다.
// 그래서 소리 슬롯 후보의 꼴은 "hand" 아니면 "sound"다. 이미 든 손은 손이고, 그 밖의 후보만 채널을 그대로 옮긴다
export function formFor(m: Meeting, c: Candidate): FloorForm | null {
  if (c.state === "raised") return "hand";
  const ch = chan(m, c.kind);
  if (VOICE_COST[c.kind] !== undefined) return ch === "hand" ? "hand" : "sound";
  return formOf(ch);
}

// 부름 답과 설정 대답 (역할이 아닌 말). 문이 막지 않는다 (target.md 4-1)
const isCallKind = (kind: string) => !isTrailRole(kind);

// ── 회의 상태를 문 입력으로 ───────────────────────────────
export interface FloorInputOver {
  path?: FloorInput["path"];
  form?: FloorForm; // 채널로 꼴을 못 정하는 말(부름 답)에 준다
  gap?: Meeting["lastGap"];
  lastSpeechAt?: number;
  front?: boolean;
  checkFailed?: boolean;
  now?: number;
  cut?: FloorInput["cut"];
  lowered?: FloorInput["lowered"];
}

const SHARE_WINDOW = TARGET.presentation?.shareWindowUtts ?? 10;
const BURST_WINDOW_MS = TARGET.burst?.windowMs ?? 120_000;
const WALK_MAX = 400; // 발언을 거슬러 볼 때의 상한 (회의가 길어도 결정 하나가 오래 걸리지 않게)
const who = (u: { speaker?: string; tempSpeaker?: string }) => u.speaker || u.tempSpeaker || "";

// 지금 화자가 이어 말한 시간 (발화 시각 t0, t1은 초). 맞장구와 미티 소리는 건너뛴다
function monologueMs(m: Meeting): number {
  let first: Meeting["utts"][number] | undefined;
  let last: Meeting["utts"][number] | undefined;
  for (let i = m.utts.length - 1, n = 0; i >= 0 && n < WALK_MAX; i--, n++) {
    const u = m.utts[i];
    if (u.echo || isBackchannel(u.text)) continue;
    if (!last) last = u;
    else if (who(u) !== who(last) || !who(u)) break;
    first = u;
  }
  return first && last ? Math.max(0, (last.t1 - first.t0) * 1000) : 0;
}

// 최근 진짜 말 SHARE_WINDOW개 가운데 가장 많이 말한 사람 몫. 창이 다 찼을 때만 잰다 (참석자 수 조건 15-8은 floor.ts가 본다)
function topShare(m: Meeting): number | undefined {
  const count = new Map<string, number>();
  let n = 0;
  for (let i = m.utts.length - 1, k = 0; i >= 0 && n < SHARE_WINDOW && k < WALK_MAX; i--, k++) {
    const u = m.utts[i];
    if (u.echo || isBackchannel(u.text)) continue;
    n++;
    const w = who(u);
    if (w) count.set(w, (count.get(w) ?? 0) + 1);
  }
  if (n < SHARE_WINDOW) return undefined;
  return Math.max(0, ...count.values()) / n;
}

// 마지막 부름 답 뒤 사람 발언 수. 답한 적 없으면 비운다.
// lastAnsweredUtt는 부름 답 길(answer.ts)만 올리고 설정 대답(ack)은 안 올린다. 그래서 15-7의 "ack은 부름 답이 아님"이 입력 정의와 맞는다.
// 1:1이면 카드로 내리는 것(15-7)은 floor.ts가 solo 칸을 보고 한다
function humanUttsSinceAnswer(m: Meeting): number | undefined {
  const at = m.lastAnsweredUtt ?? 0;
  if (!(at > 0)) return undefined;
  let n = 0;
  for (let i = m.utts.length - 1, k = 0; i >= 0 && k < WALK_MAX; i--, k++) {
    const u = m.utts[i];
    if (u.id <= at) break;
    if (!u.echo && !isBackchannel(u.text)) n++;
  }
  return n;
}

// 보인 것(역할의 소리, 손, 카드)의 때. 몰림 막이 창 안만 거슬러 본다
function recentVisible(m: Meeting, now: number): number[] {
  const out: number[] = [];
  const evs = m.events ?? [];
  for (let i = evs.length - 1; i >= 0; i--) {
    const e = evs[i];
    if (e.at <= now - BURST_WINDOW_MS) break;
    const ev = e.ev;
    if ((ev.type === "speak" && isTrailRole(ev.kind)) || ev.type === "hand_raise" || ev.type === "show") out.push(e.at);
  }
  return out;
}

// 지금 회의 상태를 decideFloor 입력으로 옮긴다. 채널로 꼴을 못 정하고 over.form도 없으면 null
export function floorInputOf(m: Meeting, c: Candidate, over: FloorInputOver = {}): FloorInput | null {
  const form = over.form ?? formFor(m, c);
  if (!form) return null;
  const now = over.now ?? Date.now();
  const last = latestReal(m);
  const slot = c.state === "ready" && VOICE_COST[c.kind] !== undefined;
  return {
    now,
    id: c.actionId,
    path: over.path ?? (isCallKind(c.kind) ? "call" : "self"),
    form,
    readyAt: c.t.ready,
    ...(c.state === "raised" ? { raisedAt: c.t.delivered ?? now } : {}),
    // 소리 슬롯에 줄 선 후보만 맨 앞인지 본다. 슬롯 밖(손을 막 들 새 후보, 이미 나간 말, 부름 답)은 맨 앞으로 친다
    front: over.front ?? (!slot || frontReady(m) === c),
    verified: c.verified,
    hold: c.hold,
    handOnly: !!c.handOnly,
    asked: !!c.asked,
    ...(over.checkFailed ? { checkFailed: true } : {}),
    ...(over.cut ? { cut: over.cut } : {}),
    ...(over.lowered ? { lowered: over.lowered } : {}),
    // speak.ts expireStale과 같은 셈 (미티 소리가 되돌아온 말도 센다)
    turnsSince: m.utts.filter((u) => u.id > c.uttId && !isBackchannel(u.text)).length,
    staleAfter: c.staleAfter,
    intensity: m.intensity,
    participation: m.participation,
    quiet: quiet(m),
    gap: over.gap !== undefined ? over.gap : m.lastGap,
    lastRealId: latestRealId(m),
    lastSpeechAt: over.lastSpeechAt ?? m.lastSpeechAt,
    lastUnfinished: !!last && isUnfinished(last.text),
    cooldownSince: cooldownFrom(m, c),
    teamBudgetOk: canSpend(m, c),
    // 아래는 CURRENT가 안 쓰는 칸이다 (TARGET만 본다). 지금 두뇌가 모르는 것(미티가 지금 소리를 내는지, 누가 남에게 물었는지,
    // 생각층의 뒤처짐, 안건 id 바뀜)은 비운다. 비운 칸의 규칙은 그림자에서 한 번도 안 걸린다
    partialOpen: speakingAfter(m, latestId(m)),
    ...(m.mode === "presentation" ? { phase: "presentation" } : {}),
    monologueMs: monologueMs(m),
    topShare: topShare(m),
    participants: m.participants?.length ?? 0,
    humanUttsSinceAnswer: humanUttsSinceAnswer(m),
    solo: !!m.solo,
    recentSounds: m.voiceLedger.map((x) => x.at),
    recentVisible: recentVisible(m, now),
  };
}

// ── 자리와 지금 코드의 결정 ─────────────────────────────────
export const FLOOR_SITES = ["tryDeliver", "speakFront", "afterVerify", "onGap", "expireStale", "applyDial", "keepConflictAsHand", "onBarge", "onRespond", "sayNow"] as const;
export type FloorSite = (typeof FLOOR_SITES)[number];
// 지금 코드가 막 하려는 것
//   sound     소리로 낸다 (deliver)
//   hand      손을 든다 (raise)
//   wait      준비된 채로 둔다
//   keep      이 자리에서는 아무것도 안 바꾼다 (expireStale이 안 버림, applyDial이 손을 안 듦)
//   drop      버린다 (낡음, 확인 실패, 끊김)
//   reverify  어긋남을 소리로 내기 전에 그 사이 말로 다시 확인한다 (문 밖의 확인. 소리로 가려는 결정으로 센다)
export type TodayAct = "sound" | "hand" | "wait" | "keep" | "drop" | "reverify";
// 자리마다 지금 코드가 고를 수 있는 갈래 (floorShadow.* 인자의 꼴과 같다)
export const FLOOR_BRANCHES = [
  "tryDeliver:hand",
  "tryDeliver:wait",
  "speakFront:sound",
  "speakFront:hand",
  "speakFront:wait",
  "speakFront:reverify",
  "afterVerify:sound",
  "afterVerify:wait",
  "afterVerify:drop",
  "onGap:wait",
  "expireStale:drop",
  "expireStale:keep",
  "applyDial:hand",
  "applyDial:keep",
  "keepConflictAsHand:hand",
  "onBarge:wait",
  "onBarge:drop",
  "onRespond:sound",
  "sayNow:sound:call",
  "sayNow:sound:direct",
] as const;
export type FloorBranch = (typeof FLOOR_BRANCHES)[number];
// 목표 시작값이 지금과 어느 쪽으로 다른가
//   same 같음, wait 지금은 내는데 기다리거나 저장 칸으로, lower 더 낮은 꼴로(소리 → 손, 카드), drop 지금은 안 버리는데 버림,
//   allow 지금은 안 내는데 냄(또는 더 높은 꼴로), keep 지금은 버리는데 안 버림
export const TARGET_DIRS = ["same", "wait", "lower", "drop", "allow", "keep"] as const;
export type TargetDir = (typeof TARGET_DIRS)[number];

export interface FloorShadowExample {
  site: FloorSite;
  role: string;
  today: TodayAct;
  current: { act: FloorAct; code: FloorCode; state: FloorState };
  target: { act: FloorAct; code: FloorCode };
  // 결정할 때의 상태 (글 없음)
  input: Record<string, number | boolean | string | null>;
}
interface LastDecision {
  site: FloorSite;
  cur: FloorTicket | null;
  tgt: FloorTicket | null;
}
export interface FloorShadowTable {
  decisions: number;
  errors: number; // 그림자 계산이 던진 수 (지금 코드는 그대로 간다)
  skipped: number; // 꼴을 못 정해 견주지 않은 수
  sites: Partial<Record<FloorSite, { agree: number; disagree: number }>>;
  // 자리의 갈래마다 지나간 수: "자리:지금 결정" (sayNow는 "sayNow:sound:call"과 "sayNow:sound:direct"). 열쇠는 FLOOR_BRANCHES 안에서만 생긴다
  branches: Partial<Record<FloorBranch, number>>;
  // 다른 판정 갈래: "자리|역할|지금>문 act/code[|respoken]" 마다 수와 첫 예 하나. 갈래 수에 상한이 있다
  classes: Record<string, { n: number; example: FloorShadowExample }>;
  classOverflow: number;
  // 역할마다 TARGET이 지금과 어느 쪽으로 다른가. 부름 답은 "call"
  target: Partial<Record<string, Record<TargetDir, number>>>;
  // 표 (target.md 5절): 스스로 낸 소리와 손마다 맞는 그림자 결정이 있었나. 세기만 한다
  tickets: {
    current: TicketTally;
    target: TicketTally;
    callPass: number; // 부름 답과 설정 대답의 소리 (문이 막지 않으니 통과로 센다)
    noDecision: number; // 그 후보에 그림자 결정이 하나도 없었음
    noTicketBy: Record<string, number>; // "설정:마지막 결정 자리:꼴" 마다 표 없음 수
  };
  last: Map<string, LastDecision>; // 후보마다 마지막 그림자 결정의 표 (상한이 있다)
}
export const FLOOR_CLASSES_MAX = 64;
export const FLOOR_LAST_MAX = 256;

const tables = new WeakMap<object, FloorShadowTable>();
export function floorShadowOf(owner: object): FloorShadowTable | undefined {
  return tables.get(owner);
}
function tableOf(owner: object): FloorShadowTable {
  let t = tables.get(owner);
  if (!t) {
    t = { decisions: 0, errors: 0, skipped: 0, sites: {}, branches: {}, classes: {}, classOverflow: 0, target: {}, tickets: { current: EMPTY_TALLY, target: EMPTY_TALLY, callPass: 0, noDecision: 0, noTicketBy: {} }, last: new Map() };
    tables.set(owner, t);
  }
  return t;
}
function noteError(owner: object) {
  try {
    tableOf(owner).errors++;
  } catch {
    /* 그림자는 두뇌로 안 던진다 */
  }
}

const OUT_ACTS: ReadonlySet<FloorAct> = new Set<FloorAct>(["pass", "sound", "hand", "card", "private"]);
// 지금 결정과 CURRENT 답이 같은가. 자리마다 그 자리가 정하는 것만 견준다
// (끊김 onBarge도 아래 일반 규칙을 따른다: 다시 말하려고 기다림은 wait, 버림은 drop과만 같다)
export function agrees(site: FloorSite, today: TodayAct, d: FloorDecision): boolean {
  // expireStale은 버릴지 말지만 정한다
  if (site === "expireStale") return (today === "drop") === (d.act === "drop");
  switch (today) {
    case "sound":
    case "reverify":
      return d.act === "sound" || d.act === "pass";
    case "hand":
      return d.act === "hand";
    case "wait":
    case "keep":
      return d.act === "wait";
    case "drop":
      return d.act === "drop";
  }
}

const outRung = (act: FloorAct, form: FloorForm): number | null => (act === "pass" ? RUNG[form] : OUT_ACTS.has(act) ? RUNG[act as FloorForm] : null);
export function targetDir(site: FloorSite, today: TodayAct, t: FloorDecision, todayForm: FloorForm): TargetDir {
  const tDrop = t.act === "drop";
  if (site === "expireStale") return tDrop === (today === "drop") ? "same" : tDrop ? "drop" : "keep";
  const tRung = outRung(t.act, todayForm);
  const nowRung = today === "sound" || today === "reverify" ? RUNG.sound : today === "hand" ? RUNG.hand : null;
  if (tDrop) return today === "drop" ? "same" : "drop";
  if (today === "drop") return tRung !== null ? "allow" : "keep";
  if (nowRung !== null && tRung === null) return "wait";
  if (nowRung === null && tRung !== null) return "allow";
  if (nowRung === null || tRung === null) return "same";
  return tRung > nowRung ? "lower" : tRung < nowRung ? "allow" : "same";
}

function compact(input: FloorInput, c: Candidate): FloorShadowExample["input"] {
  const g = input.gap;
  return {
    state: c.state,
    respoken: !!c.respoken,
    form: input.form,
    path: input.path ?? "self",
    front: input.front ?? true,
    verified: !!input.verified,
    hold: !!input.hold,
    handOnly: !!input.handOnly,
    asked: !!input.asked,
    raised: input.raisedAt !== undefined,
    quiet: input.quiet,
    intensity: input.intensity,
    participation: input.participation,
    gapBehind: g ? input.lastRealId - g.afterId : null, // 틈 뒤에 온 진짜 말 수 (0이면 마지막 말 뒤의 틈)
    gapMs: g ? g.ms : null,
    gapAgeMs: g ? input.now - g.at : null,
    speechAfterGap: g ? input.lastSpeechAt >= g.at : input.lastSpeechAt > 0,
    lastUnfinished: !!input.lastUnfinished,
    turnsSince: input.turnsSince ?? 0,
    staleAfter: input.staleAfter ?? null,
    cooldownAgoMs: input.cooldownSince ? input.now - input.cooldownSince : null, // 쿨다운을 센 적이 없으면 비움
    teamBudgetOk: input.teamBudgetOk !== false,
    partialOpen: !!input.partialOpen,
    solo: !!input.solo,
    participants: input.participants ?? null,
    cutPlayedMs: input.cut ? (input.cut.playedMs ?? null) : null,
    loweredAgoMs: input.lowered ? input.now - input.lowered.at : null,
  };
}

// 낮춰 다시 내는 후보의 처음 낸 때: 같은 발화의 어긋남 가운데 소리로 나간 가장 늦은 것. 못 찾으면 지금
function spokenAt(m: Meeting, c: Candidate): number {
  let at: number | undefined;
  for (const x of m.cands) if (x !== c && x.kind === c.kind && x.uttId === c.uttId && x.state === "spoken" && x.t.delivered !== undefined && (at === undefined || x.t.delivered > at)) at = x.t.delivered;
  return at ?? Date.now();
}

// 결정 하나를 견주고 센다. 던지지 않는다
// over를 함수로 주면 try 안에서 만든다 (회의나 후보 칸을 읽다 던져도 두뇌로 안 간다)
function observe(m: Meeting, c: Candidate, site: FloorSite, today: TodayAct, over: FloorInputOver | (() => FloorInputOver) = {}): void {
  try {
    const input = floorInputOf(m, c, typeof over === "function" ? over() : over);
    const t = tableOf(m);
    if (!input) {
      t.skipped++;
      return;
    }
    const cfg = TIMING.cooldownMs === CURRENT.cooldownMs ? CURRENT : { ...CURRENT, cooldownMs: TIMING.cooldownMs }; // 쿨다운은 환경 변수로 바뀐다. 지금 코드가 읽는 값과 같게
    const cur = decideFloor(input, cfg);
    const tgt = decideFloor(input, TARGET);
    const role = isTrailRole(c.kind) ? (c.kind as RoleKind) : "call";
    t.decisions++;
    const branch = (site === "sayNow" ? `sayNow:sound:${input.path === "call" ? "call" : "direct"}` : `${site}:${today}`) as FloorBranch;
    if ((FLOOR_BRANCHES as readonly string[]).includes(branch)) t.branches[branch] = (t.branches[branch] ?? 0) + 1;
    const s = (t.sites[site] ??= { agree: 0, disagree: 0 });
    if (agrees(site, today, cur)) s.agree++;
    else {
      s.disagree++;
      // 끊겨서 다시 말하는 후보(respeak)는 갈래를 따로 센다 (옛 발화 번호에 +2를 얹은 낡음 문턱이라 까닭이 다르다)
      const key = `${site}|${role}|${today}>${cur.act}/${cur.code}${c.respoken ? "|respoken" : ""}`;
      const k = t.classes[key];
      if (k) k.n++;
      else if (Object.keys(t.classes).length < FLOOR_CLASSES_MAX) t.classes[key] = { n: 1, example: { site, role, today, current: { act: cur.act, code: cur.code, state: cur.state }, target: { act: tgt.act, code: tgt.code }, input: compact(input, c) } };
      else t.classOverflow++;
    }
    const dir = targetDir(site, today, tgt, input.form);
    const row = (t.target[role] ??= { same: 0, wait: 0, lower: 0, drop: 0, allow: 0, keep: 0 });
    row[dir]++;
    // 표: 그 후보의 마지막 결정만 쥔다. 넘치면 가장 오래된 것부터 버린다
    const curTicket = ticketFor(cur, input);
    const tgtTicket = ticketFor(tgt, input);
    t.last.delete(c.actionId);
    t.last.set(c.actionId, { site, cur: curTicket, tgt: tgtTicket });
    if (t.last.size > FLOOR_LAST_MAX) t.last.delete(t.last.keys().next().value as string);
    if (TRAIL.on) append(m, input.now, { meetingId: typeof m.id === "string" ? m.id : undefined, kind: "floor", body: { site, role: c.kind, actionId: c.actionId, uttId: c.uttId, today, current: { act: cur.act, code: cur.code }, target: { act: tgt.act, code: tgt.code }, ticket: curTicket ? curTicket.act : null, targetTicket: tgtTicket ? tgtTicket.act : null } });
  } catch {
    noteError(m);
  }
}

// 스스로 낸 소리(deliver)와 손(raise)이 나가는 자리에서: 그 후보의 그림자 결정이 표를 줬는지 센다. 막지 않는다
function emitted(m: Meeting, c: Candidate, form: "sound" | "hand"): void {
  try {
    const t = tableOf(m);
    if (isCallKind(c.kind)) {
      t.tickets.callPass++;
      return;
    }
    const last = t.last.get(c.actionId);
    if (!last) t.tickets.noDecision++;
    const e = { candidateId: c.actionId, form };
    const cc = checkTicket(last?.cur, e);
    const tc = checkTicket(last?.tgt, e);
    t.tickets.current = tallyTicket(t.tickets.current, cc);
    t.tickets.target = tallyTicket(t.tickets.target, tc);
    const by = t.tickets.noTicketBy;
    if (!cc.ok) by[`current:${last?.site ?? "none"}:${form}`] = (by[`current:${last?.site ?? "none"}:${form}`] ?? 0) + 1;
    if (!tc.ok) by[`target:${last?.site ?? "none"}:${form}`] = (by[`target:${last?.site ?? "none"}:${form}`] ?? 0) + 1;
  } catch {
    noteError(m);
  }
}

// ── 자리마다 한 함수 ─────────────────────────────────────
// 부르는 쪽은 언제나 `if (FLOOR.mode === "shadow")` 안에서 부른다. 객체로 묶어 둔 것은 시험이 엿보게 하려는 것이다
export const floorShadow = {
  // turns.ts tryDeliver: 확인 기다림(wait), 손 채널이나 조용히나 묶음에서 나온 말(hand, 확인 전이면 wait), 아직 안 조용함(wait)
  tryDeliver(m: Meeting, c: Candidate, today: "hand" | "wait") {
    observe(m, c, "tryDeliver", today);
  },
  // turns.ts speakFront: 확인 기다림(wait), 손 채널이나 쿨다운이나 팀 상한(hand, 확인 전이면 wait), 소리(sound), 어긋남 다시 확인(reverify)
  speakFront(m: Meeting, c: Candidate, today: "sound" | "hand" | "wait" | "reverify") {
    observe(m, c, "speakFront", today);
  },
  // turns.ts speakFront의 다시 확인 뒤: 확인 실패(drop), 그 사이 또 누가 말함(wait), 소리(sound)
  afterVerify(m: Meeting, c: Candidate, today: "sound" | "wait" | "drop") {
    observe(m, c, "afterVerify", today, today === "drop" ? { checkFailed: true } : {});
  },
  // turns.ts onGap: 틈 뒤에 새 말이 있거나, 조용히거나, 틈이 짧아 말하지 않음 (틈이 열리면 speakFront가 정한다)
  onGap(m: Meeting, c: Candidate) {
    observe(m, c, "onGap", "wait");
  },
  // speak.ts expireStale: 발언 수로 낡아 버림(drop) 또는 그대로 둠(keep)
  expireStale(m: Meeting, c: Candidate, today: "drop" | "keep") {
    observe(m, c, "expireStale", today);
  },
  // turns.ts applyDial: 다이얼을 바꾼 뒤 조용히나 손 채널이면 준비된 말의 손을 듦(hand), 아니면 그대로(keep). 맨 앞이 아니어도 든다
  applyDial(m: Meeting, c: Candidate, today: "hand" | "keep") {
    observe(m, c, "applyDial", today);
  },
  // speak.ts keepConflictAsHand: "끼어들지 마" 뒤 방금 소리로 낸 어긋남을 새 후보로 손을 다시 듦.
  // 문에는 "이미 낸 것을 손으로 낮춤"(lowered)으로 넣는다. 처음 낸 때는 같은 발화의 소리로 낸 어긋남에서 찾는다
  keepConflictAsHand(m: Meeting, c: Candidate) {
    observe(m, c, "keepConflictAsHand", "hand", () => ({ form: "hand", lowered: { at: spokenAt(m, c) } }));
  },
  // turns.ts onBarge: 나가던 소리가 끊김. 다시 말할 수 있으면 다음 틈까지 기다림(wait), 아니면 버림(drop).
  // 문에는 "나가던 말이 끊김"(cut)으로 넣는다. 들린 길이(playedMs)와 남은 문장은 이 자리로 넘어오지 않는다(부르는 쪽 인자를 안 바꾸려고).
  // 그래서 그 두 칸은 지금 코드가 다시 말할 수 있다고 본 것(wait)에서 옮긴다. 이 자리에서 따로 견주는 것은 이미 다시 말한 것인가와
  // 소리 슬롯 후보인가뿐이다. 길이 규칙 자체는 floor.test.ts가 진짜 onBarge에 길이를 넣어 견준다
  onBarge(m: Meeting, c: Candidate, today: "wait" | "drop") {
    observe(m, c, "onBarge", today, () => ({ cut: today === "wait" ? { playedMs: 0, restLeft: true, respoken: !!c.respoken } : { restLeft: true, respoken: !!c.respoken } }));
  },
  // turns.ts onRespond: 화면에서 수락한 손을 소리로 (사람이 준 차례)
  onRespond(m: Meeting, c: Candidate) {
    observe(m, c, "onRespond", "sound", { path: "accepted" });
  },
  // speak.ts sayNow: 부름 답과 설정 대답(call), 여는 말과 1:1 먼저 꺼내기(direct)는 문 없이 바로 소리로
  sayNow(m: Meeting, c: Candidate) {
    observe(m, c, "sayNow", "sound", { path: isCallKind(c.kind) ? "call" : "direct", form: "sound" });
  },
  // speak.ts deliver(소리)와 raise(손)이 내보내는 자리
  emitted(m: Meeting, c: Candidate, form: "sound" | "hand") {
    emitted(m, c, form);
  },
};
