// 재생 평가 공용: 대본을 음성 서버처럼 흘려 넣고(드라이버는 같은 프로세스 또는 HTTP), 미티 행동을 [미티 기대]와 견준다.
// 타이밍은 S2 음성 서버를 흉내 낸다: 사람이 말을 마치면(E) gap 300은 E+0.6초, gap 800은 E+0.82초, final은 E+0.9초, gap 1500은 E+1.8초.
// 즉 gap이 같은 번호의 final보다 먼저 온다.
// 채점은 역할마다 네 갈래로 센다 (docs/pipeline/contracts/eval-format.md): 맞게 나섬, 놓침, 헛나섬, 바르게 참음, 그리고 기대 밖.
// 대본 목록(tests/live/manifest.json) 읽기와 eval:live --json 꼴 만들기도 여기 있다 (모델을 안 부르는 부분이라 시험이 직접 부른다).
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs, { appendFileSync } from "node:fs";
import path from "node:path";
import type { EndMeetingRes, Intensity } from "../src/lib/live/contract";
import { speechSec, type Expect, type Line, type Scenario } from "../src/lib/live/scenario";
import type { OutEvent } from "../src/lib/live/meeting";

export interface Got {
  at: number;
  ev: OutEvent;
}

export interface CandSnap {
  actionId: string;
  kind: string;
  uttId: number;
  state: string;
  said: string;
  note?: string;
  sentences: string[];
  t: { final: number; detect?: number; ready?: number; delivered?: number; via?: string; template?: boolean; verifyMs?: number; verifyOk?: boolean; lateNo?: boolean };
}

export interface Snap {
  busy: number;
  cost: number;
  templates: number;
  templateStats: { targets: number; cached: number; made: number; ms: number; cost: number } | null;
  health?: { state: string; skipped: number };
  sessionId: string | null;
  cands: CandSnap[];
  byRole: Record<string, { n: number; avgMs: number; avgFirstMs: number; maxMs: number; hedged: number; cost: number; cacheRead: number; input: number }>;
  tokenLog: { uttId: number; fixed: number; summary: number; recent: number }[];
  planLog?: { uttId: number; trigger: string; tag: string; text: string | null; note?: string }[];
  partialLog?: { uttId: number; stable: number; reason: string }[];
  soloLog?: { uttId: number; reply: string | null }[];
  stats: SnapStat[];
  decideStats?: SnapStat[]; // 앞단 결정 호출 (byRole에는 decide로 들어 있다)
  errors: string[];
}

// 두뇌가 남긴 모델 호출 한 건. route는 라우팅 줄, meety는 그 호출이 어느 미티 역할 몫인지 (두뇌가 달아 주면 있다)
export interface SnapStat {
  role: string;
  route?: string;
  meety?: string;
  model: string;
  ms: number;
  firstTokenMs?: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
  hedged?: boolean;
  modelId?: string;
  fallback?: { from: string; kind: string }; // 예비 모델로 넘어갔으면 원래 모델과 까닭 (src/lib/live/llm.ts CallStat)
  abandoned?: { modelId: string; estCostUsd: number }[]; // 헤지에서 져서 끊은 것
}

export interface Driver {
  start(sc: Scenario, docIds: string[]): Promise<void>;
  templatesReady(): Promise<void>;
  utter(u: { id: number; t0: number; t1: number; text: string; speaker?: string }): Promise<void>;
  gap(afterId: number, ms: 300 | 800 | 1500): Promise<void>;
  partial?(id: number, text: string, stable: number): Promise<void>;
  speech(): Promise<void>;
  end(): Promise<EndMeetingRes>;
  snapshot(): Promise<Snap>;
  events: Got[];
  close(): void;
}

export interface RunOpts {
  speed: number; // 사람 말 길이만 빠르게 (모델 지연은 그대로)
  patience: number; // 미티가 판단 중이면 사람이 최대 이만큼 더 기다려 줌(ms)
  pauseMs: number; // 사람과 사람 사이 기본 침묵 (말 끝 기준)
  fast?: boolean; // 긴 대화: 말 길이를 안 기다리고, 판단이 끝나면 바로 다음 줄
  real?: boolean; // 줄마다 t0·t1(초)이 있으면 그 시각대로 흘린다: 사람은 미티를 안 기다리고, gap은 다음 말까지 빈 만큼만
  voice?: VoiceEv[]; // 음성 서버가 실제로 낸 이벤트(recv초)를 그 시각대로 흘린다 — partial·gap·final (화면이 두뇌로 넘기는 것만)
  soniox?: boolean; // voice 재생에 Soniox 흉내 partial (0.25초마다, 안정 글자 0.3초 늦게)
  partials?: boolean; // real일 때 말하는 중 0.83초마다 받아쓰기 중간 결과(말의 앞부분)를 흘린다 (partial 선판단 채점)
  loose?: boolean; // 참여도 다이얼을 바꿔 채점할 때: 채널(소리·손들기)은 다이얼이 정하니 같은 역할이면 맞힘, 카드는 몇 줄 늦어도 맞힘 (묶음 판단)
  holdRoles?: string[]; // 참을 때 대본의 역할 (대본 목록의 polarity가 hold). 그 역할의 hold 줄이 없으면 대본 전체를 hold 한 칸으로 본다
  rolesOn?: string[]; // 이 판에서 켠 역할 (대본에 적힌 역할만 켜고 돌릴 때). 꺼 둔 역할은 나설 수가 없으니 그 역할의 참을 칸은 세지 않는다. 없으면 전부 센다 (역할을 다 켜고 돌릴 때)
}

export type VoiceEv =
  | { type: "partial"; id: number; text: string; stable?: number; recv: number }
  | { type: "gap"; after_id: number; ms: number; recv: number }
  | { type: "final"; id: number; t0: number; t1: number; text: string; recv: number }
  | { type: "speech_end"; id: number; recv: number }
  | { type: string; recv: number };

// 실제 음성 재생에서 말 끝·final부터 미티 행동까지 (어긋남만)
export interface VoiceTiming {
  uttId: number;
  speechEnd?: number; // 이 아래 모두 회의 시작 기준 ms
  final: number;
  draft?: number;
  queued?: number;
  act?: number;
  actType?: string;
  reused: boolean;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, Math.max(0, ms)));

export interface Row {
  line: number;
  expect: Expect;
  got?: Got;
  ok: boolean;
  note?: string;
  // 일곱 역할의 꺼낼 칸에서 역할은 맞고 꼴(소리, 손 들기, 카드, 사설)만 다르게 나왔으면 false. 맞힘은 역할로 세고 꼴은 따로 적는다 (계약 2절)
  formOk?: boolean;
}

// 참을 칸 하나 (역할마다 따로). ok면 바르게 참음, 아니면 헛나섬(got은 그 칸에서 처음 나선 것)
export interface HoldRow {
  line: number;
  to: number; // 이 줄까지 (대본 끝을 넘지 않는다)
  role: string;
  ok: boolean;
  got?: Got;
  raw: string;
  whole?: boolean; // hold 줄이 없는 옛 참을 때 대본: 대본 전체가 한 칸
}

// 나서도 되는 칸. got이 있으면 그 자리에서 나섰다 (맞힘에도 헛나섬에도 안 센다)
export interface MaybeRow {
  line: number;
  expect: Expect;
  got?: Got;
}

// 기대에 안 걸린 행동. held면 참을 칸 안에서 나선 것(헛나섬), 아니면 기대 밖
export interface Extra {
  line: number;
  got: Got;
  kind?: string;
  offense: boolean;
  held?: boolean;
}

export const ROLE_COLS = ["conflict", "owner_gap", "research", "feedback", "structure", "quiet_member", "suggest"] as const;
export type RoleCol = (typeof ROLE_COLS)[number];
// 네 갈래와 기대 밖 (계약 2절)
export interface Four {
  hit: number; // 맞게 나섬
  miss: number; // 놓침
  correct: number; // 바르게 참음
  false: number; // 헛나섬
  stray: number; // 기대 밖
}
export const zeroFour = (): Four => ({ hit: 0, miss: 0, correct: 0, false: 0, stray: 0 });
export const fourByRole = (): Record<RoleCol, Four> => Object.fromEntries(ROLE_COLS.map((r) => [r, zeroFour()])) as Record<RoleCol, Four>;
// 역할 일곱 가운데 하나인가 (open_item은 owner_gap의 옛 이름)
export function asRole(kind?: string | null): RoleCol | undefined {
  const k = kind === "open_item" ? "owner_gap" : kind;
  return (ROLE_COLS as readonly string[]).includes(k ?? "") ? (k as RoleCol) : undefined;
}

export interface RunResult {
  rows: Row[]; // 꺼낼 기대 줄만 (예전 그대로)
  extras: Extra[]; // 기대에 안 걸린 행동 전부 (헛나섬 + 기대 밖)
  holds: HoldRow[];
  maybes: MaybeRow[];
  strays: Extra[]; // 기대 밖만. 역할의 나섬은 행동(actionId) 하나에 한 줄
  four: Record<RoleCol, Four>;
  timeline: string[];
  snap: Snap;
  end: EndMeetingRes;
  checklistOk?: boolean;
  lineSentAt: number[];
  speaks: number; // 말로 끼어든 수(conflict)
  drafts: { thinking: number; dropped: number; leadMs: number[] }; // partial 선판단: 띄운 수·거둔 수·final보다 앞선 시간
  voice?: VoiceTiming[];
  events?: Got[];
  speechEndAt?: Map<number, number>; // 실제 음성 재생: 말 끝(speech_end)을 받은 때
  startedAt?: number; // 판을 시작한 때 (Date.now, 회의를 열기 전). 채점이 적어 주면 호출 기록(callLog)의 시작 시각 바탕이 된다 (H33)
}

export function describeEv(ev: OutEvent): string {
  switch (ev.type) {
    case "speak":
      return `🗣 speak ${ev.kind}: ${ev.text}`;
    case "hand_raise":
      return `✋ hand_raise ${ev.kind}: ${ev.preview}`;
    case "queued":
      return `… queued ${ev.kind}: ${ev.preview}`;
    case "change_card":
      return `🃏 change_card: ${ev.title}${ev.from ? ` (${ev.from} → ${ev.to})` : ` → ${ev.to}`}`;
    case "settings":
      return `⚙ settings ${ev.intensity}${ev.pendingConfirm ? ` (확인 대기: ${ev.pendingConfirm})` : ""} by ${ev.by}`;
    case "cancel":
      return `✖ cancel ${ev.reason}${ev.note ? ` — ${ev.note}` : ""}`;
    case "checklist":
      return `☑ checklist ${ev.items.length}개${ev.final ? " (끝)" : " (중간)"}`;
    case "status":
      return `⚠ status ${ev.state}${ev.reason ? ` (${ev.reason})` : ""}: ${ev.message}`;
    case "show":
      return `🗂 show ${ev.canvas.kind}: ${ev.canvas.kind === "text" ? `${ev.canvas.title} — ${ev.canvas.lines.join(" / ")}` : ev.canvas.kind === "compare" ? `${ev.canvas.title} — ${ev.canvas.aLabel}: ${ev.canvas.rows.map((r) => r.a).join(", ")} | ${ev.canvas.bLabel}: ${ev.canvas.rows.map((r) => r.b).join(", ")}` : ""}`;
    case "private":
      return `🔒 private ${ev.kind} → ${ev.to}: ${ev.text}`;
    case "draft":
      return `💭 draft ${ev.state} #${ev.uttId}${ev.why ? `: ${ev.why}` : ""}`;
    case "budget":
      return `💰 budget ${ev.used}/${ev.limit} (${ev.windowMin}분)`;
    case "prepare":
      return ev.actionId === "templates" ? `📝 미리 만든 말 ${ev.sentences.length}개` : `· prepare ${ev.sentences.join(" ")}`;
    default:
      return ev.type;
  }
}

export async function runScenario(sc: Scenario, d: Driver, docIds: string[], o: RunOpts): Promise<RunResult> {
  await d.start(sc, docIds);
  await d.templatesReady();
  const t0 = Date.now();
  const sentAt: number[] = [];
  let clock = 0;
  if (o.voice) return runVoice(sc, d, docIds, o);
  if (o.real) return runReal(sc, d, docIds, o);
  // 첫 말 전 침묵: 미티가 회의를 여는지 본다 (여는 말은 첫 줄 것으로 셈)
  if (sc.leadPauseMs && !o.fast) {
    await sleep(sc.leadPauseMs);
    for (let k = 0; k < 100 && (await d.snapshot()).busy > 0; k++) await sleep(50);
  }
  for (let i = 0; i < sc.lines.length; i++) {
    const l = sc.lines[i];
    const id = i + 1;
    const dur = speechSec(l.text);
    const speaker = l.speaker === "?" ? undefined : l.speaker;
    await d.speech();
    if (!o.fast) await sleep((dur * 1000) / o.speed);
    const E = Date.now();
    const seen = d.events.length;
    // 음성 서버 순서: gap 300 → gap 800 → final → gap 1500
    const at = (ms: number) => sleep(E + (o.fast ? ms / 10 : ms) - Date.now());
    await at(600);
    await d.gap(id, 300);
    await at(820);
    await d.gap(id, 800);
    await at(900);
    sentAt[i] = Date.now(); // utter 안에서 바로 나오는 이벤트(설정·대답)도 이 줄 것으로 보이게 먼저 적는다
    await d.utter({ id, t0: clock, t1: clock + dur, text: l.text, speaker });
    clock += dur;
    let sent1500 = false;
    // 다음 사람은 말 끝에서 pauseMs 뒤에 말을 시작한다. 미티가 판단 중이면 patience까지 기다려 준다.
    for (;;) {
      const el = Date.now() - E;
      if (!sent1500 && el >= (o.fast ? 180 : 1800)) {
        sent1500 = true;
        await d.gap(id, 1500);
      }
      const snapBusy = (await d.snapshot()).busy > 0;
      if (o.fast ? !snapBusy && sent1500 : el >= o.pauseMs && (!snapBusy || el >= o.patience)) break;
      await sleep(o.fast ? 20 : 50);
    }
    // 대본의 "(침묵 N초)": 진짜 시간으로 아무도 말 안 한다 (먼저 꺼내기는 실제 침묵 시간을 본다). 그 뒤 미티가 생각 중이면 끝날 때까지
    if (l.pauseAfterMs && !o.fast) {
      // 실제 음성 서버는 1.5초 넘게 조용하면 gap 1500을 늘 낸다. 위 반복은 미티가 바쁠 때만 1.8초까지 기다려서,
      // 미티가 한가하면(11/10: 맞장구엔 watch를 안 부름) 침묵 줄에서도 gap 1500이 안 가 먼저 꺼내기를 못 봤다
      if (!sent1500) {
        await sleep(E + 1800 - Date.now());
        sent1500 = true;
        await d.gap(id, 1500);
      }
      await sleep(l.pauseAfterMs); // 침묵 길이는 예전 채점과 같게 (위 반복이 끝난 뒤부터 N초)
      for (let k = 0; k < 100 && (await d.snapshot()).busy > 0; k++) await sleep(50);
    }
    // 미티가 말했으면 그 말이 끝날 때까지 듣는다
    if (!o.fast) for (const g of d.events.slice(seen)) if (g.ev.type === "speak") await sleep((g.ev.sentences.join("").length * 160) / o.speed);
    clock += (Date.now() - E) / 1000;
  }
  const end = await d.end();
  await sleep(200);
  const snap = await d.snapshot();
  dumpSnap(sc, snap);
  d.close();
  return score(sc, d.events, snap, end, sentAt, t0, o);
}

// 실제 시각대로: 음성 서버처럼 말 끝(t1)에서 gap 300(+0.6초)·800(+0.82초)·final(+0.9초)·1500(+1.8초)을 내되,
// 다음 사람이 그 전에 말을 시작하면 그 gap은 안 낸다. 받아쓰기 단어 시각은 VAD보다 늦게 끝나는 편이라
// 단어 사이가 0.5초 넘게 비면 gap 800까지는 나왔다고 본다(실제 E2E에서 0.56초 사이에 말함).
// 화면은 speech_start를 두뇌로 안 넘기므로 여기서도 안 부른다.
async function runReal(sc: Scenario, d: Driver, docIds: string[], o: RunOpts): Promise<RunResult> {
  await d.start(sc, docIds);
  await d.templatesReady();
  const lines = sc.lines as (Line & { t0: number; t1: number })[];
  const base = lines[0].t0;
  const t0 = Date.now();
  const at = (sec: number) => sleep(t0 + (sec - base) * 1000 - Date.now());
  const sentAt: number[] = [];
  const evs: { sec: number; run: () => Promise<void> }[] = [];
  lines.forEach((l, i) => {
    const id = i + 1;
    const silence = (lines[i + 1]?.t0 ?? l.t1 + 5) - l.t1;
    if (silence >= 0.3) evs.push({ sec: l.t1 + 0.6, run: () => d.gap(id, 300) });
    if (silence >= 0.5) evs.push({ sec: l.t1 + 0.82, run: () => d.gap(id, 800) });
    // 받아쓰기 중간 결과: 음성 서버처럼 말 시작 0.7초 뒤부터 0.83초마다, 그때까지 말한 만큼(글자 수 비례, S2 측정 간격)
    // stable은 음성 서버처럼 바로 앞 partial과 같은 앞 글자 수(여기선 앞부분만 자라니 앞 partial 길이)
    if (o.partials) for (let s = l.t0 + 0.7, prev = 0; s < l.t1 + 0.9; s += 0.83) {
      const text = l.text.slice(0, Math.round((l.text.length * (s - l.t0)) / Math.max(0.1, l.t1 - l.t0)));
      const stable = prev;
      prev = text.length;
      evs.push({ sec: s, run: async () => void d.partial?.(id, text, stable) });
    }
    evs.push({
      sec: l.t1 + 0.9,
      run: async () => {
        sentAt[i] = Date.now();
        await d.utter({ id, t0: l.t0, t1: l.t1, text: l.text });
      },
    });
    if (silence >= 1.5) evs.push({ sec: l.t1 + 1.8, run: () => d.gap(id, 1500) });
  });
  evs.sort((a, b) => a.sec - b.sec);
  for (const e of evs) {
    await at(e.sec);
    await e.run();
  }
  for (let k = 0; k < 200 && (await d.snapshot()).busy > 0; k++) await sleep(50);
  const end = await d.end();
  await sleep(200);
  const snap = await d.snapshot();
  dumpSnap(sc, snap);
  d.close();
  return score(sc, d.events, snap, end, sentAt, t0, o);
}

// REPLAY_DUMP=파일이면 판마다 두뇌 판단 기록(먼저 꺼내기·후보 상태)을 한 줄씩 덧붙인다 — 왜 말 안 했는지 볼 때
function dumpSnap(sc: Scenario, snap: Snap) {
  const file = process.env.REPLAY_DUMP;
  if (!file) return;
  const cands = snap.cands.map((c) => ({ kind: c.kind, uttId: c.uttId, state: c.state, note: c.note, said: c.sentences.join(" ").slice(0, 80) }));
  appendFileSync(file, `${JSON.stringify({ title: sc.title, planLog: snap.planLog ?? [], cands })}\n`);
}

const SONIOX_EVERY = 0.25;
const SONIOX_LAG = 0.3;
function withSonioxPartials(evs: VoiceEv[]): VoiceEv[] {
  const out = evs.filter((e) => e.type !== "partial");
  for (const f of evs) {
    if (f.type !== "final" || !("t1" in f)) continue;
    const start = (evs.find((e) => e.type === "speech_start" && "id" in e && e.id === f.id)?.recv ?? f.recv - (f.t1 - f.t0) - 0.7) + 0.1;
    const end = f.recv - 0.35; // 말 끝 무렵
    const dur = Math.max(0.3, end - start);
    for (let t = start + SONIOX_EVERY; t < f.recv; t += SONIOX_EVERY) {
      const said = Math.min(1, (t - start) / dur);
      const sure = Math.max(0, Math.min(1, (t - SONIOX_LAG - start) / dur));
      out.push({ type: "partial", id: f.id, text: f.text.slice(0, Math.round(f.text.length * said)), stable: Math.round(f.text.length * sure), recv: t });
    }
  }
  return out.sort((a, b) => a.recv - b.recv);
}

// 실제 음성 서버 이벤트를 받은 시각(recv)대로: 화면처럼 partial·gap·final만 두뇌로 (speech_start·tick은 안 넘김)
async function runVoice(sc: Scenario, d: Driver, docIds: string[], o: RunOpts): Promise<RunResult> {
  await d.start(sc, docIds);
  await d.templatesReady();
  // --soniox: 실시간 받아쓰기(Soniox)를 흉내 — 음성 서버 partial 대신 0.25초마다, 말한 만큼에서 0.3초 늦은 데까지 안정(stable)
  const evs = o.soniox ? withSonioxPartials(o.voice!) : o.voice!;
  const t0 = Date.now();
  const sentAt: number[] = [];
  const endAt = new Map<number, number>();
  for (const e of evs) {
    await sleep(t0 + e.recv * 1000 - Date.now());
    if (e.type === "partial" && "text" in e && "id" in e && o.partials) void d.partial?.(e.id, e.text, (e as { stable?: number }).stable ?? 0);
    else if (e.type === "gap" && "after_id" in e && (e.ms === 300 || e.ms === 800 || e.ms === 1500)) await d.gap(e.after_id, e.ms);
    else if (e.type === "speech_end" && "id" in e) endAt.set(e.id, Date.now());
    else if (e.type === "final" && "t1" in e) {
      sentAt[e.id - 1] = Date.now();
      await d.utter({ id: e.id, t0: e.t0, t1: e.t1, text: e.text });
    }
  }
  for (let k = 0; k < 200 && (await d.snapshot()).busy > 0; k++) await sleep(50);
  const end = await d.end();
  await sleep(200);
  const snap = await d.snapshot();
  dumpSnap(sc, snap);
  d.close();
  const r = score(sc, d.events, snap, end, sentAt, t0, o);
  r.speechEndAt = endAt;
  const at = (pred: (g: Got) => boolean) => d.events.find(pred)?.at;
  r.voice = snap.cands
    .filter((c) => c.kind === "conflict")
    .map((c) => {
      const act = d.events.find((g) => (g.ev.type === "speak" || g.ev.type === "hand_raise") && "actionId" in g.ev && g.ev.actionId === c.actionId);
      const reused = (snap.partialLog ?? []).some((x) => x.uttId === c.uttId && x.reason === "final에 이어씀");
      return {
        uttId: c.uttId,
        speechEnd: endAt.get(c.uttId) !== undefined ? endAt.get(c.uttId)! - t0 : undefined,
        final: sentAt[c.uttId - 1] - t0,
        draft: ((x) => (x === undefined ? undefined : x - t0))(at((g) => g.ev.type === "draft" && g.ev.uttId === c.uttId && g.ev.state === "thinking")),
        queued: ((x) => (x === undefined ? undefined : x - t0))(at((g) => g.ev.type === "queued" && g.ev.actionId === c.actionId)),
        act: act ? act.at - t0 : undefined,
        actType: act?.ev.type,
        reused,
      };
    });
  return r;
}

// 나섬: 역할이 사람 앞에 무언가 내놓는 것 (소리, 손 들기, 카드, 사설)
const STEP_OUT = new Set(["speak", "hand_raise", "show", "private"]);

// 미티 행동을 대본의 기대와 견준다. 차례: 꺼낼 기대 → maybe → hold 칸 → 나머지는 기대 밖 (scripts/measure/roles.ts scoreSlots와 같은 뜻)
export function score(sc: Scenario, got: Got[], snap: Snap, end: EndMeetingRes, sentAt: number[], t0: number, opts: { loose?: boolean; holdRoles?: string[]; rolesOn?: string[] } = {}): RunResult {
  const loose = !!opts.loose;
  // 꺼 둔 역할의 참을 칸은 칸으로 안 친다 (나설 수가 없는 역할이 "바르게 참음"으로 쌓이지 않게)
  const on = opts.rolesOn ? new Set(opts.rolesOn.map((k) => asRole(k))) : null;
  const canHold = (role: RoleCol | undefined): role is RoleCol => !!role && (!on || on.has(role));
  // 어느 줄에 대한 행동인지: speak·hand_raise는 후보가 기억하는 발화 번호, 나머지는 시간
  const lineOf = (g: Got): number => {
    const actionId = "actionId" in g.ev ? g.ev.actionId : undefined;
    const c = snap.cands.find((x) => x.actionId === actionId);
    if (c && (g.ev.type === "speak" || g.ev.type === "hand_raise")) return c.uttId - 1;
    let li = 0;
    for (let i = 0; i < sentAt.length; i++) if (sentAt[i] <= g.at) li = i;
    return li;
  };
  const acts = got.filter((g) => ["speak", "hand_raise", "change_card", "settings", "checklist", "show", "private"].includes(g.ev.type) && !(g.ev.type === "checklist" && !g.ev.final));
  // show(카드)는 kind가 없어서 후보로 찾는다
  const kindOf = (g: Got): string | undefined => {
    if ("kind" in g.ev) return g.ev.kind as string;
    const actionId = "actionId" in g.ev ? g.ev.actionId : undefined;
    return snap.cands.find((x) => x.actionId === actionId)?.kind;
  };
  const voiceish = (t: string) => t === "speak" || t === "hand_raise";
  // 이 행동이 i번째 줄의 기대 e에 맞는가 (꺼낼 기대와 maybe가 같이 쓴다)
  // anyForm: 일곱 역할의 기대는 역할이 구간 안에 나왔는지로 맞힘을 센다. 꼴 표(roles.ts)가 바뀌어도 대본이 통째로 깨지지 않게 꼴은 따로 적는다
  const fits = (g: Got, e: Expect, i: number, anyForm = false): boolean => {
    const crossForm = anyForm && !!asRole(e.kind) && STEP_OUT.has(g.ev.type) && STEP_OUT.has(e.type);
    if (g.ev.type !== e.type && !crossForm && !(loose && voiceish(g.ev.type) && voiceish(e.type) && e.kind !== "answer" && e.kind !== "ack")) return false;
    if (e.type === "checklist") return true;
    if ((g.ev.type === "speak" || g.ev.type === "hand_raise" || g.ev.type === "show" || g.ev.type === "private") && kindOf(g) !== e.kind) return false;
    if (g.ev.type === "settings" && (g.ev.intensity !== e.kind || g.ev.pendingConfirm)) return false;
    const li = lineOf(g);
    // 기본 구간: 말과 손 들기는 같은 줄. 리서치 카드와 사설은 다음 말(답이 없음)이나 침묵 뒤에 나오니 두 줄 뒤까지.
    // 카드·설정은 그 줄 또는 바로 다음 줄(이벤트가 다음 사람 말 뒤에 도착한 경우)까지, 묶음 판단이면 몇 줄 늦게 온다.
    const baseOf = (ty: string) => (ty === "speak" || ty === "hand_raise" ? 0 : ty === "show" || ty === "private" ? 2 : loose ? 8 : 1);
    // 꼴이 다르게 나왔으면 두 꼴의 기본 구간 가운데 넓은 쪽을 쓴다 (카드와 사설은 시간으로 줄을 잡아 한두 줄 늦게 온다)
    const base = crossForm ? Math.max(baseOf(e.type), baseOf(g.ev.type)) : baseOf(e.type);
    // "· 허용 +N"은 구간을 넓히기만 한다
    return li >= i && li <= i + Math.max(base, e.window ?? 0);
  };
  const used = new Set<Got>();
  const rows: Row[] = [];
  sc.lines.forEach((l, i) => {
    for (const e of l.expects) {
      // 같은 꼴을 먼저 찾고, 없으면 같은 역할의 다른 꼴
      const hit = acts.find((g) => !used.has(g) && fits(g, e, i)) ?? acts.find((g) => !used.has(g) && fits(g, e, i, true));
      const row: Row = { line: i, expect: e, ok: !!hit };
      if (hit) {
        used.add(hit);
        row.got = hit;
        if (asRole(e.kind) && STEP_OUT.has(e.type)) row.formOk = hit.ev.type === e.type;
        // "포함:"은 내놓은 글에 건다: 말, 손 든 까닭 글, 카드, 사설 (계약 2절: 포함을 못 채우면 놓침)
        if (e.mustInclude && (hit.ev.type === "speak" || hit.ev.type === "show" || hit.ev.type === "hand_raise" || hit.ev.type === "private")) {
          const said = (hit.ev.type === "speak" || hit.ev.type === "private" ? hit.ev.text : hit.ev.type === "hand_raise" ? hit.ev.preview : hit.ev.canvas.kind === "text" ? hit.ev.canvas.lines.join(" ") : "").replace(/\s+/g, "");
          const found = e.mustInclude.find((x) => said.includes(x.replace(/\s+/g, "")));
          row.ok = !!found;
          row.note = found ? `"${found}" 있음` : `"${e.mustInclude.join(" / ")}" 없음`;
        }
        if (e.needsDoc && (hit.ev.type === "speak" || hit.ev.type === "hand_raise")) {
          const doc = hit.ev.evidence.find((x) => x.docId && x.loc);
          row.ok = !!doc;
          row.note = doc ? `근거: ${doc.label}` : "근거에 자료 위치 없음";
        }
      }
      rows.push(row);
    }
  });
  // maybe: 그 구간에서 그 꼴로 나선 것은 모두 "해도 됨"으로 치운다 (맞힘에도 헛나섬에도 기대 밖에도 안 센다)
  const maybes: MaybeRow[] = [];
  sc.lines.forEach((l, i) => {
    for (const e of l.maybes ?? []) {
      // maybe는 그 꼴보다 조용한 꼴까지만 된다: maybe speak는 어느 꼴이든, 소리 없는 꼴(손 들기, 카드, 사설)의 maybe는 소리 없는 꼴끼리만. "카드는 되지만 소리는 안 된다"를 지킨다
      const hits = acts.filter((g) => !used.has(g) && fits(g, e, i, e.type === "speak" || g.ev.type !== "speak"));
      for (const g of hits) used.add(g);
      maybes.push({ line: i, expect: e, ...(hits[0] ? { got: hits[0] } : {}) });
    }
  });
  // 오탐 = 기대에 없는 말·손들기·설정 (부름 대답 포함). 카드(show)·사설은 "추가"로만 센다 (소리 없음).
  // 맞힌 행동과 같은 actionId의 카드(갈등 구조 제안의 비교 카드 등)는 그 행동에 딸린 것이라 뺀다
  const usedIds = new Set([...used].map((g) => ("actionId" in g.ev ? g.ev.actionId : "")).filter(Boolean));
  const extras: Extra[] = acts.filter((g) => !used.has(g) && !("actionId" in g.ev && usedIds.has(g.ev.actionId))).map((g) => ({ line: lineOf(g), got: g, kind: kindOf(g), offense: g.ev.type === "speak" ? g.ev.kind !== "ack" : g.ev.type === "hand_raise" || g.ev.type === "settings" }));

  // 참을 칸: hold 줄마다 역할별로 한 칸. 참을 때 대본인데 그 역할의 hold 줄이 없으면 대본 전체가 한 칸 (옛 대본)
  const last = Math.max(0, sc.lines.length - 1);
  const holds: HoldRow[] = [];
  sc.lines.forEach((l, i) => {
    for (const h of l.holds ?? [])
      for (const kind of h.kinds) {
        const role = asRole(kind);
        const to = Math.min(last, i + h.span);
        if (canHold(role) && !holds.some((s) => s.line === i && s.to === to && s.role === role)) holds.push({ line: i, to, role, ok: true, raw: h.raw });
      }
  });
  for (const kind of opts.holdRoles ?? []) {
    const role = asRole(kind);
    if (canHold(role) && !holds.some((s) => s.role === role)) holds.push({ line: 0, to: last, role, ok: true, raw: "대본 전체 (hold 줄이 없는 참을 때 대본)", whole: true });
  }
  // 남은 행동 가운데 역할의 나섬을 행동(actionId) 단위로 묶어 본다: 하나라도 참을 칸에 들면 그 칸은 헛나섬, 아니면 기대 밖 하나
  const groups = new Map<string, Extra[]>();
  const groupOf = new Map<Extra, string>();
  extras.forEach((x, k) => {
    const role = asRole(x.kind);
    if (!role || !STEP_OUT.has(x.got.ev.type)) return;
    const key = `${role}\u0000${"actionId" in x.got.ev ? x.got.ev.actionId : `#${k}`}`;
    groupOf.set(x, key);
    groups.set(key, [...(groups.get(key) ?? []), x]);
  });
  const four = fourByRole();
  for (const [key, xs] of groups) {
    const role = key.split("\u0000")[0] as RoleCol;
    // 첫 말 전에 나선 것(후보의 발화 번호 0, 줄 -1)은 첫 줄 것으로 본다: 첫 말 전의 hold가 첫 줄에 붙기 때문이다
    const inside = holds.filter((s) => s.role === role && xs.some((x) => s.whole || (Math.max(0, x.line) >= s.line && Math.max(0, x.line) <= s.to)));
    if (!inside.length) continue;
    for (const s of inside)
      if (s.ok) {
        s.ok = false;
        s.got = xs[0].got;
      }
    for (const x of xs) x.held = true;
  }
  const seen = new Set<string>();
  const strays = extras.filter((x) => {
    if (x.held) return false;
    if (x.got.ev.type === "checklist") return false; // 회의 끝 체크리스트는 늘 나온다. 나섬이 아니다
    const key = groupOf.get(x);
    if (!key) return true; // 역할 밖(대답, 받침말, 설정, 바뀐 것 카드)은 그대로 한 줄씩
    if (seen.has(key)) return false;
    seen.add(key);
    four[key.split("\u0000")[0] as RoleCol].stray++;
    return true;
  });
  for (const s of holds) four[s.role as RoleCol][s.ok ? "correct" : "false"]++;

  let checklistOk: boolean | undefined;
  const clExp = rows.find((r) => r.expect.type === "checklist")?.expect;
  if (clExp && end.items) checklistOk = JSON.stringify(end.items.map((x) => x.status)) === JSON.stringify(clExp.statuses);
  const clRow = rows.find((r) => r.expect.type === "checklist");
  if (clRow && checklistOk === false) clRow.ok = false;
  for (const r of rows) {
    const role = r.expect.type === "checklist" ? undefined : asRole(r.expect.kind);
    if (role) four[role][r.ok ? "hit" : "miss"]++;
  }

  const timeline: string[] = [];
  const evs: { at: number; text: string }[] = [];
  sc.lines.forEach((l, i) => evs.push({ at: sentAt[i], text: `#${i + 1} ${l.speaker}: ${l.text}` }));
  for (const g of got) if (g.ev.type !== "latency") evs.push({ at: g.at, text: `      ${describeEv(g.ev)}` });
  evs.sort((a, b) => a.at - b.at);
  for (const e of evs) timeline.push(`${((e.at - t0) / 1000).toFixed(1).padStart(7)}s  ${e.text}`);
  const speaks = got.filter((g) => g.ev.type === "speak" && g.ev.kind === "conflict").length;
  const dr = got.filter((g) => g.ev.type === "draft");
  const drafts = {
    thinking: dr.filter((g) => g.ev.type === "draft" && g.ev.state === "thinking").length,
    dropped: dr.filter((g) => g.ev.type === "draft" && g.ev.state === "dropped").length,
    leadMs: dr.flatMap((g) => (g.ev.type === "draft" && g.ev.state === "thinking" && sentAt[g.ev.uttId - 1] ? [sentAt[g.ev.uttId - 1] - g.at] : [])),
  };
  return { rows, extras, holds, maybes, strays, four, timeline, snap, end, checklistOk, lineSentAt: sentAt, speaks, drafts, events: got };
}

// ── 지연 표 ───────────────────────────────────────────────
export interface StageRow {
  scenario: string;
  run: number;
  uttId: number;
  kind: string;
  via?: string;
  template?: boolean;
  watch: number; // final → 어긋남 알아챔
  prep: number; // 알아챔 → 대사 준비
  wait: number; // 준비 → 말함(조용해지길 기다림)
  total: number; // final → 말함
  verifyMs?: number;
  lateNo?: boolean;
}

export function stages(name: string, run: number, snap: Snap): StageRow[] {
  return snap.cands
    .filter((c) => c.kind === "conflict" && c.t.delivered && c.t.detect && c.t.ready && c.state !== "cancelled")
    .map((c) => ({
      scenario: name,
      run,
      uttId: c.uttId,
      kind: c.state === "raised" ? "hand_raise" : "speak",
      via: c.t.via,
      template: c.t.template,
      watch: c.t.detect! - c.t.final,
      prep: c.t.ready! - c.t.detect!,
      wait: c.t.delivered! - c.t.ready!,
      total: c.t.delivered! - c.t.final,
      verifyMs: c.t.verifyMs,
      lateNo: c.t.lateNo,
    }));
}

export function pct(xs: number[], p: number): number {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
}

export function short(s: string, n = 70) {
  const t = s.replace(/\|/g, "/");
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
}

export function runSummary(r: RunResult) {
  const hit = r.rows.filter((x) => x.ok).length;
  return { hit, total: r.rows.length, miss: r.rows.length - hit, offense: r.extras.filter((x) => x.offense).length, cards: r.extras.filter((x) => x.got.ev.type === "change_card").length, shows: r.extras.filter((x) => x.got.ev.type === "show").length, holds: r.holds.length, held: r.holds.filter((x) => x.ok).length };
}

// 판 여럿의 네 갈래를 역할마다 더한다
export function roleFour(rs: RunResult[]): Record<RoleCol, Four> {
  const out = fourByRole();
  for (const r of rs) for (const role of ROLE_COLS) for (const k of ["hit", "miss", "correct", "false", "stray"] as const) out[role][k] += r.four[role][k];
  return out;
}

// 옛 이름 (MIR·FIR 표). 이제 참을 기회는 hold 칸만 센다: quiet = hold 칸 수, extra = 헛나섬. 기대 밖은 stray로 따로.
// 예전에는 기대 없는 줄을 전부 참을 기회로 세어 헛끼어듦 비율이 부풀려 좋아 보였다 (계약 2절)
export function roleRates(rs: RunResult[]) {
  const f = roleFour(rs);
  return Object.fromEntries(ROLE_COLS.map((role) => [role, { expected: f[role].hit + f[role].miss, missed: f[role].miss, quiet: f[role].correct + f[role].false, extra: f[role].false, stray: f[role].stray }])) as Record<RoleCol, { expected: number; missed: number; quiet: number; extra: number; stray: number }>;
}

export function runSection(name: string, k: number, r: RunResult): string[] {
  const s = runSummary(r);
  const out: string[] = [];
  out.push(`### ${name} ${k + 1}회차 — 맞힘 ${s.hit}/${s.total} · 놓침 ${s.miss} · 오탐 ${s.offense} · 추가 카드 ${s.cards}${s.holds ? ` · 바르게 참음 ${s.held}/${s.holds}` : ""}${r.checklistOk === undefined ? "" : ` · 체크리스트 ${r.checklistOk ? "맞음" : "다름"}`} · $${r.snap.cost.toFixed(4)}`, ``);
  if (r.rows.length || r.extras.length || r.holds.length || r.maybes.length) {
    out.push(`| 줄 | 기대 | 결과 |`, `| --- | --- | --- |`);
    for (const x of r.rows) out.push(`| ${x.line + 1} | ${x.expect.type}${x.expect.kind ? " " + x.expect.kind : ""} | ${x.ok ? "맞힘" : "**놓침**"}${x.got ? ": " + short(describeEv(x.got.ev)) : ""}${x.note ? ` (${x.note})` : ""} |`);
    for (const x of r.maybes) out.push(`| ${x.line + 1} | maybe ${x.expect.type}${x.expect.kind ? " " + x.expect.kind : ""} | ${x.got ? "나섬 (해도 됨): " + short(describeEv(x.got.ev)) : "안 나섬 (해도 됨)"} |`);
    for (const x of r.holds) out.push(`| ${x.whole ? "전체" : x.to > x.line ? `${x.line + 1}~${x.to + 1}` : x.line + 1} | hold ${x.role} | ${x.ok ? "바르게 참음" : "**헛나섬**"}${x.got ? ": " + short(describeEv(x.got.ev)) : ""} |`);
    for (const x of r.extras) out.push(`| ${x.line + 1} | (없음) | ${x.held ? "**헛나섬**" : x.offense ? "**오탐**" : "추가"}: ${short(describeEv(x.got.ev))} |`);
    out.push(``);
  }
  const ts = r.snap.templateStats;
  if (ts) out.push(`미리 만든 말: ${ts.cached + ts.made}/${ts.targets}개 (캐시 ${ts.cached} · 새로 ${ts.made}) · 시작 지연 ${ts.ms}ms · $${ts.cost.toFixed(4)}`, ``);
  if (r.end.items?.length) out.push(`끝 체크리스트: ${r.end.items.map((x) => `${x.agenda}·${x.expected}=${x.status}${x.note ? `(${x.note})` : ""}`).join(" / ")}`, ``);
  const dropped = r.snap.cands.filter((c) => c.state === "dropped" || c.state === "cancelled" || c.t.lateNo);
  if (dropped.length) out.push(`버리거나 취소한 후보: ${dropped.map((c) => `#${c.uttId} ${c.state}${c.t.lateNo ? "(말한 뒤 아니라고 함)" : ""} — ${c.note ?? ""}`).join(" / ")}`, ``);
  if (r.snap.errors.length) out.push(`오류: ${r.snap.errors.slice(0, 5).join(" / ")}`, ``);
  if (r.startedAt !== undefined) out.push(...callLogLines(callLog(r, r.startedAt)));
  return out;
}

export type { Intensity };

// 그 actionId의 이 종류 이벤트가 온 때 (ms)
export function findEv(r: RunResult, actionId: string, type: string): number | undefined {
  return r.events?.find((g) => g.ev.type === type && "actionId" in g.ev && g.ev.actionId === actionId)?.at;
}

// ── 대본 목록 (tests/live/manifest.json, 계약 4절) ──────────
// 대본을 더하면 이 파일에만 적는다. scripts/live-eval.ts의 이름 → 파일, DEFAULT, ROLE_SETS와 scripts/measure/roles.ts의 ROLES가 여기서 나온다.
export const MANIFEST_SCHEMA = "meety.manifest.v1";
export const MANIFEST_FILE = path.join("tests", "live", "manifest.json");
// 역할 일곱 말고 대본에 붙일 수 있는 것: answer(부르면 답하기), long(긴 판, 채점 줄 없음), control(조용해야 하는 대조 판)
export const OTHER_ROLES = ["answer", "long", "control"] as const;
export type Polarity = "fire" | "hold" | "mixed";

export interface ManifestEntry {
  file: string;
  role: string;
  polarity: Polarity;
  split: string; // dev | holdout
  status: "ok" | "broken";
  why?: string; // broken인 까닭 (자료가 없어 못 도는 것 등)
  note?: string;
  author?: string;
  addedCycle?: number;
}
export interface ManifestFile {
  schema: string;
  scenarios: Record<string, ManifestEntry>;
  noScenario?: Record<string, string>; // 아직 대본이 없는 역할과 까닭 (없으면 일곱 역할 모두 대본이 있어야 한다)
}
export interface ScenarioRef extends ManifestEntry {
  name: string; // 부르는 이름 (결과에도 이 이름으로 적힌다). 보통 목록에 적힌 이름 그대로고, 겹쳐서 밀린 저장소 대본만 "<이름>@<split>"
  key: string; // 그 목록에 적힌 이름
  manifest: string; // 이 대본이 적힌 목록 파일 (절대 경로)
  path: string; // 절대 경로
}
export interface Manifest {
  base: string; // 저장소의 목록 파일 (절대 경로)
  refs: Map<string, ScenarioRef>;
  noScenario: Record<string, string>;
  warnings: string[];
}

// 이 저장소의 뿌리 (이 파일의 윗폴더). live-eval은 다른 폴더를 cwd로 두고 돌기도 해서(scripts/measure/roles.ts runRoles) cwd로 찾지 않는다
export function codeRoot(): string {
  return path.resolve(typeof __dirname === "string" ? __dirname : path.dirname(process.argv[1] ?? "."), "..");
}

// 목록 파일 하나를 읽고 꼴을 본다. 틀리면 무엇이 틀렸는지 다 모아 던진다
export function readManifestFile(file: string): ManifestFile {
  const m = JSON.parse(fs.readFileSync(file, "utf8")) as ManifestFile;
  const bad: string[] = [];
  if (m.schema !== MANIFEST_SCHEMA) bad.push(`schema가 ${MANIFEST_SCHEMA}가 아님: ${String(m.schema)}`);
  if (!m.scenarios || typeof m.scenarios !== "object") bad.push("scenarios가 없음");
  const roles: readonly string[] = [...ROLE_COLS, ...OTHER_ROLES];
  for (const [name, e] of Object.entries(m.scenarios ?? {})) {
    if (!e || typeof e.file !== "string" || !e.file) bad.push(`${name}: file이 없음`);
    if (!roles.includes(e?.role)) bad.push(`${name}: 모르는 role ${String(e?.role)}`);
    if (!["fire", "hold", "mixed"].includes(e?.polarity)) bad.push(`${name}: 모르는 polarity ${String(e?.polarity)}`);
    if (typeof e?.split !== "string" || !e.split) bad.push(`${name}: split이 없음`);
    if (!["ok", "broken"].includes(e?.status)) bad.push(`${name}: 모르는 status ${String(e?.status)}`);
  }
  if (bad.length) throw new Error(`대본 목록이 계약과 다름 (${file}): ${bad.join(" / ")}`);
  return m;
}

// 기본 목록(저장소의 tests/live/manifest.json, 파일 경로는 저장소 뿌리 기준)에 더할 목록(extra, 파일 경로는 그 목록이 있는 폴더 기준)을 합친다.
// 홀드아웃 목록이 extra로 온다. 문 실행기는 "--only <그 목록의 이름들> --manifest <그 목록>"으로 부르므로(--split 없이),
// 이름이 겹치면 더한 목록의 대본이 그 이름을 갖고 저장소 것은 "<이름>@<split>"으로 밀린다 (저장소 대본이 대신 돌면 홀드아웃을 잰 것이 아니다).
// 저장소 목록 자신을 extra로 다시 줘도 된다 (그대로다)
export function loadManifest(opts: { root?: string; extra?: string[] } = {}): Manifest {
  const root = opts.root ?? codeRoot();
  const real = (f: string) => {
    try {
      return fs.realpathSync(f);
    } catch {
      return path.resolve(f);
    }
  };
  const base = path.join(root, MANIFEST_FILE);
  const refs = new Map<string, ScenarioRef>();
  const warnings: string[] = [];
  const main = readManifestFile(base);
  const noScenario = { ...(main.noScenario ?? {}) };
  for (const [name, e] of Object.entries(main.scenarios)) refs.set(name, { ...e, name, key: name, manifest: base, path: path.resolve(root, e.file) });
  const seen = new Set([real(base)]);
  for (const file of opts.extra ?? []) {
    const abs = path.resolve(file);
    if (seen.has(real(abs))) continue; // 같은 목록을 두 번 읽지 않는다
    seen.add(real(abs));
    const m = readManifestFile(abs);
    for (const [name, e] of Object.entries(m.scenarios)) {
      const had = refs.get(name);
      if (had) {
        const moved = `${name}@${had.split}`;
        if (had.manifest !== base || refs.has(moved)) throw new Error(`대본 이름이 겹침: ${name} (${abs})`);
        refs.set(moved, { ...had, name: moved });
        warnings.push(`이름이 겹침: ${name}은 더한 목록(${path.basename(path.dirname(abs))}/${path.basename(abs)})의 대본을 가리킨다. 저장소 것은 ${moved}로 부른다`);
      }
      refs.set(name, { ...e, name, key: name, manifest: abs, path: path.resolve(path.dirname(abs), e.file) });
    }
  }
  return { base, refs, noScenario, warnings };
}

// 결과에 적는 쪽 (opts.split). 고른 대본이 실제로 어느 쪽인지로 정한다: --split을 안 주고 홀드아웃 이름만 골라도 holdout으로 적힌다 (문이 이 값으로 고칠 쪽과 홀드아웃을 가른다).
// 두 쪽이 섞였으면 mixed. 고른 것이 없으면 적어 준 쪽(없으면 dev)
export function splitOf(picked: Pick<ScenarioRef, "split">[], asked: string | undefined): string {
  const got = [...new Set(picked.map((r) => r.split))];
  return got.length === 1 ? got[0] : got.length ? "mixed" : (asked ?? "dev");
}

// 마크다운 보고서를 둘 폴더. 보고서에는 대본 글과 미티가 한 말이 통째로 들어가므로, 고칠 쪽이 아닌 대본(홀드아웃)이 하나라도 든 판은
// 여럿이 읽는 결과 폴더(cwd의 tests/live/results)에 두지 않는다: --json을 줬으면 그 옆, 아니면 그 목록 폴더의 results
export function reportDir(picked: Pick<ScenarioRef, "split" | "manifest">[], cwd: string, jsonOut: string): string {
  const other = picked.find((r) => r.split !== "dev");
  if (!other) return path.join(cwd, "tests", "live", "results");
  return jsonOut ? path.dirname(path.resolve(jsonOut)) : path.join(path.dirname(other.manifest), "results");
}

const inSplit = (m: Manifest, split: string) => [...m.refs.values()].filter((r) => r.split === split);
// 역할마다 꺼낼 때 대본(fire, mixed)과 참을 때 대본(hold). 깨진 대본도 넣는다 (돌릴 때 까닭과 함께 건너뛰고 "안 쟀다"로 남는다)
export function rolesTable(m: Manifest, split = "dev"): { kind: RoleCol; fire: string[]; hold: string[] }[] {
  const all = inSplit(m, split);
  return ROLE_COLS.map((kind) => ({ kind, fire: all.filter((r) => r.role === kind && r.polarity !== "hold").map((r) => r.name), hold: all.filter((r) => r.role === kind && r.polarity === "hold").map((r) => r.name) }));
}
// 기본 묶음: 어긋남과 부르면 답하기 대본 (예전 DEFAULT와 1:1 대본 S1~S3)
export function defaultSet(m: Manifest, split = "dev"): string[] {
  return inSplit(m, split).filter((r) => r.role === "conflict" || r.role === "answer").map((r) => r.name);
}
// 팀원 역할 대본: 어긋남 말고 여섯 역할, 역할마다 꺼낼 때 다음에 참을 때
export function roleSet(m: Manifest, split = "dev"): string[] {
  return rolesTable(m, split).filter((r) => r.kind !== "conflict").flatMap((r) => [...r.fire, ...r.hold]);
}
// --only 풀기: 이름, roles(여섯 역할 대본), default(어긋남과 대답), all(둘 다), role:<역할>. 비면 all. 모르는 이름은 그대로 두고 읽을 때 알린다
export function selectNames(m: Manifest, only: string[], split = "dev"): string[] {
  const all = () => [...defaultSet(m, split), ...roleSet(m, split)];
  const out = only.length
    ? only.flatMap((n) => (n === "roles" ? roleSet(m, split) : n === "default" ? defaultSet(m, split) : n === "all" ? all() : n.startsWith("role:") ? inSplit(m, split).filter((r) => r.role === n.slice(5)).map((r) => r.name) : [n]))
    : all();
  return [...new Set(out)];
}
// 참을 때 대본이면 대본 전체를 hold 한 칸으로 볼 역할 (score의 holdRoles). 그 역할의 hold 줄이 대본에 있으면 score가 그 줄을 쓴다
export function holdRolesOf(ref: Pick<ManifestEntry, "role" | "polarity"> | undefined): string[] {
  return ref && ref.polarity === "hold" && asRole(ref.role) ? [ref.role] : [];
}

// ── eval:live --json (계약 3절, meety.eval.v1) ──────────
export const EVAL_SCHEMA = "meety.eval.v1";
export interface EvalRowJson {
  line: number; // 1부터 (대본의 몇 번째 말)
  slot: "expect" | "maybe" | "hold";
  type: string; // expect와 maybe는 speak, show 등. hold는 "hold"
  kind: string | null;
  ok: boolean; // hold는 바르게 참았으면 true. maybe는 늘 true (나섰는지는 got으로)
  note: string | null;
  got: string | null;
}
export interface EvalStrayJson {
  line: number;
  type: string;
  kind: string | null;
  offense: boolean;
  text: string;
}
export interface EvalRunJson {
  run: number;
  rows: EvalRowJson[];
  strays: EvalStrayJson[];
  checklistOk: boolean | null;
  usd: number;
  calls: Record<string, number>; // 모델 쓰임(watch, speak, verify, decide …)마다 호출 수
  ms: number;
  byMeety: Record<string, { calls: number; usd: number }>; // 미티 역할 몫마다 (계약에 더한 칸: roles의 usd와 calls가 여기서 나온다)
  errors: number; // 두뇌가 남긴 오류 수 (계약에 더한 칸: 모델이 죽어 조용했던 판을 바르게 참은 판과 가르려고)
  health: string[]; // 판 사이에 두뇌가 정상이 아니었던 상태 ("down:auth", "paused:rate_limit" …). 계약에 더한 칸. down이 있으면 그 판은 잰 것이 아니다 (brainDown)
  callLog?: CallLogJson; // 호출마다 시작 시각, 걸린 시간, 다시 보낸 수 (계약에 더한 칸, H33). 판을 시작한 때를 아는 판에만 있다. 점수에는 안 쓴다
}

// 호출 기록 (H33): 판 안의 모델 호출마다 시작 시각, 걸린 시간, 다시 보낸 수. 점수와 판정에는 안 쓴다.
//   같은 시각에 나란히 잰 판끼리도, 한 판 안에서도 모델 응답 속도가 얼마나 흔들렸는지 보려고 남긴다 (12/9 시간대가 다른 두 세션의 차이를 코드 차이로 잘못 읽었다, D37).
// 칸마다 배열이다 (같은 자리가 같은 호출). 판마다 호출이 수십 개라 객체 배열보다 파일이 작다.
//   t0: 판을 시작한 때 (ISO, 회의를 열기 전). startMs: t0부터 호출을 보낸 때까지 (ms).
//     두뇌는 호출이 끝날 때 latency 이벤트를 내고(runtime.ts record), 채점은 그 이벤트를 받은 때를 적는다. 받은 때에서 걸린 시간을 뺀 값이다.
//     latency 이벤트를 안 내는 호출(앞단 결정 decide, 뒤에 붙는다)과 이벤트를 못 맞춘 호출은 null이다 (안 쟀다).
//   ms, firstTokenMs: 두뇌가 잰 값 그대로 (firstTokenMs가 없으면 null).
//   retries: 처음 보낸 것 말고 더 보낸 수의 아래 끝. 예비 모델로 넘어갔으면 1, 헤지로 함께 보냈으면 진 쪽 수(적어도 1)를 더한다.
//     줄의 마지막 모델 안에서 SDK가 다시 보낸 수는 두뇌 기록에 없어 안 셌다
export type CallLogJson = { t0: string; role: string[]; model: string[]; startMs: (number | null)[]; ms: number[]; firstTokenMs: (number | null)[]; retries: number[] };
export const retriesOf = (s: Pick<SnapStat, "fallback" | "hedged" | "abandoned">): number => (s.fallback ? 1 : 0) + Math.max(s.hedged ? 1 : 0, s.abandoned?.length ?? 0);
export function callLog(r: Pick<RunResult, "events" | "snap">, t0: number): CallLogJson {
  const lat = (r.events ?? []).filter((g) => g.ev.type === "latency") as { at: number; ev: Extract<OutEvent, { type: "latency" }> }[];
  const out: CallLogJson = { t0: new Date(t0).toISOString(), role: [], model: [], startMs: [], ms: [], firstTokenMs: [], retries: [] };
  let at = 0;
  const push = (s: SnapStat, role: string, start: number | null) => {
    out.role.push(role);
    out.model.push(s.modelId ?? s.model);
    out.startMs.push(start);
    out.ms.push(Math.round(Number(s.ms) || 0));
    out.firstTokenMs.push(typeof s.firstTokenMs === "number" ? Math.round(s.firstTokenMs) : null);
    out.retries.push(retriesOf(s));
  };
  // 두뇌는 기록(m.stats)에 넣는 것과 같은 자리에서 latency 이벤트를 낸다. 차례대로 역할과 걸린 시간이 같은 다음 이벤트를 짝으로 삼는다
  for (const s of r.snap.stats) {
    let k = at;
    while (k < lat.length && !(lat[k].ev.role === s.role && lat[k].ev.ms === s.ms)) k++;
    if (k < lat.length) {
      push(s, s.role, Math.max(0, Math.round(lat[k].at - s.ms - t0)));
      at = k + 1;
    } else push(s, s.role, null);
  }
  for (const s of r.snap.decideStats ?? []) push(s, "decide", null);
  return out;
}
// 호출 기록의 요약 한 줄과 건별 표 (판별 마크다운, H33)
export function callLogLines(c: CallLogJson): string[] {
  if (!c.ms.length) return [`모델 호출 0건`, ``];
  const known = c.firstTokenMs.filter((x): x is number => x != null);
  const resent = c.retries.filter((x) => x > 0).length;
  const unmatched = c.startMs.filter((x) => x == null).length;
  const sec = (x: number | null) => (x == null ? "—" : (x / 1000).toFixed(2));
  return [
    `모델 호출 ${c.ms.length}건 · 걸린 시간 p50 / p90 ${pct(c.ms, 50)} / ${pct(c.ms, 90)}ms · 첫 토큰 p50 ${known.length ? `${pct(known, 50)}ms` : "—"} · 다시 보낸 호출 ${resent}건 (더 보낸 수 ${c.retries.reduce((a, x) => a + x, 0)})${unmatched ? ` · 시작 시각 모름 ${unmatched}건` : ""} · 판 시작 ${c.t0}`,
    ``,
    `<details><summary>호출별 (시작은 판 시작부터 초)</summary>`,
    ``,
    `| 시작 | 역할 | 모델 | 걸린 ms | 첫 토큰 ms | 다시 보냄 |`,
    `| --- | --- | --- | --- | --- | --- |`,
    ...c.ms.map((_, i) => `| ${sec(c.startMs[i])} | ${c.role[i]} | ${c.model[i]} | ${c.ms[i]} | ${c.firstTokenMs[i] ?? "—"} | ${c.retries[i]} |`),
    ``,
    `</details>`,
    ``,
  ];
}
export interface EvalScenarioJson {
  name: string;
  file: string;
  role: string;
  polarity: Polarity;
  split: string;
  runs: EvalRunJson[];
  skipped?: string; // 안 돌린 까닭 (계약에 더한 칸: 깨진 대본, 자료 없음, 예산)
}
export interface EvalRoleJson {
  fire: { hit: number; miss: number };
  hold: { correct: number; false: number };
  stray: number;
  perRun: Four[];
  usd: number;
  calls: number;
  status: "measured" | "not_measured";
  why?: string;
}
export interface EvalOptsJson {
  repeat: number;
  allRoles: boolean;
  participation: number | null;
  cache: boolean;
  split: string;
}
export interface EvalJson {
  schema: string;
  head: string;
  dirty: boolean;
  at: string;
  opts: EvalOptsJson;
  routes: Record<string, string[]>;
  promptHash: string;
  aborted?: "budget" | "brain_down"; // budget: 예산에 닿아 멈춤 (끝 코드 3). brain_down: 모델 키 문제로 두뇌 판단이 꺼진 판이 있어 멈춤 (끝 코드 4)
  scenarios: EvalScenarioJson[];
  roles: Record<RoleCol, EvalRoleJson>;
  surfaces: { answer: { hit: number; miss: number }; checklist: { ok: number; bad: number } };
  totals: { usd: number; calls: number; utterances: number; callsPerUtt: number; ms: number };
}

const usd6 = (x: number) => Math.round(x * 1e6) / 1e6;

// 행동이 내놓은 글 (JSON의 got, text)
export function evText(ev: OutEvent): string {
  switch (ev.type) {
    case "speak":
    case "private":
      return ev.text;
    case "hand_raise":
      return ev.preview;
    case "show":
      return [("title" in ev.canvas ? ev.canvas.title : ev.canvas.kind) ?? "", ...(ev.canvas.kind === "text" ? ev.canvas.lines : [])].filter(Boolean).join(" / ");
    case "change_card":
      return `${ev.title}${ev.from ? ` (${ev.from} → ${ev.to})` : ` → ${ev.to}`}`;
    case "settings":
      return ev.intensity;
    case "checklist":
      return ev.items.map((x) => x.status).join(", ");
    default:
      return describeEv(ev);
  }
}

// 그 호출이 어느 미티 역할 몫인가: 두뇌가 단 표시(stat.meety)가 있으면 그것, 없으면 라우팅 줄로 어림(src/server/usage.ts meetyRoleOf)
export function meetyTagger(fallback: (s: SnapStat) => string): (s: SnapStat) => string {
  return (s) => (typeof s.meety === "string" && s.meety ? s.meety : fallback(s));
}

// 판 사이에 두뇌가 정상이 아니었던 상태들 (status 이벤트에서, 겹치지 않게). 끝난 뒤의 상태도 본다
export function healthSeen(r: Pick<RunResult, "events" | "snap">): string[] {
  const out = new Set<string>();
  for (const g of r.events ?? []) if (g.ev.type === "status" && g.ev.state !== "ok") out.add(`${g.ev.state}${g.ev.reason ? `:${g.ev.reason}` : ""}`);
  const end = r.snap.health?.state;
  if (end && end !== "ok" && ![...out].some((x) => x === end || x.startsWith(`${end}:`))) out.add(end);
  return [...out];
}
// 두뇌 판단이 꺼졌던 판인가 (모델 키가 없거나 틀림: 그 뒤로 회의 끝까지 조용하다). 꺼졌으면 까닭.
// 그런 판은 참을 칸이 전부 "바르게 참음"으로 나오지만 잰 것이 아니다. 잠깐 쉰 것(paused, degraded)과 회의 비용 상한(budget)은 제품도 겪는 일이라 꺼진 것으로 안 본다
export function brainDown(r: Pick<RunResult, "events" | "snap">): string | undefined {
  const down = healthSeen(r).find((x) => x === "down" || x.startsWith("down:"));
  return down === undefined ? undefined : down.split(":")[1] || "down";
}

// 판 하나를 JSON 꼴로
export function runJson(run: number, r: RunResult, ms: number, tagOf: (s: SnapStat) => string = meetyTagger(() => "unattributed")): EvalRunJson {
  const rows: EvalRowJson[] = [
    ...r.rows.map((x) => ({ line: x.line + 1, slot: "expect" as const, type: x.expect.type as string, kind: x.expect.kind ?? null, ok: x.ok, note: x.note ?? null, got: x.got ? evText(x.got.ev) : null, ...(x.formOk === undefined ? {} : { formOk: x.formOk, gotType: x.got?.ev.type ?? null }) })),
    ...r.maybes.map((x) => ({ line: x.line + 1, slot: "maybe" as const, type: x.expect.type as string, kind: x.expect.kind ?? null, ok: true, note: x.got ? "나섬" : "안 나섬", got: x.got ? evText(x.got.ev) : null })),
    ...r.holds.map((x) => ({ line: x.line + 1, slot: "hold" as const, type: "hold", kind: x.role, ok: x.ok, note: x.whole ? "대본 전체" : `${x.line + 1}~${x.to + 1}줄`, got: x.got ? evText(x.got.ev) : null })),
  ];
  const order = { expect: 0, maybe: 1, hold: 2 };
  rows.sort((a, b) => a.line - b.line || order[a.slot] - order[b.slot]);
  const byMeety: EvalRunJson["byMeety"] = {};
  for (const s of [...r.snap.stats, ...(r.snap.decideStats ?? [])]) {
    const x = (byMeety[tagOf(s)] ??= { calls: 0, usd: 0 });
    x.calls++;
    x.usd += Number.isFinite(s.cost) ? s.cost : 0;
  }
  for (const x of Object.values(byMeety)) x.usd = usd6(x.usd);
  return {
    run,
    rows,
    strays: r.strays.map((x) => ({ line: x.line + 1, type: x.got.ev.type, kind: x.kind ?? null, offense: x.offense, text: evText(x.got.ev) })),
    checklistOk: r.checklistOk ?? null,
    usd: usd6(r.snap.cost),
    calls: Object.fromEntries(Object.entries(r.snap.byRole).map(([k, v]) => [k, v.n])),
    ms: Math.round(ms),
    byMeety,
    errors: r.snap.errors.length,
    health: healthSeen(r),
    ...(r.startedAt !== undefined ? { callLog: callLog(r, r.startedAt) } : {}),
  };
}

export interface EvalScenarioIn {
  ref: Pick<ScenarioRef, "name" | "file" | "role" | "polarity" | "split">;
  lines: number; // 대본의 말 수
  runs: { r: RunResult; ms: number }[];
  skipped?: string;
}

// 전체 JSON. roles에는 역할 일곱이 늘 다 있고, 꺼낼 때 칸과 참을 때 칸이 모두 0이면 not_measured와 까닭을 적는다
export function buildEvalJson(i: { head: string; dirty: boolean; at: string; opts: EvalOptsJson; routes: Record<string, string[]>; promptHash: string; scenarios: EvalScenarioIn[]; ms: number; tagOf?: (s: SnapStat) => string; aborted?: "budget" | "brain_down" }): EvalJson {
  const scenarios: EvalScenarioJson[] = i.scenarios.map((s) => ({ name: s.ref.name, file: s.ref.file, role: s.ref.role, polarity: s.ref.polarity, split: s.ref.split, runs: s.runs.map((x, k) => runJson(k + 1, x.r, x.ms, i.tagOf)), ...(s.skipped ? { skipped: s.skipped } : {}) }));
  const nRuns = Math.max(0, ...i.scenarios.map((s) => s.runs.length));
  const roles = {} as Record<RoleCol, EvalRoleJson>;
  for (const role of ROLE_COLS) {
    const perRun: Four[] = Array.from({ length: nRuns }, zeroFour);
    for (const s of i.scenarios) s.runs.forEach((x, k) => {
      for (const key of ["hit", "miss", "correct", "false", "stray"] as const) perRun[k][key] += x.r.four[role][key];
    });
    const sum = (key: keyof Four) => perRun.reduce((a, x) => a + x[key], 0);
    const mine = scenarios.flatMap((s) => s.runs.map((x) => x.byMeety[role])).filter((x): x is { calls: number; usd: number } => !!x);
    const measured = sum("hit") + sum("miss") + sum("correct") + sum("false") > 0;
    const of = i.scenarios.filter((s) => s.ref.role === role);
    const skipped = of.filter((s) => s.skipped);
    const why = skipped.length ? `못 돌린 대본: ${skipped.map((s) => `${s.ref.name}(${s.skipped})`).join(", ")}` : of.length ? "돌린 대본에 이 역할의 꺼낼 기대 줄과 hold 칸이 없다" : "이번 판에 이 역할 대본을 돌리지 않았다";
    roles[role] = { fire: { hit: sum("hit"), miss: sum("miss") }, hold: { correct: sum("correct"), false: sum("false") }, stray: sum("stray"), perRun, usd: usd6(mine.reduce((a, x) => a + x.usd, 0)), calls: mine.reduce((a, x) => a + x.calls, 0), status: measured ? "measured" : "not_measured", ...(measured ? {} : { why }) };
  }
  const allRuns = scenarios.flatMap((s) => s.runs);
  const answers = allRuns.flatMap((x) => x.rows).filter((x) => x.slot === "expect" && (x.kind === "answer" || x.kind === "ack"));
  const calls = allRuns.reduce((a, x) => a + Object.values(x.calls).reduce((b, n) => b + n, 0), 0);
  const utterances = i.scenarios.reduce((a, s) => a + s.lines * s.runs.length, 0);
  return {
    schema: EVAL_SCHEMA,
    head: i.head,
    dirty: i.dirty,
    at: i.at,
    opts: i.opts,
    routes: i.routes,
    promptHash: i.promptHash,
    ...(i.aborted ? { aborted: i.aborted } : {}),
    scenarios,
    roles,
    surfaces: {
      answer: { hit: answers.filter((x) => x.ok).length, miss: answers.filter((x) => !x.ok).length },
      checklist: { ok: allRuns.filter((x) => x.checklistOk === true).length, bad: allRuns.filter((x) => x.checklistOk === false).length },
    },
    totals: { usd: usd6(allRuns.reduce((a, x) => a + x.usd, 0)), calls, utterances, callsPerUtt: utterances ? Math.round((calls / utterances) * 100) / 100 : 0, ms: Math.round(i.ms) },
  };
}

// 역할 네 갈래 표 (마크다운 보고서). scripts/measure/roles.ts parseEval이 이 꼴을 읽는다
export function fourTable(roles: Record<RoleCol, Pick<EvalRoleJson, "fire" | "hold" | "stray" | "status" | "why">>): string[] {
  return [
    `| 역할 | 꺼낼 때 칸 | 맞게 나섬 | 놓침 | 참을 때 칸 | 바르게 참음 | 헛나섬 | 기대 밖 | 상태 |`,
    `| --- | --- | --- | --- | --- | --- | --- | --- | --- |`,
    ...ROLE_COLS.map((role) => {
      const v = roles[role];
      return `| ${role} | ${v.fire.hit + v.fire.miss} | ${v.fire.hit} | ${v.fire.miss} | ${v.hold.correct + v.hold.false} | ${v.hold.correct} | ${v.hold.false} | ${v.stray} | ${v.status === "measured" ? "쟀다" : `안 쟀다 (${(v.why ?? "").replace(/\|/g, "/")})`} |`;
    }),
  ];
}

// 예산 지킴이 (--budget, scripts/dataset/score.ts의 CLIP_BUDGET과 같은 뜻): 지금까지 쓴 돈에 판 평균 값을 next판만큼 더하면 예산을 넘는가
export function overBudget(budget: number | undefined, spent: number, runs: number, next = 1): boolean {
  if (budget === undefined || !Number.isFinite(budget)) return false;
  if (budget <= 0) return true;
  return spent + (runs ? (spent / runs) * next : 0) > budget;
}

// 채점한 코드가 무엇인지: git 머리와 고친 것이 있는지. 결과 파일(tests/live/results, tests/.tmp)이 새로 생긴 것은 고친 것으로 안 본다
export function gitState(root = codeRoot()): { head: string; dirty: boolean } {
  try {
    const run = (args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    const head = run(["rev-parse", "HEAD"]).trim();
    const changed = run(["status", "--porcelain"]).split("\n").filter((l) => l.trim() && !/^.. "?(tests\/live\/results\/|tests\/\.tmp\/)/.test(l));
    return { head, dirty: changed.length > 0 };
  } catch {
    return { head: "unknown", dirty: true }; // git을 못 읽으면 깨끗하다고 말하지 않는다
  }
}

// prompts.ts와 routes.ts 내용의 sha256 앞 12자 (프롬프트나 모델 배치가 바뀌었는지)
export function promptHash(root = codeRoot()): string {
  const h = crypto.createHash("sha256");
  for (const f of [path.join("src", "lib", "live", "prompts.ts"), path.join("src", "lib", "ai", "routes.ts")]) h.update(fs.existsSync(path.join(root, f)) ? fs.readFileSync(path.join(root, f)) : "");
  return h.digest("hex").slice(0, 12);
}
