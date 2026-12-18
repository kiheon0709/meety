// 틈, 정답 자리에서 첫 틈까지, 조용한 멤버 창 규칙, 말꼴 규칙을 돈 없이 잰다 (주기 1 M3-gaps, docs/pipeline/target.md 5절, 11절, 12절 2번).
// 모델을 부르지 않는다. 결과는 docs/pipeline/cycles/c01/m3-gaps.md.
//   npx tsx scripts/measure/gaps.ts all --raw <시험자료-원본 폴더>     네 갈래 표를 모두 마크다운으로 찍는다
//   npx tsx scripts/measure/gaps.ts a|b|c|d --raw <폴더>               한 갈래만
//   --vad-db 10 --vad-range 30   소리 에너지로 조용함을 볼 때 문턱: max(바닥 소리 + 10dB, 큰 말 세기 - 30dB)
// 실제 회의의 받아쓴 글과 소리는 저장소 밖(시험자료-원본/구간)에 있다. --raw를 안 주면 MEETY_DATASET_RAW, 그다음 이 폴더의 시험자료-원본을 본다.
// 규율: 정답(tests/dataset/labels)은 고칠 쪽(번호 홀수 회의)만 연다. 짝수 회의의 정답 파일은 읽지 않는다 (labelsOf가 막는다).
//   정답을 안 쓰는 시각 통계(갈래 A)는 실제 회의 22개를 다 쓰고 고칠 쪽과 짝수 쪽을 따로 적는다.
import fs from "node:fs";
import path from "node:path";
import type { Meeting } from "../../src/lib/live/brain/state";
import { checkQuiet, isTempSpeaker, OBJECTION, QUIET, ROLE_GAP_SHAPE, ROLE_REC_SHAPE } from "../../src/lib/live/brain/team-roles";
import type { Utt } from "../../src/lib/live/context";
import { isAcceptance, isAssignment, isBackchannel, isDisagreement, isHeated, isIdeaSeeking, isKnowledgeGap, isStall, isTentative, isUnfinished, looksLikeAnswer, overlap } from "../../src/lib/live/rules";
import { parseScenario, speechSec, type Scenario } from "../../src/lib/live/scenario";

// ── 자료 ─────────────────────────────────────────────
export type Fin = { t0: number; t1: number; text: string; speaker?: string; temp?: boolean };
export type Slot = { id: string; type: "expect" | "maybe" | "hold"; role: string; t0: number; t1: number; quote: string; why: string; channel?: string };
type MeetingFile = { id: string; source: "real" | "synthetic" | "own"; participants: string[]; seconds: number; text: string; audio: string };

const ROOT = process.cwd();
const DS = path.join(ROOT, "tests", "dataset");
export const ROLES7 = ["conflict", "owner_gap", "research", "feedback", "structure", "quiet_member", "suggest"] as const;
export const ROLE_KO: Record<string, string> = { conflict: "어긋남 짚기", owner_gap: "역할 빈칸", research: "리서치 카드", feedback: "피드백", structure: "갈등 구조 제안", quiet_member: "조용한 멤버", suggest: "제안·추천" };

// 회의 나누기는 scripts/dataset/plan2.ts의 halfOf와 같다: 번호 홀수는 고칠 쪽(dev), 짝수는 재는 쪽
export const halfOf = (id: string): "dev" | "test" => (Number(id.split("-")[1]) % 2 === 1 ? "dev" : "test");
export const devOnly = (ids: string[]) => ids.filter((id) => halfOf(id) === "dev");

const readJson = <T>(f: string): T => JSON.parse(fs.readFileSync(f, "utf8")) as T;
export function meetingIds(): string[] {
  return fs
    .readdirSync(path.join(DS, "meetings"))
    .filter((f) => f.endsWith(".json"))
    .map((f) => f.slice(0, -5))
    .sort();
}
const meetingOf = (id: string) => readJson<MeetingFile>(path.join(DS, "meetings", `${id}.json`));
function finsOf(m: MeetingFile, raw: string): Fin[] | null {
  const f = m.text.startsWith("repo:") ? path.join(ROOT, m.text.slice(5)) : path.join(raw, m.text);
  return fs.existsSync(f) ? readJson<{ finals: Fin[] }>(f).finals : null;
}
// 정답 자리. 고칠 쪽이 아니면 파일을 열기 전에 멈춘다
export function labelsOf(id: string): Slot[] {
  if (halfOf(id) !== "dev") throw new Error(`${id}: 짝수 회의(재는 쪽)의 정답은 열지 않는다`);
  return readJson<{ slots: Slot[] }>(path.join(DS, "labels", "plan-v1", `${id}.json`)).slots;
}
// 자리의 사건 종류 (why 앞의 [종류])
export const tagOf = (s: Slot) => s.why.match(/^\[(\w+)/)?.[1] ?? "?";

// ── A. 틈 ───────────────────────────────────────────
export type Span = { a: number; b: number };
// 받아쓴 마디들을 겹치면 합치고, 첫 말 시작과 끝 말 끝 사이의 빈 곳을 조용함으로 본다
export function silencesFromFins(fins: { t0: number; t1: number }[]): Span[] {
  const xs = [...fins].filter((f) => f.t1 > f.t0).sort((p, q) => p.t0 - q.t0);
  const out: Span[] = [];
  let end = -Infinity;
  for (const f of xs) {
    if (end > -Infinity && f.t0 > end) out.push({ a: end, b: f.t0 });
    end = Math.max(end, f.t1);
  }
  return out;
}
const EPS = 1e-6;
export const countAtLeast = (sil: Span[], thr: number) => sil.filter((s) => s.b - s.a >= thr - EPS).length;
export const perHour = (n: number, sec: number) => (sec > 0 ? (n * 3600) / sec : 0);
export const speechSpan = (fins: { t0: number; t1: number }[]) => (fins.length ? Math.max(...fins.map((f) => f.t1)) - Math.min(...fins.map((f) => f.t0)) : 0);

// 16비트 PCM WAV 읽기 (fmt, data 덩어리를 찾는다)
export function readWav(buf: Buffer): { sr: number; ch: number; samples: Int16Array } {
  if (buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") throw new Error("WAV가 아님");
  let p = 12;
  let sr = 0;
  let ch = 1;
  let bits = 16;
  while (p + 8 <= buf.length) {
    const id = buf.toString("ascii", p, p + 4);
    const size = buf.readUInt32LE(p + 4);
    if (id === "fmt ") {
      ch = buf.readUInt16LE(p + 10);
      sr = buf.readUInt32LE(p + 12);
      bits = buf.readUInt16LE(p + 22);
    } else if (id === "data") {
      if (bits !== 16) throw new Error(`16비트만 읽는다 (${bits})`);
      const n = Math.floor(Math.min(size, buf.length - p - 8) / 2);
      const samples = new Int16Array(n);
      for (let i = 0; i < n; i++) samples[i] = buf.readInt16LE(p + 8 + i * 2);
      return { sr, ch, samples };
    }
    p += 8 + size + (size % 2);
  }
  throw new Error("data 덩어리가 없음");
}
// 틀(기본 20ms)마다 소리 세기 dB (첫 채널)
export function frameDb(samples: Int16Array, sr: number, ch = 1, frameSec = 0.02): number[] {
  const n = Math.max(1, Math.round(sr * frameSec));
  const frames = Math.floor(samples.length / ch / n);
  const out: number[] = [];
  for (let k = 0; k < frames; k++) {
    let e = 0;
    for (let i = 0; i < n; i++) {
      const v = samples[(k * n + i) * ch] / 32768;
      e += v * v;
    }
    out.push(10 * Math.log10(e / n + 1e-12));
  }
  return out;
}
export function percentile(xs: number[], p: number): number {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const i = Math.min(s.length - 1, Math.max(0, (s.length - 1) * p));
  const lo = Math.floor(i);
  return s[lo] + (s[Math.ceil(i)] - s[lo]) * (i - lo);
}
// 거친 소리 에너지 VAD: 세기가 thr 아래인 틀을 조용함으로, minSpeechSec보다 짧은 소리 토막(딸깍 소리)은 조용함에 넣는다.
// 첫 말 틀과 끝 말 틀 사이의 조용함만 돌려준다
export function vadSilences(db: number[], frameSec: number, thr: number, minSpeechSec = 0.1): Span[] {
  const speech = db.map((d) => d >= thr);
  const minRun = Math.max(1, Math.round(minSpeechSec / frameSec));
  // 짧은 소리 토막 지우기
  for (let i = 0; i < speech.length; ) {
    if (!speech[i]) {
      i++;
      continue;
    }
    let j = i;
    while (j < speech.length && speech[j]) j++;
    if (j - i < minRun) for (let k = i; k < j; k++) speech[k] = false;
    i = j;
  }
  const first = speech.indexOf(true);
  const last = speech.lastIndexOf(true);
  if (first < 0) return [];
  const out: Span[] = [];
  for (let i = first; i <= last; ) {
    if (speech[i]) {
      i++;
      continue;
    }
    let j = i;
    while (j <= last && !speech[j]) j++;
    out.push({ a: i * frameSec, b: j * frameSec });
    i = j;
  }
  return out;
}
// 말로 보는 세기: 바닥 소리(10번째 백분위) 위 dbAbove, 그리고 큰 말 세기(95번째 백분위) 아래 range를 넘는 것.
// 둘 가운데 높은 쪽을 쓴다. 바닥만 보면 디지털 무음(-120dB)이 섞인 녹음에서 문턱이 너무 낮아 조용함을 못 찾는다
export function vadThreshold(db: number[], dbAbove: number, range = 30): number {
  return Math.max(percentile(db, 0.1) + dbAbove, percentile(db, 0.95) - range);
}
export function vadOf(file: string, dbAbove: number, range = 30): { sil: Span[]; span: number; floor: number; thr: number } {
  const { sr, ch, samples } = readWav(fs.readFileSync(file));
  const db = frameDb(samples, sr, ch);
  const floor = percentile(db, 0.1);
  const thr = vadThreshold(db, dbAbove, range);
  const sil = vadSilences(db, 0.02, thr);
  const speech = db.map((d) => d >= thr);
  const span = (speech.lastIndexOf(true) - speech.indexOf(true) + 1) * 0.02;
  return { sil, span, floor, thr };
}

// ── B. 정답 자리에서 첫 틈까지 ───────────────────────
// s(초) 뒤로 조용함이 thr초 이어지는 첫 때 (그 조용함의 시작 + thr). 자리 시작이 조용함 한가운데면 s부터 센다. 없으면 null
export function firstReach(sil: Span[], s: number, thr: number): number | null {
  for (const x of sil) {
    if (x.b <= s) continue;
    const a = Math.max(x.a, s);
    if (x.b - a >= thr - EPS) return a + thr;
  }
  return null;
}
export type Reach = { wait: number | null; inT1: boolean; inT0: boolean };
// 채점 구간: 자리 앞 5초부터 자리 끝 뒤 30초 (tests/dataset/labels/*/tolerance, scripts/measure/roles.ts inWin)
export function reachOf(sil: Span[], slot: { t0: number; t1: number }, thr: number, after = 30): Reach {
  const at = firstReach(sil, slot.t0, thr);
  return { wait: at === null ? null : at - slot.t0, inT1: at !== null && at <= slot.t1 + after + EPS, inT0: at !== null && at <= slot.t0 + after + EPS };
}

// ── C. 조용한 멤버 창 규칙 ───────────────────────────
// 규칙이 보는 발화. who는 두뇌의 who()와 같다: 등록 이름(speaker), 없으면 임시 화자
export type QU = { id: number; t0: number; t1: number; text: string; speaker?: string; tempSpeaker?: string };
export type Fire = { idx: number; who: string; t: number };
export const whoOf = (x: QU): string | undefined => x.speaker || x.tempSpeaker || undefined;

// 받아쓴 글 → 두뇌가 받는 발화. 시험 자료 재생(clip-replay-worker.ts)처럼 temp 표시가 있는 화자는 tempSpeaker로만 넘긴다
export const uttsFromFins = (fins: Fin[]): QU[] =>
  fins.map((f, i) => ({ id: i + 1, t0: f.t0, t1: f.t1, text: f.text, ...(f.speaker ? (f.temp ? { tempSpeaker: f.speaker } : { speaker: f.speaker }) : {}) }));

// 대본 → 발화. 대본에는 시각이 없어서 말 길이(speechSec, 글자당 0.16초)와 말 사이 gap초로 시계를 만든다
export function uttsFromScenario(sc: Scenario, gap = 1.8): QU[] {
  let clock = 0;
  return sc.lines.map((l, i) => {
    const t0 = clock;
    const t1 = t0 + speechSec(l.text);
    clock = t1 + gap;
    return { id: i + 1, t0, t1, text: l.text, ...(l.speaker && l.speaker !== "?" ? { speaker: l.speaker } : {}) };
  });
}

// 발표 꼴 (코드로 본 것, 이 측정의 정의): 지금 말한 사람이 2초 안 틈으로 40초 넘게 이어 말함, 또는 최근 12마디 가운데 9마디(75%) 넘게 한 사람
export function presentationShape(real: QU[]): boolean {
  if (!real.length) return false;
  const last = real[real.length - 1];
  let t0 = last.t0;
  for (let i = real.length - 2; i >= 0 && whoOf(real[i]) === whoOf(last) && t0 - real[i].t1 < 2; i--) t0 = real[i].t0;
  if (last.t1 - t0 > 40) return true;
  const recent = real.slice(-12);
  if (recent.length < 12) return false;
  const n = new Map<string, number>();
  for (const x of recent) n.set(whoOf(x) ?? "?", (n.get(whoOf(x) ?? "?") ?? 0) + 1);
  return Math.max(...n.values()) >= 9;
}

// 지금 QUIET 규칙을 다시 짠 것 (team-roles.ts checkQuiet와 같은 셈, 시계만 회의 초). 아래 변형의 바탕이다.
// spokenOnly: 한 번도 말 안 한 참석자는 안 본다 (target.md 3절 (가)). holdShape: 발표 꼴이면 참는다
export type CountOpts = { after: number; minUtts: number; againSec: number; spokenOnly?: boolean; holdShape?: boolean };
export function quietCount(utts: QU[], participants: string[], o: CountOpts): Fire[] {
  const fires: Fire[] = [];
  if (participants.length < 3) return fires;
  const notified = new Map<string, number>();
  for (let i = 0; i < utts.length; i++) {
    const u = utts[i];
    const real = utts.slice(0, i + 1).filter((x) => !isBackchannel(x.text));
    if (real.length < o.minUtts || !real.some((x) => whoOf(x))) continue;
    const temps = [...new Set(real.flatMap((x) => { const w = whoOf(x); return w && isTempSpeaker(w) ? [w] : []; }))].filter((t) => real.filter((x) => whoOf(x) === t).length >= 2);
    const people = temps.length ? [...participants.filter((p) => real.some((x) => whoOf(x) === p)), ...temps] : participants;
    if (o.holdShape && presentationShape(real)) continue;
    const speaking = whoOf(u);
    const t = u.t1 + 0.9; // 두뇌가 final을 받는 때 (시험 자료 재생과 같다)
    for (const p of people) {
      if (p === speaking) continue;
      const lastIdx = real.map((x) => whoOf(x)).lastIndexOf(p);
      if (o.spokenOnly && lastIdx < 0) continue;
      const since = real.length - 1 - lastIdx;
      if (since < o.after) continue;
      if (t - (notified.get(p) ?? -Infinity) < o.againSec) continue;
      notified.set(p, t);
      fires.push({ idx: i, who: p, t });
    }
  }
  return fires;
}
export const TODAY: CountOpts = { after: QUIET.after, minUtts: QUIET.minUtts, againSec: QUIET.againMs / 1000 };

// 진짜 checkQuiet을 모델 없이 부른다: 이 함수가 읽는 칸만 채운 회의를 만들고, Date.now를 회의 시계로 바꿔 끼운다
export function stubMeeting(participants: string[]): Meeting {
  return {
    id: "m3-gaps",
    spaceId: "m3-gaps",
    roles: { conflict: false, owner_gap: false, research: false, feedback: false, structure: false, quiet_member: true, suggest: false },
    profile: { channel: { quiet_member: "private" } },
    solo: false,
    quietAsked: false,
    intensity: "mid",
    participants,
    utts: [],
    quietNotified: new Map(),
    cands: [],
    ctx: { nodes: new Map(), facts: new Map() },
    shadow: new Set(),
    shadowLog: [],
    events: [],
    subs: new Set(),
  } as unknown as Meeting;
}
export function realCheckQuiet(utts: QU[], participants: string[], base = 1_700_000_000_000): Fire[] {
  const m = stubMeeting(participants);
  const fires: Fire[] = [];
  const orig = Date.now;
  try {
    utts.forEach((q, i) => {
      const t = q.t1 + 0.9;
      Date.now = () => base + Math.round(t * 1000);
      const u: Utt = { id: q.id, t0: q.t0, t1: q.t1, text: q.text, ...(q.speaker ? { speaker: q.speaker } : {}), ...(q.tempSpeaker ? { tempSpeaker: q.tempSpeaker } : {}), receivedAt: Date.now() };
      m.utts.push(u);
      const before = m.events.length;
      checkQuiet(m, u);
      // 임시 화자 몫은 호스트에게 가고 글 앞에 그 임시 화자 이름이 붙는다. 견주기 쉽게 그 이름을 받는 사람으로 적는다
      for (const e of m.events.slice(before)) if (e.ev.type === "private") fires.push({ idx: i, who: e.ev.text.match(/^(화자 \d+)\(/)?.[1] ?? e.ev.to, t });
    });
  } finally {
    Date.now = orig;
  }
  return fires;
}

// 5분 규칙 (안 2 brain2/reflex.ts의 꼴): 한 번은 말한 참석자가 300초 넘게 말이 없고, 회의 300초 뒤, 1.5초 조용한 틈, 40초 넘는 혼자 말 중이 아님, 사람마다 한 번.
// 다시 짠 것이다. 안 2는 0.5초마다 보는데 여기서는 마디 끝 + 1.5초에 본다. 보이는 나섬 간격(20초, 10분에 6개)은 뺐다
export function quietMinutes(utts: QU[], participants: string[], afterSec = 300, needGap = 1.5): Fire[] {
  const fires: Fire[] = [];
  const done = new Set<string>();
  for (let i = 0; i < utts.length; i++) {
    const u = utts[i];
    const now = u.t1 + needGap;
    if (utts[i + 1] && utts[i + 1].t0 < now) continue;
    if (now <= afterSec) continue;
    const past = utts.slice(0, i + 1);
    let t0 = u.t0;
    for (let k = i - 1; k >= 0 && whoOf(past[k]) === whoOf(u) && t0 - past[k].t1 < 2; k--) t0 = past[k].t0;
    if (u.t1 - t0 > 40) continue; // 혼자 길게 말하는 중 (틈 1.5초는 3초 아래라 늘 참음 쪽)
    for (const p of participants) {
      if (done.has(p)) continue;
      const mine = past.filter((x) => whoOf(x) === p);
      if (!mine.length || now - mine[mine.length - 1].t1 < afterSec) continue;
      done.add(p);
      fires.push({ idx: i, who: p, t: now });
      break;
    }
  }
  return fires;
}

// (나) 묻힌 발언 초안 (target.md 3절, 그림자로 먼저 볼 것): 참석자의 말이 끊긴 꼴로 끝나고, 그 사람이 맞장구 말고는 말이 없는 채
//   silentAfter: 다른 사람 말이 이만큼 지나면 / topic: 끊긴 말과 글이 겹치는(rules.ts overlap) 말이 minLines 뒤에 나오면 그 자리에서. 사람마다 한 번
export const CUT_SHAPE = /(\.{2,}|…|—|–)\s*$|[,，]\s*$/;
export const isCutOff = (text: string) => CUT_SHAPE.test(text.trim()) || isUnfinished(text);
export type BuriedOpts = { silentAfter?: number; topic?: number; minLines?: number };
export function quietBuried(utts: QU[], participants: string[], o: BuriedOpts): Fire[] {
  const fires: Fire[] = [];
  const done = new Set<string>();
  const pending = new Map<string, { idx: number; text: string }>();
  for (let j = 0; j < utts.length; j++) {
    const u = utts[j];
    const w = whoOf(u);
    if (w && pending.has(w) && !isBackchannel(u.text)) pending.delete(w);
    if (w && participants.includes(w) && !done.has(w) && !isBackchannel(u.text) && isCutOff(u.text)) pending.set(w, { idx: j, text: u.text });
    for (const [p, c] of pending) {
      if (p === w || done.has(p)) continue;
      const others = utts.slice(c.idx + 1, j + 1).filter((x) => whoOf(x) !== p && !isBackchannel(x.text)).length;
      const bySilence = o.silentAfter !== undefined && others >= o.silentAfter;
      const byTopic = o.topic !== undefined && j - c.idx >= (o.minLines ?? 3) && overlap(c.text, u.text) >= o.topic;
      if (!bySilence && !byTopic) continue;
      done.add(p);
      pending.delete(p);
      fires.push({ idx: j, who: p, t: u.t1 + 0.9 });
    }
  }
  return fires;
}

export type Rule = { key: string; name: string; run: (utts: QU[], participants: string[]) => Fire[]; note: string };
export const RULES: Rule[] = [
  { key: "R0", name: "지금 QUIET (진짜 checkQuiet)", run: realCheckQuiet, note: `team-roles.ts checkQuiet을 그대로 부름. 다른 사람 말 ${QUIET.after}마디, 회의 ${QUIET.minUtts}마디부터, 사람마다 ${QUIET.againMs / 60000}분에 한 번, 등록된 참석자 모두(한 번도 말 안 한 사람 포함)` },
  { key: "R0b", name: "지금 QUIET (다시 짠 것)", run: (u, p) => quietCount(u, p, TODAY), note: "R0과 같아야 한다 (같은지 견주려고 둔 줄)" },
  { key: "R1", name: "24마디, 말한 사람만", run: (u, p) => quietCount(u, p, { ...TODAY, spokenOnly: true }), note: "target.md 3절 (가): 한 번은 말한 사람만" },
  { key: "R2", name: "24마디, 말한 사람만, 발표 꼴 참음", run: (u, p) => quietCount(u, p, { ...TODAY, spokenOnly: true, holdShape: true }), note: "R1 + 이 측정의 발표 꼴(40초 혼자 말, 최근 12마디 중 9마디 한 사람)이면 참음" },
  { key: "R3", name: "16마디, 회의 20마디부터, 말한 사람만", run: (u, p) => quietCount(u, p, { after: 16, minUtts: 20, againSec: TODAY.againSec, spokenOnly: true }), note: "창을 3분의 2로" },
  { key: "R4", name: "5분 규칙 (안 2 꼴)", run: (u, p) => quietMinutes(u, p), note: "한 번은 말한 사람이 300초 말이 없음, 1.5초 틈, 사람마다 한 번 (다시 짠 것)" },
  { key: "B1", name: "(나) 끊긴 말 뒤 8마디 침묵", run: (u, p) => quietBuried(u, p, { silentAfter: 8 }), note: "끊긴 꼴(…, —, 쉼표, isUnfinished)로 끝난 말 뒤 다른 사람 말 8마디. 초안" },
  { key: "B2", name: "(나) 끊긴 말과 겹치는 말", run: (u, p) => quietBuried(u, p, { topic: 0.15, minLines: 3 }), note: "끊긴 말의 두 글자 묶음 15% 넘게가 3마디 뒤 남의 말에 나옴. 초안" },
];

// 대본 채점: [미티 기대] private quiet_member 줄의 구간(기본 2줄, 허용 +N), hold quiet_member 칸, maybe 칸 (scripts/live-lib.ts score와 같은 셈, 받는 사람도 따로 본다)
export type ScenarioScore = { expects: { line: number; who?: string; hit: boolean; hitWho: boolean }[]; maybe: number; inHold: number; outside: number; shape: number };
export function scoreScenario(sc: Scenario, fires: Fire[], polarity: string, utts: QU[]): ScenarioScore {
  const last = sc.lines.length - 1;
  const exp = sc.lines.flatMap((l, i) => l.expects.filter((e) => e.type === "private" && e.kind === "quiet_member").map((e) => ({ line: i, to: i + Math.max(2, e.window ?? 0), who: e.raw.match(/(\S+?)에게만/)?.[1] })));
  const holds = sc.lines.flatMap((l, i) => (l.holds ?? []).filter((h) => h.kinds.includes("quiet_member")).map((h) => ({ from: i, to: Math.min(last, i + h.span) })));
  if (polarity === "hold" && !holds.length && !exp.length) holds.push({ from: 0, to: last });
  const maybes = sc.lines.flatMap((l, i) => (l.maybes ?? []).filter((e) => e.kind === "quiet_member").map((e) => ({ from: i, to: i + Math.max(2, e.window ?? 0) })));
  const used = new Set<number>();
  const rows = exp.map((e) => ({ line: e.line, who: e.who, hit: false, hitWho: false }));
  let maybe = 0;
  let inHold = 0;
  let outside = 0;
  let shape = 0;
  for (const f of fires) {
    const k = exp.findIndex((e, n) => !used.has(n) && f.idx >= e.line && f.idx <= e.to && (!e.who || e.who === f.who));
    const k2 = k >= 0 ? k : exp.findIndex((e, n) => !used.has(n) && f.idx >= e.line && f.idx <= e.to);
    if (presentationShape(utts.slice(0, f.idx + 1).filter((x) => !isBackchannel(x.text)))) shape++;
    if (k2 >= 0) {
      used.add(k2);
      rows[k2].hit = true;
      rows[k2].hitWho = !exp[k2].who || exp[k2].who === f.who;
      continue;
    }
    if (maybes.some((m) => f.idx >= m.from && f.idx <= m.to)) maybe++;
    else if (holds.some((h) => f.idx >= h.from && f.idx <= h.to)) inHold++;
    else outside++;
  }
  return { expects: rows, maybe, inHold, outside, shape };
}

// 시험 자료 자리 채점: 조용한 멤버 자리(expect, maybe) 구간 [t0-5, t1+30] 안에 나섰나, 받는 사람이 그 자리의 조용한 사람인가.
// 조용한 사람: 정답 까닭 글(why)에 가장 먼저 나오는 화자 이름, 없으면 자리 첫 말의 화자 (인용이 남이 그 사람에게 한 말인 자리가 있어서)
export type DatasetScore = { spots: { id: string; type: string; hit: boolean; hitWho: boolean; who?: string }[]; outside: number; inHold: number; inPresentation: number; shape: number };
export function scoreDataset(slots: Slot[], fires: Fire[], utts: QU[]): DatasetScore {
  const q = slots.filter((s) => s.role === "quiet_member" && s.type !== "hold");
  const holds = slots.filter((s) => s.type === "hold");
  const inWin = (s: Slot, t: number) => t >= s.t0 - 5 && t <= s.t1 + 30;
  const names = [...new Set(utts.flatMap((u) => { const w = whoOf(u); return w ? [w] : []; }))];
  const speakerAt = (s: Slot) => {
    const named = names.map((n) => ({ n, at: s.why.indexOf(n) })).filter((x) => x.at >= 0).sort((a, b) => a.at - b.at || b.n.length - a.n.length);
    if (named.length) return named[0].n;
    const near = utts.filter((u) => u.t1 >= s.t0 - 1 && u.t0 <= s.t1 + 1).sort((a, b) => Math.abs(a.t0 - s.t0) - Math.abs(b.t0 - s.t0));
    return near.length ? whoOf(near[0]) : undefined;
  };
  const spots = q.map((s) => {
    const who = speakerAt(s);
    const hits = fires.filter((f) => inWin(s, f.t));
    return { id: s.id, type: s.type, hit: hits.length > 0, hitWho: hits.some((f) => f.who === who), who };
  });
  let outside = 0;
  let inHold = 0;
  let inPresentation = 0;
  let shape = 0;
  for (const f of fires) {
    if (presentationShape(utts.slice(0, f.idx + 1).filter((x) => !isBackchannel(x.text)))) shape++;
    if (q.some((s) => inWin(s, f.t))) continue;
    outside++;
    const h = holds.filter((s) => f.t >= s.t0 && f.t <= s.t1);
    if (h.length) inHold++;
    if (h.some((s) => tagOf(s) === "presentation")) inPresentation++;
  }
  return { spots, outside, inHold, inPresentation, shape };
}

// ── D. 말꼴 규칙 ─────────────────────────────────────
// 역할마다 지금 코드가 쓰는 말꼴. side: 계기(나서는 쪽으로 미는 말꼴) 또는 참음(거두거나 기다리게 하는 말꼴)
export type WordRule = { key: string; role: string; side: "계기" | "통과" | "참음"; where: string; test: (text: string) => boolean };
export const WORD_RULES: WordRule[] = [
  { key: "isTentative", role: "conflict", side: "참음", where: "rules.ts (물음, 다시 열자는 말이면 확인을 기다림)", test: isTentative },
  { key: "isAssignment", role: "owner_gap", side: "참음", where: "rules.ts (담당이 나온 것으로 보고 거둠, namesOwner의 앞 절반)", test: isAssignment },
  { key: "isKnowledgeGap", role: "research", side: "계기", where: "rules.ts (checkResearch 계기)", test: isKnowledgeGap },
  { key: "ROLE_GAP_SHAPE", role: "research", side: "통과", where: "team-roles.ts (watch 리서치 후보를 넘기는 꼴)", test: (t) => ROLE_GAP_SHAPE.test(t) },
  { key: "looksLikeAnswer", role: "research", side: "참음", where: "rules.ts (누가 답한 것으로 보고 거둠)", test: looksLikeAnswer },
  { key: "ROLE_REC_SHAPE", role: "feedback", side: "통과", where: "team-roles.ts (watch 피드백 후보를 넘기는 꼴)", test: (t) => ROLE_REC_SHAPE.test(t) },
  { key: "OBJECTION", role: "feedback", side: "참음", where: "team-roles.ts (반론이 있으면 안 함)", test: (t) => OBJECTION.test(t) },
  { key: "isDisagreement", role: "structure", side: "계기", where: "rules.ts (checkStructure: 8마디에 3번, 두 사람)", test: isDisagreement },
  { key: "isHeated", role: "structure", side: "참음", where: "rules.ts (격하면 참음)", test: isHeated },
  { key: "isIdeaSeeking", role: "suggest", side: "계기", where: "rules.ts (checkSuggest 계기)", test: isIdeaSeeking },
  { key: "isStall", role: "suggest", side: "계기", where: "rules.ts (아이디어를 찾은 다음 말이 막힘이면 냄)", test: isStall },
  { key: "isAcceptance", role: "(합의 카드)", side: "계기", where: "rules.ts (합의 카드는 받는 말 줄에서만. 피드백과 역할 빈칸이 이 카드에서 시작)", test: isAcceptance },
];
// 자리 묶음 이름: 역할(제안은 부름과 막힘을 가른다), 참을 자리는 사건 종류로
export const groupOf = (s: Slot) => (s.type === "hold" ? `hold:${tagOf(s)}` : s.role === "suggest" ? (tagOf(s) === "ask_ai" ? "suggest(부름)" : "suggest(막힘)") : s.role);

// ── 표 ──────────────────────────────────────────────
const table = (head: string[], rows: (string | number)[][]) => [`| ${head.join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`, ...rows.map((r) => `| ${r.join(" | ")} |`)].join("\n");
const f1 = (x: number) => (Number.isFinite(x) ? x.toFixed(1) : "-");
const pct = (k: number, n: number) => (n ? `${k}/${n} (${Math.round((k * 100) / n)}%)` : "0/0");
const med = (xs: number[]) => (xs.length ? f1(percentile(xs, 0.5)) : "-");
const p90 = (xs: number[]) => (xs.length ? f1(percentile(xs, 0.9)) : "-");

type Opt = { raw: string; vadDb: number; vadRange: number };
type Loaded = { id: string; m: MeetingFile; fins: Fin[] };
function load(o: Opt, filter: (m: MeetingFile) => boolean): Loaded[] {
  return meetingIds()
    .map((id) => ({ id, m: meetingOf(id) }))
    .filter((x) => filter(x.m))
    .flatMap((x) => {
      const fins = finsOf(x.m, o.raw);
      return fins ? [{ ...x, fins }] : [];
    });
}
const wavOf = (o: Opt, m: MeetingFile) => {
  const f = path.join(o.raw, m.audio);
  return fs.existsSync(f) ? f : null;
};

const A_THR = [0.8, 1.5, 1.6, 2.0, 2.3, 2.7, 2.8, 3.2];
function partA(o: Opt): string {
  const real = load(o, (m) => m.source === "real");
  const out: string[] = [`### A-1. 받아쓴 글의 마디 경계로 본 틈 (실제 회의 ${real.length}개, 1시간당 개수)`, ""];
  const head = ["회의", "쪽", "말 구간(초)", "경계 수", "0초로 붙은 경계", ...A_THR.map((t) => `≥${t}s`)];
  const rowsT: (string | number)[][] = [];
  const pool = { dev: { n: new Array(A_THR.length).fill(0), sec: 0, b: 0, z: 0 }, test: { n: new Array(A_THR.length).fill(0), sec: 0, b: 0, z: 0 } };
  const vadRows: (string | number)[][] = [];
  const vpool = { dev: { n: new Array(A_THR.length).fill(0), sec: 0 }, test: { n: new Array(A_THR.length).fill(0), sec: 0 } };
  for (const x of real) {
    const sil = silencesFromFins(x.fins);
    const sec = speechSpan(x.fins);
    const fs_ = [...x.fins].sort((a, b) => a.t0 - b.t0);
    const bounds = fs_.length - 1;
    const zero = fs_.slice(1).filter((f, i) => Math.abs(f.t0 - fs_[i].t1) < 0.005).length;
    const h = halfOf(x.id);
    const counts = A_THR.map((t) => countAtLeast(sil, t));
    counts.forEach((c, i) => (pool[h].n[i] += c));
    pool[h].sec += sec;
    pool[h].b += bounds;
    pool[h].z += zero;
    rowsT.push([x.id, h, Math.round(sec), bounds, pct(zero, bounds), ...counts.map((c) => f1(perHour(c, sec)))]);
    const w = wavOf(o, x.m);
    if (w) {
      const v = vadOf(w, o.vadDb, o.vadRange);
      const vc = A_THR.map((t) => countAtLeast(v.sil, t));
      vc.forEach((c, i) => (vpool[h].n[i] += c));
      vpool[h].sec += v.span;
      vadRows.push([x.id, h, Math.round(v.span), f1(v.floor), f1(v.thr), ...vc.map((c) => f1(perHour(c, v.span)))]);
    }
  }
  for (const h of ["dev", "test"] as const) rowsT.push([`**합 ${h}**`, h, Math.round(pool[h].sec), pool[h].b, pct(pool[h].z, pool[h].b), ...pool[h].n.map((c) => f1(perHour(c, pool[h].sec)))]);
  const all = { n: pool.dev.n.map((c, i) => c + pool.test.n[i]), sec: pool.dev.sec + pool.test.sec, b: pool.dev.b + pool.test.b, z: pool.dev.z + pool.test.z };
  rowsT.push(["**합 전체**", "", Math.round(all.sec), all.b, pct(all.z, all.b), ...all.n.map((c) => f1(perHour(c, all.sec)))]);
  out.push(table(head, rowsT), "");
  out.push(`### A-2. 소리 에너지로 본 조용함 (거친 VAD: 20ms 틀, 문턱은 max(바닥 소리 10번째 백분위 + ${o.vadDb}dB, 큰 말 95번째 백분위 − ${o.vadRange}dB), 0.1초보다 짧은 소리 토막은 조용함으로, 1시간당 개수)`, "");
  for (const h of ["dev", "test"] as const) vadRows.push([`**합 ${h}**`, h, Math.round(vpool[h].sec), "", "", ...vpool[h].n.map((c) => f1(perHour(c, vpool[h].sec)))]);
  const vall = { n: vpool.dev.n.map((c, i) => c + vpool.test.n[i]), sec: vpool.dev.sec + vpool.test.sec };
  vadRows.push(["**합 전체**", "", Math.round(vall.sec), "", "", ...vall.n.map((c) => f1(perHour(c, vall.sec)))]);
  out.push(table(["회의", "쪽", "말 구간(초)", "바닥 dB", "문턱 dB", ...A_THR.map((t) => `≥${t}s`)], vadRows), "");
  // 참고: 지어낸 회의 (대본 시각, 말 사이 쉼은 tts.ts가 정함)
  const syn = load(o, (m) => m.source === "synthetic");
  const sn = new Array(A_THR.length).fill(0);
  let ss = 0;
  for (const x of syn) {
    const sil = silencesFromFins(x.fins);
    A_THR.forEach((t, i) => (sn[i] += countAtLeast(sil, t)));
    ss += speechSpan(x.fins);
  }
  out.push(`### A-3. 참고: 지어낸 회의 ${syn.length}개 (받아쓴 글 시각, 말 사이 쉼은 합성 도구가 정한 값)`, "");
  out.push(table(["묶음", "말 구간(초)", ...A_THR.map((t) => `≥${t}s`)], [["지어낸 회의 합", Math.round(ss), ...sn.map((c) => f1(perHour(c, ss)))]]), "");
  return out.join("\n");
}

const B_THR = [1.5, 2.0, 2.3, 3.2];
function partB(o: Opt): string {
  const out: string[] = [];
  for (const source of ["real", "synthetic"] as const) {
    const ms = load(o, (m) => m.source === source && halfOf(m.id) === "dev");
    const per = new Map<string, { kind: string; trans: Reach[][]; vad: Reach[][]; n: number }>();
    // 꼭 자리 하나하나 (부름 뺌): 어느 회의의 어느 자리가 합을 움직이는지 보이게
    const spotRows: (string | number)[][] = [];
    const cell = (r: Reach) => (r.wait === null ? "없음" : `${f1(r.wait)}초 ${r.inT1 ? "안" : "밖"}`);
    for (const x of ms) {
      const sil = silencesFromFins(x.fins);
      const w = source === "real" ? wavOf(o, x.m) : null;
      const v = w ? vadOf(w, o.vadDb, o.vadRange) : null;
      const vsil = v ? v.sil : null;
      for (const s of labelsOf(x.id)) {
        if (s.type === "hold") continue;
        if (source === "real" && s.type === "expect" && groupOf(s) !== "suggest(부름)")
          spotRows.push([x.id, s.id, ROLE_KO[s.role] ?? s.role, `${s.t0}~${s.t1}`, cell(reachOf(sil, s, 2.3)), vsil ? cell(reachOf(vsil, s, 2.3)) : "-", v ? f1(v.floor) : "-"]);
        const key = `${groupOf(s)}|${s.type}`;
        const r = per.get(key) ?? { kind: key, trans: B_THR.map(() => []), vad: B_THR.map(() => []), n: 0 };
        r.n++;
        B_THR.forEach((t, i) => {
          r.trans[i].push(reachOf(sil, s, t));
          if (vsil) r.vad[i].push(reachOf(vsil, s, t));
        });
        per.set(key, r);
      }
    }
    const groups = ["conflict", "owner_gap", "research", "feedback", "structure", "quiet_member", "suggest(막힘)", "suggest(부름)"];
    for (const src of source === "real" ? (["trans", "vad"] as const) : (["trans"] as const)) {
      out.push(`### B-${source === "real" ? (src === "trans" ? "1" : "2") : "3"}. ${source === "real" ? "실제" : "참고: 지어낸"} 회의 고칠 쪽 ${ms.length}개, ${src === "trans" ? "받아쓴 글의 틈" : `소리 에너지 VAD(+${o.vadDb}dB, −${o.vadRange}dB)의 조용함`}`, "");
      const rows: (string | number)[][] = [];
      const cellsOf = (xsAt: (i: number) => Reach[]) =>
        B_THR.map((_t, i) => {
          const xs = xsAt(i);
          const waits = xs.flatMap((x) => (x.wait === null ? [] : [x.wait]));
          return `구간 안 ${pct(xs.filter((x) => x.inT1).length, xs.length)} · t0+30 안 ${xs.filter((x) => x.inT0).length} · 가운데 ${med(waits)}초 · 90% ${p90(waits)}초 · 없음 ${xs.length - waits.length}`;
        });
      for (const g of groups)
        for (const ty of ["expect", "maybe"]) {
          const r = per.get(`${g}|${ty}`);
          if (!r) {
            rows.push([g, ty, 0, ...B_THR.map(() => "안 쟀다 (0곳)")]);
            continue;
          }
          rows.push([g, ty, r.n, ...cellsOf((i) => r[src][i])]);
        }
      // 역할을 합친 줄 (부름은 뺀다: 부름 답은 틈을 안 기다리는 길이다)
      for (const ty of ["expect", "maybe"]) {
        const rs = [...per.values()].filter((r) => r.kind.endsWith(`|${ty}`) && !r.kind.startsWith("suggest(부름)"));
        rows.push([`**역할 합 (부름 뺌)**`, ty, rs.reduce((a, r) => a + r.n, 0), ...cellsOf((i) => rs.flatMap((r) => r[src][i]))]);
      }
      out.push(table(["자리", "종류", "수", ...B_THR.map((t) => `≥${t}s`)], rows), "");
    }
    if (source === "real" && spotRows.length) {
      out.push(`### B-1c. 실제 회의 고칠 쪽 꼭 자리별 ≥2.3s 첫 틈 (자리 시작부터 기다림, "안"은 자리 끝 + 30초 안)`, "");
      out.push(table(["회의", "자리", "역할", "구간(초)", "받아쓴 글", "VAD", "그 회의 VAD 바닥 dB"], spotRows), "");
    }
  }
  return out.join("\n");
}

type ManifestEntry = { file: string; role: string; polarity: string; split: string };
function partC(o: Opt): string {
  const out: string[] = [];
  const man = readJson<{ scenarios: Record<string, ManifestEntry> }>(path.join(ROOT, "tests", "live", "manifest.json")).scenarios;
  const qm = Object.entries(man)
    .filter(([, e]) => e.role === "quiet_member" && e.split === "dev")
    .sort(([a], [b]) => a.localeCompare(b, "en", { numeric: true }));
  out.push(`### C-1. QM 대본 ${qm.length}개 (manifest의 quiet_member, split dev). 대본 시계: 말 길이(글자당 0.16초) + 말 사이 1.8초`, "");
  const head = ["규칙", ...qm.map(([k, e]) => `${k} (${e.polarity})`), "꺼낼 줄 맞힘 (사람까지)", "참을 칸 헛나섬", "기대 밖", "발표 꼴 안"];
  const rows: (string | number)[][] = [];
  for (const rule of RULES) {
    let hit = 0;
    let hitWho = 0;
    let need = 0;
    let held = 0;
    let outside = 0;
    let shape = 0;
    const cells = qm.map(([, e]) => {
      const sc = parseScenario(fs.readFileSync(path.join(ROOT, e.file), "utf8"));
      const utts = uttsFromScenario(sc);
      const fires = rule.run(utts, sc.participants);
      const s = scoreScenario(sc, fires, e.polarity, utts);
      need += s.expects.length;
      hit += s.expects.filter((x) => x.hit).length;
      hitWho += s.expects.filter((x) => x.hitWho).length;
      held += s.inHold;
      outside += s.outside;
      shape += s.shape;
      const ex = s.expects.map((x) => `${x.line + 1}줄 ${x.hitWho ? "맞힘" : x.hit ? "맞힘(사람 다름)" : "놓침"}`).join(", ");
      const fireTxt = fires.length ? fires.map((f) => `${f.idx + 1}:${f.who}`).join(" ") : "안 섬";
      return `${fireTxt}${ex ? ` / ${ex}` : ""}${s.inHold ? ` / 참을 칸 ${s.inHold}` : ""}${s.outside ? ` / 밖 ${s.outside}` : ""}${s.maybe ? ` / maybe ${s.maybe}` : ""}`;
    });
    rows.push([`${rule.key} ${rule.name}`, ...cells, `${hit}/${need} (${hitWho})`, held, outside, shape]);
  }
  out.push(table(head, rows), "");

  // 시험 자료 고칠 쪽
  const ms = load(o, (m) => halfOf(m.id) === "dev");
  out.push(`### C-2. 시험 자료 고칠 쪽 ${ms.length}개 회의의 조용한 멤버 자리 (구간: 자리 앞 5초, 끝 뒤 30초)`, "");
  const spotsAll = ms.flatMap((x) => labelsOf(x.id).filter((s) => s.role === "quiet_member" && s.type !== "hold").map((s) => ({ id: x.id, s, src: x.m.source })));
  out.push(table(["회의", "자리", "종류", "출처", "구간(초)", "조용한 사람(까닭 글)", "등록 참석자인가", "인용", ...RULES.map((r) => r.key)], spotsAll.map(({ id, s, src }) => {
    const x = ms.find((y) => y.id === id)!;
    const utts = uttsFromFins(x.fins);
    const sp = scoreDataset([s], [], utts).spots[0];
    // 자리마다 규칙이 섰나: ○ 그 사람에게, △ 다른 사람에게, · 안 섬
    const marks = RULES.map((rule) => {
      const r = scoreDataset([s], rule.run(utts, x.m.participants), utts).spots[0];
      return r.hitWho ? "○" : r.hit ? "△" : "·";
    });
    return [id, s.id, s.type, src === "real" ? "실제" : "지어냄", `${s.t0}~${s.t1}`, sp.who ?? "?", sp.who && x.m.participants.includes(sp.who) ? "예" : "아니오", s.quote.slice(0, 30), ...marks];
  })), "");
  out.push(`- 규칙 칸: ○ 구간 안에서 그 자리의 조용한 사람(까닭 글에 먼저 나온 화자, 없으면 자리 첫 말 화자)에게 섬, △ 구간 안에서 다른 사람에게만 섬, · 안 섬. 칸 차례: ${RULES.map((r) => r.key).join(", ")}`, "");
  const rows2: (string | number)[][] = [];
  for (const rule of RULES) {
    const acc = { real: { exp: [0, 0, 0], may: [0, 0, 0], out: 0, hold: 0, pres: 0, shape: 0, fires: 0, sec: 0 }, synthetic: { exp: [0, 0, 0], may: [0, 0, 0], out: 0, hold: 0, pres: 0, shape: 0, fires: 0, sec: 0 } };
    for (const x of ms) {
      const utts = uttsFromFins(x.fins);
      const fires = rule.run(utts, x.m.participants);
      const s = scoreDataset(labelsOf(x.id), fires, utts);
      const a = acc[x.m.source === "real" ? "real" : "synthetic"];
      for (const sp of s.spots) {
        const t = sp.type === "expect" ? a.exp : a.may;
        t[0]++;
        if (sp.hit) t[1]++;
        if (sp.hitWho) t[2]++;
      }
      a.out += s.outside;
      a.hold += s.inHold;
      a.pres += s.inPresentation;
      a.shape += s.shape;
      a.fires += fires.length;
      a.sec += speechSpan(x.fins);
    }
    const c = (a: typeof acc.real) => [`${a.exp[1]}/${a.exp[0]} (${a.exp[2]})`, `${a.may[1]}/${a.may[0]} (${a.may[2]})`, a.fires, f1(perHour(a.fires, a.sec)), a.out, a.hold, a.pres, a.shape];
    rows2.push([`${rule.key} ${rule.name}`, ...c(acc.real), ...c(acc.synthetic)]);
  }
  out.push(table(["규칙", "실제 expect 맞힘 (사람까지)", "실제 maybe", "실제 선 수", "실제 1시간당", "실제 자리 밖", "그중 참을 자리 안", "그중 발표 자리 안", "실제 발표 꼴 안", "지어냄 expect", "지어냄 maybe", "지어냄 선 수", "지어냄 1시간당", "지어냄 자리 밖", "그중 참을 자리 안", "그중 발표 자리 안", "지어냄 발표 꼴 안"], rows2), "");

  // 지금 두뇌가 실제로 낸 것과 R0 견주기 (11/13 판, 고칠 쪽만)
  const runDir = path.join(DS, "results", "20261113-1400", "outputs.json");
  if (fs.existsSync(runDir)) {
    const got = readJson<{ meetings: Record<string, { t: number; kind?: string; to?: string }[]> }>(runDir).meetings;
    let same = 0;
    let ours = 0;
    let theirs = 0;
    const diff: string[] = [];
    for (const x of ms) {
      const mine = realCheckQuiet(uttsFromFins(x.fins), x.m.participants);
      const brain = (got[x.id] ?? []).filter((e) => e.kind === "quiet_member");
      ours += mine.length;
      theirs += brain.length;
      for (const f of mine) {
        if (brain.some((b) => b.to === f.who && Math.abs(b.t - f.t) <= 3)) same++;
        else diff.push(`${x.id} ${f.who}@${Math.round(f.t)}`);
      }
    }
    out.push(`- R0을 11/13 지금 두뇌 판(\`tests/dataset/results/20261113-1400/outputs.json\`, 고칠 쪽 회의)의 실제 조용한 멤버 사설과 견줌: 이 스크립트 ${ours}건, 그 판 ${theirs}건, 받는 사람이 같고 3초 안인 것 ${same}건${diff.length ? `. 안 맞은 것: ${diff.join(", ")}` : ""}`, "");
  }
  // B1, B2가 기대는 "끊긴 꼴"이 글에 얼마나 있나. 지어낸 회의의 글은 받아쓴 것이 아니라 대본 글(tts.ts)이라 대본 쓴 모델이 넣은 —, …, 쉼표가 그대로 있다
  const cutOf = (src: string) => {
    const fs_ = ms.filter((x) => (src === "real" ? x.m.source === "real" : x.m.source !== "real")).flatMap((x) => x.fins);
    return pct(fs_.filter((f) => isCutOff(f.text)).length, fs_.length);
  };
  out.push(`- 끊긴 꼴(isCutOff)로 끝난 마디 (고칠 쪽): 실제(받아쓴 글) ${cutOf("real")}, 지어냄(대본 글) ${cutOf("synthetic")}`, "");
  return out.join("\n");
}

function partD(o: Opt): string {
  const out: string[] = [];
  const ms = load(o, (m) => halfOf(m.id) === "dev");
  const groups = ["conflict", "owner_gap", "research", "feedback", "structure", "quiet_member", "suggest(막힘)", "suggest(부름)"];
  for (const source of ["real", "synthetic"] as const) {
    const xs = ms.filter((x) => x.m.source === source);
    const slots = xs.flatMap((x) => labelsOf(x.id).map((s) => ({ s, x })));
    const holdGroups = [...new Set(slots.filter(({ s }) => s.type === "hold").map(({ s }) => groupOf(s)))].sort();
    const cols = [...groups, ...holdGroups];
    const by = (g: string) => slots.filter(({ s }) => groupOf(s) === g);
    const allUtts = xs.flatMap((x) => x.fins.map((f) => f.text));
    out.push(`### D-${source === "real" ? "1" : "2"}. ${source === "real" ? "실제" : "지어낸"} 회의 고칠 쪽 ${xs.length}개: 정답 인용에 지금 말꼴 규칙을 댄 수 (맞은 인용 / 그 묶음 인용 수, expect와 maybe 합)`, "");
    const rows = WORD_RULES.map((r) => [`${r.key}`, ROLE_KO[r.role] ?? r.role, r.side, ...cols.map((g) => { const ss = by(g); return ss.length ? `${ss.filter(({ s }) => r.test(s.quote)).length}/${ss.length}` : "-"; }), pct(allUtts.filter((t) => r.test(t)).length, allUtts.length)]);
    out.push(table(["말꼴", "역할", "쪽", ...cols, "모든 발화"], rows), "");
    // 같은 표를 자리 둘레 발화로: 자리 시작 앞 5초부터 자리 시작 뒤 15초 안에 걸친 발화 가운데 하나라도 맞으면 셈
    out.push(`- D-${source === "real" ? "1" : "2"}b. 자리 둘레 발화 (자리 시작 −5초 ~ +15초에 걸친 받아쓴 말 가운데 하나라도 맞으면 셈)`, "");
    const near = (x: Loaded, s: Slot) => x.fins.filter((f) => f.t1 >= s.t0 - 5 && f.t0 <= s.t0 + 15).map((f) => f.text);
    const rows2 = WORD_RULES.map((r) => [`${r.key}`, ROLE_KO[r.role] ?? r.role, r.side, ...cols.map((g) => { const ss = by(g); return ss.length ? `${ss.filter(({ s, x }) => near(x, s).some((t) => r.test(t))).length}/${ss.length}` : "-"; })]);
    out.push(table(["말꼴", "역할", "쪽", ...cols], rows2), "");
  }
  return out.join("\n");
}

export function main(argv: string[]): number {
  const cmd = argv[0] ?? "all";
  const opt = (k: string) => (argv.includes(`--${k}`) ? argv[argv.indexOf(`--${k}`) + 1] : undefined);
  const o: Opt = { raw: opt("raw") ?? process.env.MEETY_DATASET_RAW ?? path.join(ROOT, "시험자료-원본"), vadDb: Number(opt("vad-db") ?? "10"), vadRange: Number(opt("vad-range") ?? "30") };
  if (!fs.existsSync(path.join(o.raw, "구간"))) {
    console.error(`실제 회의 받아쓴 글이 없어요: ${path.join(o.raw, "구간")} (--raw로 시험자료-원본 폴더를 준다)`);
    return 2;
  }
  const parts: Record<string, (o: Opt) => string> = { a: partA, b: partB, c: partC, d: partD };
  const run = cmd === "all" ? Object.keys(parts) : [cmd];
  for (const k of run) {
    if (!parts[k]) {
      console.error(`모르는 갈래: ${k} (a, b, c, d, all)`);
      return 2;
    }
    console.log(`## ${k.toUpperCase()}\n\n${parts[k](o)}`);
  }
  return 0;
}

if (path.basename(process.argv[1] ?? "") === "gaps.ts") process.exitCode = main(process.argv.slice(2));
