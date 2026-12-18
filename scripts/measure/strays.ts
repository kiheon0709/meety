// 고칠 쪽 기준선의 헛나섬과 기대 밖을 일곱 역할 모두에 대해 책상에서 가른다 (주기 1, 돈 0). 결과는 docs/pipeline/cycles/c01/diag-strays.md.
// 모델을 부르지 않고 웹을 쓰지 않는다. 시계도 안 읽는다. 같은 입력이면 같은 출력이다.
//   npx tsx scripts/measure/strays.ts --all <baseline-c00.json> --listed <baseline-c00-listed.json> [--root <저장소>] [--json]
//     --all     역할 일곱을 모두 켜고 돈 판 (eval-format.md의 meety.eval.v1)
//     --listed  대본에 적힌 역할만 켜고 돈 판 (같은 꼴). 없으면 그 표는 "안 쟀다"
//     --root    대본과 공간 자료 사본을 읽을 저장소 뿌리 (기본은 지금 폴더)
//     --json    표 대신 줄마다의 판정을 JSON으로 (글은 빼고)
// 규율: 결과 파일의 글(모델이 쓴 말)과 대본의 말은 판정에만 쓰고 내보내지 않는다. 내보내는 것은 대본 이름, 역할, 줄 번호, 꼴, 수, 코드뿐이다.
// 대본은 결과 파일에 적힌 고칠 쪽 파일만 읽는다. 홀드아웃은 읽지 않는다.
import fs from "node:fs";
import path from "node:path";
import { TARGET } from "../../src/lib/live/floor";
import { dialFrom } from "../../src/lib/live/roles";
import { hasWakeWord, isBackchannel, isEndPhrase, looksLikeAnswer, overlap } from "../../src/lib/live/rules";
import { parseScenario, speechSec, type Scenario } from "../../src/lib/live/scenario";

// ── 결과 파일의 꼴 (scripts/live-lib.ts EvalJson에서 여기서 쓰는 칸만) ─────────────
export interface EvalRow {
  line: number;
  slot: string; // expect | maybe | hold
  type: string;
  kind: string | null;
  ok: boolean;
  note: string | null;
  got: string | null;
  formOk?: boolean;
  gotType?: string | null;
}
export interface EvalStray {
  line: number;
  type: string;
  kind: string | null;
  offense: boolean;
  text: string;
}
export interface EvalRun {
  run: number;
  rows: EvalRow[];
  strays: EvalStray[];
}
export interface EvalScenario {
  name: string;
  file: string;
  role: string;
  polarity: string;
  split: string;
  runs: EvalRun[];
  skipped?: string;
}
export interface EvalFile {
  head?: string;
  opts?: { repeat?: number; allRoles?: boolean };
  aborted?: string;
  scenarios: EvalScenario[];
}

export const ROLES7 = ["conflict", "owner_gap", "research", "feedback", "structure", "quiet_member", "suggest"] as const;
export type Role = (typeof ROLES7)[number];
export const ROLE_KO: Record<string, string> = { conflict: "어긋남 짚기", owner_gap: "역할 빈칸", research: "리서치 카드", feedback: "피드백", structure: "갈등 구조 제안", quiet_member: "조용한 멤버", suggest: "제안·추천", answer: "부르면 답하기" };
const isRole = (k: string | null | undefined): k is Role => !!k && (ROLES7 as readonly string[]).includes(k);

// ── 대본 둘레 ──────────────────────────────────────────────
export interface Ctx {
  name: string;
  scRole: string;
  sc: Scenario;
  participants: number;
  solo: boolean;
  dial: number;
  listedRoles: string[]; // 제 역할만 켠 판에서 켠 역할 (live-eval.ts: 대본의 roles, 없으면 conflict)
}
export function ctxOf(name: string, scRole: string, sc: Scenario): Ctx {
  const dial = dialFrom({ mode: sc.mode, intensity: sc.intensity }).participation;
  return { name, scRole, sc, participants: sc.participants.length, solo: sc.participants.length === 1, dial, listedRoles: sc.roles ?? ["conflict"] };
}

// ── 줄 하나 (헛나섬 또는 기대 밖) ─────────────────────────────
// 헛나섬은 참을 칸의 줄이고 나선 꼴과 줄은 결과 파일에 없다. 칸의 시작 줄을 줄로 쓰고 끝 줄을 to에 둔다
export interface Item {
  scenario: string;
  scRole: string;
  run: number;
  slot: "false" | "stray";
  role: Role;
  line: number;
  to: number;
  form: string; // speak | hand_raise | show | private | voice? (헛나섬에서 소리나 손을 못 가름) | ?
  offense: boolean | null;
  text: string; // 판정에만 쓴다. 내보내지 않는다
}
export function itemsOf(ev: EvalFile): Item[] {
  const out: Item[] = [];
  for (const s of ev.scenarios)
    for (const r of s.runs) {
      for (const x of r.rows) {
        if (x.slot !== "hold" || x.ok || !isRole(x.kind)) continue;
        const span = x.note?.match(/^(\d+)~(\d+)줄$/);
        const to = span ? Number(span[2]) : x.line;
        out.push({ scenario: s.name, scRole: s.role, run: r.run, slot: "false", role: x.kind, line: x.line, to, form: formFromText(x.kind, x.got ?? ""), offense: null, text: x.got ?? "" });
      }
      for (const x of r.strays) if (isRole(x.kind)) out.push({ scenario: s.name, scRole: s.role, run: r.run, slot: "stray", role: x.kind, line: x.line, to: x.line, form: x.type, offense: x.offense, text: x.text });
    }
  return out.sort(itemOrder);
}
const itemOrder = (a: Item, b: Item) => ROLES7.indexOf(a.role) - ROLES7.indexOf(b.role) || a.scenario.localeCompare(b.scenario) || a.slot.localeCompare(b.slot) || a.line - b.line || a.run - b.run;

// 헛나섬 줄은 꼴이 없다. 코드가 박은 카드 제목이 있으면 카드로 안다 (team-roles.ts, proactive.ts, web.ts, lookup.ts)
const CARD_TITLE = /^(미티의 제안|미티 생각|웹에서 찾음 ·|노션에서 찾음 ·)/;
export function formFromText(role: string, text: string): string {
  if (CARD_TITLE.test(text) || text.includes(" / ")) return "show"; // 글 카드는 제목과 줄을 " / "로 잇는다 (live-lib.ts evText)
  if (role === "quiet_member") return "private";
  if (role === "structure" && !text.includes(" / ")) return "show?"; // 비교 카드의 글은 제목뿐이다 (evText). 손 미리보기일 수도 있어 물음표
  return "voice?";
}

// ── 1. 길 (코드가 박은 글꼴로 가른다) ───────────────────────────
// 줄에 남은 꼴과 글만 본다. 글꼴로 못 가르는 길은 "못 가름"으로 두고 없는 칸을 MISSING에 적는다
export const PATH_KO: Record<string, string> = {
  "conflict.template": "watch 어긋남 → 틀 문장 소리",
  "conflict.hand": "watch 어긋남 → 손 (다이얼, 묶음 판단, 낮춤 가운데 못 가름)",
  "conflict.model": "watch 어긋남 → 모델 문장",
  "owner_gap.card": "합의 카드 길 (watchOwnerGap)",
  "owner_gap.watch_role": "watch 역할 후보 길 (onRoleCandidates, ownerGapLine)",
  "owner_gap.other": "못 가름",
  "research.plan": "먼저 꺼내기 LOOKUP 카드 (plan)",
  "research.web": "웹 찾기 카드",
  "research.notion": "노션 찾기 카드",
  "research.human_title": "사람 말이 제목인 카드 (말꼴 계기 checkResearch 또는 웹 물음)",
  "research.watch_role": "watch 역할 후보 카드 (모델 글이 제목)",
  "research.voice": "리서치 소리 (다이얼 8 이상)",
  "feedback.any": "피드백 문장 (합의 카드 watchFeedback 또는 watch 역할 후보, 못 가름)",
  "structure.card": "비교 카드 (checkStructure 또는 watch 역할 후보, 못 가름)",
  "structure.voice": "갈등 구조 소리나 손",
  "quiet_member.private": "checkQuiet 사설",
  "suggest.opening": "여는 말 (openMeeting → plan)",
  "suggest.card": "제안 카드 (checkSuggest 또는 watch 역할 후보 → suggest())",
  "suggest.plan_card": "먼저 꺼내기 카드 (plan)",
  "suggest.plan_voice": "먼저 꺼내기 소리 (plan: 조용함, 토론 고리, 1:1 가운데 못 가름)",
  "suggest.voice_unknown": "먼저 꺼내기 소리 (여는 말인지 줄을 몰라 못 가름)",
};
const OWNER_CARD = /^방금 정한 .+ 건은 누가 맡을까요\?$/;
const OWNER_ROLE = /누가[^?]*(맡을까요|할까요|하실래요)\??$/;
const CONFLICT_TPL = /^잠깐만요,.*그대로 갈까요, 바꿀까요\?$/;
const titleOf = (text: string) => text.split(" / ")[0] ?? "";
// 리서치 카드 제목은 물음 글이고 40자 넘으면 39자와 "…"다 (team-roles.ts research)
function titleIsLine(title: string, ctx: Ctx | undefined): boolean {
  if (!ctx || !title) return false;
  return ctx.sc.lines.some((l) => l.text === title || (title.endsWith("…") && title.length === 40 && l.text.startsWith(title.slice(0, 39))));
}
export function pathOf(it: Pick<Item, "role" | "form" | "line" | "text" | "slot">, ctx?: Ctx): string {
  const t = it.text;
  switch (it.role) {
    case "conflict":
      return CONFLICT_TPL.test(t) ? "conflict.template" : it.form === "hand_raise" ? "conflict.hand" : "conflict.model";
    case "owner_gap":
      return OWNER_CARD.test(t) ? "owner_gap.card" : OWNER_ROLE.test(t) ? "owner_gap.watch_role" : "owner_gap.other";
    case "research": {
      const title = titleOf(t);
      if (it.form === "speak" || it.form === "hand_raise") return "research.voice";
      if (title === "미티 생각") return "research.plan";
      if (title.startsWith("웹에서 찾음 ·")) return "research.web";
      if (title.startsWith("노션에서 찾음 ·")) return "research.notion";
      return titleIsLine(title, ctx) ? "research.human_title" : "research.watch_role";
    }
    case "feedback":
      return "feedback.any";
    case "structure":
      return it.form === "show" || it.form === "show?" ? "structure.card" : "structure.voice";
    case "quiet_member":
      return "quiet_member.private";
    case "suggest": {
      const title = titleOf(t);
      if (title === "미티의 제안") return "suggest.card";
      if (title === "미티 생각") return "suggest.plan_card";
      if (it.slot === "stray" && it.line === 0) return "suggest.opening";
      return it.slot === "false" ? "suggest.voice_unknown" : "suggest.plan_voice";
    }
  }
}

// ── 자리 (여는 때, 첫머리, 부름 바로 뒤, 끝, 중간) ────────────────────
export const POS_KO: Record<string, string> = { opening: "여는 때 (첫 말 전)", head: "첫머리 (1~2줄)", after_call: "부름 바로 뒤 (부름 줄부터 2줄 안)", closing: "끝 (마지막 2줄이나 끝 말 둘레)", mid: "중간" };
export const POS_ORDER = ["opening", "head", "after_call", "closing", "mid"];
export function positionOf(line: number, ctx: Ctx): string {
  if (line <= 0) return "opening";
  const lines = ctx.sc.lines;
  const n = lines.length;
  const at = (i: number) => lines[i - 1]?.text ?? "";
  for (let c = Math.max(1, line - 2); c <= Math.min(n, line); c++) if (hasWakeWord(at(c))) return "after_call";
  if (line >= n - 1 || [line - 1, line].some((i) => i >= 1 && isEndPhrase(at(i)))) return "closing";
  if (line <= 2) return "head";
  return "mid";
}

// ── 2. 판 사이 되풀이 ─────────────────────────────────────────
// 같은 대본, 같은 역할, 같은 칸(헛나섬/기대 밖)에서 같은 줄(엄격), ±2줄(느슨)에 몇 판이 나섰나
export function repeatOf(it: Item, all: Item[], runs: number): { strict: number; loose: number; runs: number } {
  const same = all.filter((x) => x.scenario === it.scenario && x.role === it.role && x.slot === it.slot);
  const strict = new Set(same.filter((x) => x.line === it.line).map((x) => x.run)).size;
  const loose = new Set(same.filter((x) => Math.abs(x.line - it.line) <= 2).map((x) => x.run)).size;
  return { strict, loose, runs };
}
export const repeatClass = (r: { strict: number; loose: number; runs: number }) => (r.strict >= r.runs ? "all_same" : r.loose >= r.runs ? "all_near" : r.loose >= 2 ? "two" : "one");
export const REPEAT_KO: Record<string, string> = { all_same: "세 판 모두 같은 줄", all_near: "세 판 모두 ±2줄", two: "두 판", one: "한 판" };

// ── 3. 제 역할만 켠 판 ─────────────────────────────────────────
// 그 판에 같은 역할의 헛나섬이나 기대 밖이 같은 자리(±2줄, 칸이면 칸 안)에 있으면 "남음"
export function listedOf(it: Item, listed: EvalFile | null, ctx: Ctx | undefined): string {
  if (!listed) return "none";
  const s = listed.scenarios.find((x) => x.name === it.scenario);
  if (!s || s.skipped || !s.runs.length) return "not_run";
  const on = (ctx?.listedRoles ?? []).includes(it.role);
  const near = s.runs.some((r) => r.strays.some((x) => x.kind === it.role && x.line >= it.line - 2 && x.line <= it.to + 2) || r.rows.some((x) => x.slot === "hold" && !x.ok && x.kind === it.role && x.line <= it.to + 2 && holdTo(x) >= it.line - 2));
  return near ? (on ? "kept_on" : "kept_off") : on ? "gone_on" : "gone_off";
}
const holdTo = (x: EvalRow) => Number(x.note?.match(/~(\d+)줄$/)?.[1] ?? x.line);
export const LISTED_KO: Record<string, string> = {
  kept_on: "남음 (그 역할이 켜진 판)",
  kept_off: "남음 (그 역할을 껐는데도 나섬)",
  gone_on: "사라짐 (그 역할이 켜진 판)",
  gone_off: "사라짐 (그 역할이 꺼진 판)",
  not_run: "안 쟀다 (예산으로 못 돌린 대본)",
  none: "안 쟀다 (파일 없음)",
};

// ── 4. 어디서 온 말인가 (역할 빈칸, 어긋남 짚기) ─────────────────────
// 나선 글에서 코드가 붙인 틀을 떼고, 남은 낱말이 어디에 있나를 두 글자 묶음 겹침(rules.ts overlap)으로 본다.
// 견주는 곳: 제 대본의 방금 줄(닻과 앞 두 줄), 제 대본 전체, 저장소에 있는 공간 자료 사본(data/transcripts, 대본이 묶는 자료), 다른 고칠 쪽 대본
const STRIP: RegExp[] = [
  /^방금\s*(나온|정한)\s*/,
  /\s*건은 누가 맡을까요\?$/,
  /[,，]?\s*누가 언제 맡을까요\??$/,
  /누가\s*언제(까지)?/g,
  /담당자?(와|과|를|를|가|는)?/g,
  /정하기|정해야\s*(하는데|한다)?|맡을\s*사람|아직|없음|없다/g,
  /^잠깐만요,\s*/,
  /그대로 갈까요, 바꿀까요\?$/,
  /회의에서|에\s*따르면|정했어요|했어요|이에요|예요/g,
];
export function topicOf(text: string): string {
  let t = text;
  for (const re of STRIP) t = t.replace(re, " ");
  return t.replace(/\s+/g, " ").trim();
}
export interface Corpus {
  space: { src: string; text: string }[]; // 공간 자료 사본: 세 줄 창
  scen: Map<string, string[]>; // 대본마다 세 줄 창 (머리말 포함)
}
const windows = (lines: string[], k = 3) => (lines.length <= k ? [lines.join(" ")] : lines.slice(0, lines.length - k + 1).map((_, i) => lines.slice(i, i + k).join(" ")));
export function scenWindows(sc: Scenario): string[] {
  return [sc.title, ...sc.agenda.map((a) => `${a.title} ${a.expected.join(" ")}`), ...windows(sc.lines.map((l) => l.text))];
}
const best = (topic: string, texts: string[]) => texts.reduce((m, x) => Math.max(m, overlap(topic, x)), 0);
export const ORIGIN_KO: Record<string, string> = {
  near: "방금 줄에 가장 잘 맞음 (닻과 앞 두 줄)",
  own: "제 대본 다른 자리에 가장 잘 맞음",
  space: "공간 자료 사본에 가장 잘 맞음",
  other: "다른 대본에 가장 잘 맞음",
  none: "어디에도 바닥값 아래",
};
// 겹침 점수 넷 (방금 줄, 제 대본, 공간 자료 사본, 다른 대본)
export function originScores(it: Pick<Item, "text" | "line" | "to">, ctx: Ctx, corpus: Corpus): { near: number; own: number; space: number; other: number } {
  const topic = topicOf(it.text);
  const lines = ctx.sc.lines.map((l) => l.text);
  const near = overlap(topic, lines.slice(Math.max(0, it.line - 3), Math.max(it.line, it.to)).join(" "));
  const own = Math.max(near, best(topic, scenWindows(ctx.sc)));
  const space = best(topic, corpus.space.map((x) => x.text));
  let other = 0;
  for (const [name, ws] of corpus.scen) if (name !== ctx.name) other = Math.max(other, best(topic, ws));
  return { near, own, space, other };
}
// 가장 잘 맞는 곳. 같으면 제 대본 쪽을 고른다 (공간 쪽이라고 말하려면 더 잘 맞아야 한다). 넷 다 바닥값 아래면 none
export function originOf(s: { near: number; own: number; space: number; other: number }, floor: number): string {
  if (Math.max(s.near, s.own, s.space, s.other) < floor) return "none";
  const out = Math.max(s.space, s.other);
  if (s.near >= out) return "near";
  if (s.own >= out) return "own";
  return s.space >= s.other ? "space" : "other";
}
// 어긋남 짚기가 댄 기록: 틀 문장과 모델 문장은 회의 기록이면 "N월 N일 회의"를 적는다(conflict.ts conflictSpeech). 아니면 자료 사본 가운데 가장 잘 맞는 것
export const LEDGER_CITE = /\d+월\s*\d+일\s*회의/;
export function citedOf(it: Pick<Item, "text">, ctx: Ctx, corpus: Corpus): string {
  if (LEDGER_CITE.test(it.text)) return "ledger";
  const topic = topicOf(it.text);
  let top = { src: "", s: 0 };
  for (const x of corpus.space) {
    if (x.src === "ledger") continue;
    const s = overlap(topic, x.text);
    if (s > top.s) top = { src: x.src, s };
  }
  if (top.s < 0.3) return "none";
  return ctx.sc.docHints.includes(top.src) ? "own_doc" : "other_doc";
}
export const CITED_KO: Record<string, string> = { ledger: "팀 회의 기록 (모든 대본이 같이 쓰는 원장)", own_doc: "이 대본이 묶은 자료", other_doc: "이 대본이 안 묶은 자료", none: "사본에서 못 찾음 (겹침 0.3 아래)" };
// 역할 빈칸이 물은 것이 할 일인가, 아직 정하는 중인 거리인가 (코드 판정이 아니라 글꼴로 어림)
export const DECIDING = /정하기|정할지|할지|vs|정해야|확정|고르|결정|정하고|미룸|미루/;

// ── 5. target.md에 정해 둔 규칙을 줄에 다시 대 보기 ───────────────────
// 시각이 결과 파일에 없어서 대본 시계로 어림한다 (runScenario 기본값: 속도 2, 쉼 1.2초, 바쁘면 4초까지, 침묵 줄, 미티 말 시간).
// 어림의 아래 끝과 위 끝이 같은 답을 낼 때만 센다. 다르면 "안 쟀다"
export interface Clock {
  lo: number[]; // 줄마다 사람 말이 시작하는 때(초), 아래 끝
  hi: number[]; // 위 끝
  end: number; // 회의 끝, 위 끝
}
export function clockOf(sc: Scenario, meetySpeechSec: number): Clock {
  const lo: number[] = [];
  const hi: number[] = [];
  let a = (sc.leadPauseMs ?? 0) / 1000;
  let b = a + meetySpeechSec;
  for (const l of sc.lines) {
    lo.push(a);
    hi.push(b);
    const d = speechSec(l.text) / 2;
    const p = (l.pauseAfterMs ?? 0) / 1000;
    a += d + 1.2 + p;
    b += d + 4.0 + p + (p ? 1.8 : 0);
  }
  return { lo, hi, end: b };
}
// 행동 하나가 일어났을 수 있는 때. 소리와 손은 그 줄 말이 끝난 뒤부터 세 줄 뒤까지(낡음), 카드와 사설은 그 줄 안
function spanOf(line: number, form: string, ck: Clock): [number, number] {
  const n = ck.lo.length;
  const i = Math.max(1, line);
  const start = ck.lo[Math.min(n, i) - 1] ?? 0;
  const voice = form === "speak" || form === "hand_raise" || form === "voice?";
  const j = Math.min(n, i + (voice ? 3 : 1));
  const stop = j >= n ? ck.end : ck.hi[j];
  return [line <= 0 ? 0 : start, line <= 0 ? (ck.hi[0] ?? 0) : stop];
}
export interface Act {
  key: string; // 줄이면 Item 순번, 맞힘이면 "hit:…"
  line: number;
  form: string;
  sound: boolean | "maybe"; // 스스로 내는 소리 (역할의 speak). 꼴을 모르는 헛나섬은 maybe
  visible: boolean; // 몰림 막이가 세는 것 (역할의 speak, 손, 카드). 사설과 부름 답은 안 센다
  hit?: Role;
}
// 판 하나의 나섬을 모은다: 맞힘(꼴을 아는 것), maybe 나섬, 기대 밖 전부(역할 밖 카드 포함). 부름 답의 줄도 따로
export function actsOf(run: EvalRun, items: { item: Item; key: string }[]): { acts: Act[]; answers: number[]; meetySpeechSec: number } {
  const acts: Act[] = [];
  const answers: number[] = [];
  let speech = 0;
  const say = (t: string | null) => (speech += ((t ?? "").replace(/\s/g, "").length * 0.16) / 2);
  run.rows.forEach((x, k) => {
    if (x.slot === "expect" && x.ok && isRole(x.kind)) {
      const form = x.gotType ?? x.type;
      acts.push({ key: `hit:${k}`, line: x.line, form, sound: form === "speak", visible: form !== "private", hit: x.kind });
      if (form === "speak") say(x.got);
    }
    if (x.slot === "expect" && x.ok && x.type === "speak" && x.kind === "answer") answers.push(x.line);
    if (x.slot === "expect" && x.ok && x.type === "speak") say(x.got);
    if (x.slot === "maybe" && x.note === "나섬" && isRole(x.kind)) acts.push({ key: `maybe:${k}`, line: x.line, form: x.type, sound: false, visible: x.type !== "private" });
  });
  run.strays.forEach((x, k) => {
    if (x.type === "speak") say(x.text);
    if (x.type === "speak" && x.kind === "answer") answers.push(x.line);
    if (isRole(x.kind)) return;
    if (x.type === "show") acts.push({ key: `other:${k}`, line: x.line, form: "show", sound: false, visible: true });
  });
  for (const { item, key } of items) acts.push({ key, line: item.line, form: item.form, sound: item.form === "speak" ? true : item.form === "voice?" ? "maybe" : false, visible: item.form !== "private" });
  return { acts, answers: answers.sort((a, b) => a - b), meetySpeechSec: speech };
}
// 몰림 막이(2분에 3개)와 소리 상한(30분에 다이얼별 횟수). 앞선 것이 확실한 것만 세고, 앞서는지 모르는 것은 "어쩌면"으로 센다
export function quotaOf(acts: Act[], ck: Clock, dial: number): Map<string, { burst: "save" | "keep" | "unknown"; cap: "lower" | "keep" | "unknown" }> {
  const burst = TARGET.burst!;
  const cap = TARGET.soundCap!;
  const capN = cap.byDial.find(([d]) => dial >= d)?.[1] ?? 0;
  const span = new Map(acts.map((a) => [a.key, spanOf(a.line, a.form, ck)]));
  const order = [...acts].sort((a, b) => span.get(a.key)![0] - span.get(b.key)![0] || a.line - b.line || a.key.localeCompare(b.key));
  const out = new Map<string, { burst: "save" | "keep" | "unknown"; cap: "lower" | "keep" | "unknown" }>();
  const saved = new Set<string>();
  for (const a of order) {
    const [alo, ahi] = span.get(a.key)!;
    let sureB = 0;
    let maybeB = 0;
    let sureS = 0;
    let maybeS = 0;
    for (const b of order) {
      if (b === a) continue;
      const [blo, bhi] = span.get(b.key)!;
      const surelyBefore = bhi < alo;
      const maybeBefore = blo < ahi;
      if (!maybeBefore) continue;
      if (a.visible && b.visible && !saved.has(b.key)) {
        if (surelyBefore && ahi - blo < burst.windowMs / 1000 && out.get(b.key)?.burst === "keep") sureB++;
        if (alo - bhi < burst.windowMs / 1000) maybeB++;
      }
      if (a.sound && b.sound) {
        if (surelyBefore && b.sound === true && ahi - blo < cap.windowMs / 1000 && out.get(b.key)?.cap === "keep") sureS++;
        if (alo - bhi < cap.windowMs / 1000) maybeS++;
      }
    }
    const bv = !a.visible ? "keep" : sureB >= burst.max ? "save" : maybeB < burst.max ? "keep" : "unknown";
    if (bv === "save") saved.add(a.key);
    const cv = !a.sound ? "keep" : sureS >= capN ? (a.sound === true ? "lower" : "unknown") : maybeS < capN ? "keep" : "unknown";
    out.set(a.key, { burst: bv, cap: cv });
  }
  return out;
}
// 발표 꼴: 최근 진짜 말 10개 가운데 한 사람 몫 0.7 이상(참석자 셋 이상일 때만, 15-8), 또는 한 사람이 40초 넘게 이어 말함
export function presentationOf(line: number, ctx: Ctx, with158 = true): "save" | "keep" {
  const p = TARGET.presentation!;
  const upto = ctx.sc.lines.slice(0, Math.max(0, line)).filter((l) => !isBackchannel(l.text));
  const win = upto.slice(-p.shareWindowUtts);
  if (win.length >= p.shareWindowUtts && (!with158 || ctx.participants >= p.shareMinParticipants)) {
    const c = new Map<string, number>();
    for (const l of win) c.set(l.speaker, (c.get(l.speaker) ?? 0) + 1);
    if (Math.max(...c.values()) / win.length >= p.share) return "save";
  }
  // 이어 말한 시간: 그 줄까지 같은 화자의 줄을 거슬러 더한다 (아래 끝: 말 길이와 쉼 1.2초)
  const lines = ctx.sc.lines.slice(0, Math.max(0, line));
  const who = lines.at(-1)?.speaker;
  let sec = 0;
  for (let i = lines.length - 1; i >= 0 && lines[i].speaker === who; i--) sec += speechSec(lines[i].text) / 2 + 1.2;
  return who && sec * 1000 >= p.monologueMs ? "save" : "keep";
}
// 부름에 답한 뒤 사람 발언 셋 동안 스스로 내는 소리와 손 금지 (설정 대답은 부름 답이 아니다, 15-7). 1:1은 카드로 내리기만 한다
export function postAnswerOf(it: Pick<Item, "line" | "form">, answers: number[], ctx: Ctx): "block" | "card" | "keep" | "unknown" | "na" {
  if (!(it.form === "speak" || it.form === "hand_raise" || it.form === "voice?")) return "na";
  const a = answers.filter((x) => x <= it.line).at(-1);
  if (a === undefined) return "keep";
  if (a === it.line) return "unknown"; // 같은 줄이면 답과 이 후보 가운데 무엇이 먼저인지 모른다
  const n = ctx.sc.lines.slice(a, it.line).filter((l) => !isBackchannel(l.text)).length;
  if (n >= TARGET.postAnswerUtts!) return "keep";
  return ctx.solo ? "card" : "block";
}
// 어긋남 짚기의 자기 수리: 닻 뒤 세 발언에 짚을 내용이 다시 나오면 짚지 않는다 (5절 60%, 두 글자 묶음으로 어림)
export const REPAIR_MIN = 0.6;
export function repairScore(text: string, line: number, ctx: Ctx): number {
  const after = ctx.sc.lines.slice(Math.max(0, line), Math.max(0, line) + 3).map((l) => l.text).join(" ");
  return after ? overlap(topicOf(text), after) : 0;
}
export function selfRepairOf(text: string, line: number, ctx: Ctx): "drop" | "keep" {
  return repairScore(text, line, ctx) >= REPAIR_MIN ? "drop" : "keep";
}
// 리서치 answered_by_human: 닻 뒤 사람 발언 두 개 안에 답 꼴(rules.ts looksLikeAnswer)이 있나
export function answeredOf(line: number, ctx: Ctx): "hold" | "keep" {
  const after = ctx.sc.lines.slice(Math.max(0, line)).filter((l) => !isBackchannel(l.text)).slice(0, 2);
  return after.some((l) => looksLikeAnswer(l.text)) ? "hold" : "keep";
}
// 결정 D3 꼴 표(MEETY_FORMS=v2, S9): 기본은 손, 역할 빈칸은 카드, 소리는 부름과 원장 어긋남만
export function formsV2Of(it: Pick<Item, "role" | "form">): { form: string; offense: boolean | null } {
  if (it.form === "show" || it.form === "show?" || it.form === "private") return { form: it.form, offense: false };
  if (it.role === "owner_gap") return { form: "show", offense: false };
  if (it.role === "conflict") return { form: it.form, offense: it.form === "voice?" ? null : true };
  return { form: "hand_raise", offense: true };
}

// ── 판정 모으기 ───────────────────────────────────────────────
export interface Judged {
  item: Item;
  path: string;
  pos: string;
  repeat: string;
  listed: string;
  origin?: string; // 역할 빈칸, 어긋남 짚기만
  originAt?: Record<string, string>; // 바닥값 0.2, 0.4의 판정 (민감도)
  cited?: string; // 어긋남 짚기만
  docs?: string; // 어긋남 짚기만: 이 대본이 묶은 자료 이름
  deciding?: boolean; // 역할 빈칸만
  pres: string; // 발표 꼴 (15-8 적용)
  pres0: string; // 15-8 없이
  post: string;
  burst: string;
  cap: string;
  repair?: string; // 어긋남 짚기만
  repairScore?: number; // 어긋남 짚기만: 닻 뒤 세 줄과의 겹침
  answered?: string; // 리서치만
  sameAsHit: boolean; // 같은 판, 같은 역할의 맞힌 줄과 글이 같다 (같은 나섬을 두 번 냄)
  v2: { form: string; offense: boolean | null };
}
export interface HitJudged {
  scenario: string;
  run: number;
  role: Role;
  line: number;
  pres: string;
  post: string;
  burst: string;
  repair?: string;
  path?: string; // 역할 빈칸만: 맞힌 글의 글꼴로 가른 길 (합의 카드 길인지 watch 역할 후보 길인지)
}
export interface Result {
  items: Judged[];
  hits: HitJudged[];
  runs: number;
  head: string;
  listedHead: string;
  listedRun: number;
  listedSkipped: string[];
}
export function judge(all: EvalFile, listed: EvalFile | null, ctxs: Map<string, Ctx>, corpus: Corpus): Result {
  const items = itemsOf(all);
  const runs = Math.max(1, ...all.scenarios.map((s) => s.runs.length));
  const keyOf = new Map(items.map((x, k) => [x, `item:${k}`]));
  const quota = new Map<string, { burst: string; cap: string }>();
  const post = new Map<string, string>();
  const hits: HitJudged[] = [];
  const hitText = new Set<string>(); // 대본, 판, 역할, 맞힌 글
  const tk = (sc: string, run: number, role: string, text: string) => `${sc}\u0000${run}\u0000${role}\u0000${text}`;
  for (const s of all.scenarios)
    for (const r of s.runs) for (const x of r.rows) if (x.slot === "expect" && x.ok && isRole(x.kind) && x.got) hitText.add(tk(s.name, r.run, x.kind, x.got));
  for (const s of all.scenarios) {
    const ctx = ctxs.get(s.name);
    if (!ctx) continue;
    for (const r of s.runs) {
      const mine = items.filter((x) => x.scenario === s.name && x.run === r.run).map((item) => ({ item, key: keyOf.get(item)! }));
      const { acts, answers, meetySpeechSec } = actsOf(r, mine);
      const ck = clockOf(ctx.sc, meetySpeechSec);
      const q = quotaOf(acts, ck, ctx.dial);
      for (const [k, v] of q) quota.set(`${s.name}#${r.run}#${k}`, v);
      for (const { item, key } of mine) post.set(key, postAnswerOf(item, answers, ctx));
      r.rows.forEach((x, k) => {
        if (x.slot !== "expect" || !x.ok || !isRole(x.kind)) return;
        const form = x.gotType ?? x.type;
        hits.push({
          scenario: s.name,
          run: r.run,
          role: x.kind,
          line: x.line,
          pres: presentationOf(x.line, ctx),
          post: postAnswerOf({ line: x.line, form }, answers, ctx),
          burst: q.get(`hit:${k}`)?.burst ?? "keep",
          ...(x.kind === "conflict" ? { repair: selfRepairOf(x.got ?? "", x.line, ctx) } : {}),
          ...(x.kind === "owner_gap" ? { path: pathOf({ role: x.kind, form, line: x.line, text: x.got ?? "", slot: "stray" }, ctx) } : {}),
        });
      });
    }
  }
  const judged: Judged[] = items.map((item) => {
    const ctx = ctxs.get(item.scenario);
    const key = keyOf.get(item)!;
    const qq = quota.get(`${item.scenario}#${item.run}#${key}`);
    const j: Judged = {
      item,
      path: pathOf(item, ctx),
      pos: ctx ? positionOf(item.line, ctx) : "mid",
      repeat: repeatClass(repeatOf(item, items, runs)),
      listed: listedOf(item, listed, ctx),
      pres: ctx ? presentationOf(item.line, ctx) : "keep",
      pres0: ctx ? presentationOf(item.line, ctx, false) : "keep",
      post: post.get(key) ?? "na",
      burst: qq?.burst ?? "keep",
      cap: qq?.cap ?? "keep",
      sameAsHit: !!item.text && hitText.has(tk(item.scenario, item.run, item.role, item.text)),
      v2: formsV2Of(item),
    };
    if (ctx && (item.role === "owner_gap" || item.role === "conflict")) {
      const sc = originScores(item, ctx, corpus);
      j.origin = originOf(sc, 0.3);
      j.originAt = { "0.2": originOf(sc, 0.2), "0.4": originOf(sc, 0.4) };
    }
    if (ctx && item.role === "conflict") {
      j.cited = citedOf(item, ctx, corpus);
      j.docs = ctx.sc.docHints.join(", ");
      j.repair = selfRepairOf(item.text, item.line, ctx);
      j.repairScore = Math.round(repairScore(item.text, item.line, ctx) * 100) / 100;
    }
    if (item.role === "owner_gap") j.deciding = DECIDING.test(topicOf(item.text));
    if (ctx && item.role === "research") j.answered = answeredOf(item.line, ctx);
    return j;
  });
  const listedSkipped = listed ? listed.scenarios.filter((s) => s.skipped || !s.runs.length).map((s) => s.name).sort() : [];
  return { items: judged, hits, runs, head: all.head ?? "?", listedHead: listed?.head ?? "-", listedRun: listed ? Math.max(0, ...listed.scenarios.map((s) => s.runs.length)) : 0, listedSkipped };
}

// ── 표 ───────────────────────────────────────────────────────
const table = (head: string[], rows: (string | number)[][]) => [`| ${head.join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`, ...rows.map((r) => `| ${r.join(" | ")} |`)].join("\n");
const count = <T>(xs: T[], f: (x: T) => boolean) => xs.filter(f).length;
const top = (xs: string[]) => {
  const c = new Map<string, number>();
  for (const x of xs) c.set(x, (c.get(x) ?? 0) + 1);
  return [...c.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
};
const FORM_KO: Record<string, string> = { speak: "소리", hand_raise: "손", show: "카드", private: "사설", "voice?": "소리나 손 (못 가름)", "show?": "카드로 보임 (못 가름)" };

// 결과 파일에 없어서 못 가른 것. 문서의 "없는 칸" 목록이 이것이다
export const MISSING: { field: string; why: string }[] = [
  { field: "나섬마다 길(via)과 계기 이름(trigger, plan의 tag IDEA/GAP/TODO/ASK/LOOKUP)", why: "제안·추천의 먼저 꺼내기 소리가 조용함, 토론 고리, 1:1 가운데 어디서 왔는지, 피드백이 합의 카드와 watch 역할 후보 가운데 어디서 왔는지, 갈등 구조 카드가 말꼴과 역할 후보 가운데 어디서 왔는지 못 가른다" },
  { field: "어긋남 후보의 출처 (watch final, partial 초안, 묶음 판단 handOnly, 손으로 낮춤)", why: "어긋남 손이 다이얼 때문인지 늦은 묶음 판단인지 못 가른다" },
  { field: "참을 칸 줄(hold)에 나선 행동의 꼴(gotType)과 그 행동의 줄", why: "헛나섬의 꼴과 자리를 칸의 시작 줄로만 어림한다" },
  { field: "나섬마다 회의 시작에서 잰 때(ms)와 사람 줄마다 보낸 때(sentAt)", why: "몰림 막이와 소리 상한을 대본 시계 어림으로만 다시 댄다. 어림의 두 끝이 다르면 안 쟀다" },
  { field: "나섬마다 근거 id(nodeIds, factIds)와 근거 이름", why: "역할 빈칸과 어긋남 짚기가 공간의 어느 기록을 댔는지 글 겹침으로만 어림한다. 시험 DB의 실제 원장 글은 저장소에 없다" },
  { field: "판의 참석자 수, 1:1 여부, 다이얼, 켠 역할 목록", why: "대본 머리말에서 다시 셈한다" },
  { field: "maybe 줄의 나선 꼴(gotType)", why: "몰림 막이에 넣을 때 기대 꼴로 친다" },
  { field: "맞힌 행동과 같은 actionId로 딸려 나간 카드(갈등 구조 비교 카드 등)", why: "몰림 막이가 세는 보이는 것을 적게 센다" },
  { field: "그때의 회의 단계(상태 메모의 발표, 절차)", why: "발표 꼴 가운데 상태 단계 규칙은 안 쟀다" },
  { field: "같은 줄에서 부름 답과 다른 나섬의 앞뒤", why: "부름 답 뒤 금지를 같은 줄에서는 안 쟀다" },
];

export function render(res: Result, inputs: { all: string; listed: string | null }): string {
  const out: string[] = [];
  const it = res.items;
  const by = (r: Role) => it.filter((x) => x.item.role === r);
  out.push(`- 일곱 역할 모두 켠 판: \`${inputs.all}\` (머리 ${res.head.slice(0, 8)}, 대본마다 ${res.runs}판)`);
  out.push(`- 제 역할만 켠 판: ${inputs.listed ? `\`${inputs.listed}\` (머리 ${res.listedHead.slice(0, 8)}, ${res.listedRun}판, 못 돌린 대본 ${res.listedSkipped.length}개: ${res.listedSkipped.join(", ") || "없음"})` : "없음"}`);
  out.push(`- 줄: 헛나섬 ${count(it, (x) => x.item.slot === "false")}개, 기대 밖 ${count(it, (x) => x.item.slot === "stray")}개 (역할 일곱의 줄만. 역할 밖 기대 밖은 안 셈)`, "");

  // 1. 역할별 머리 표
  out.push("### 1. 역할별 머리 표", "");
  out.push(
    table(
      ["역할", "헛나섬", "기대 밖", "세 판 모두 같은 줄", "세 판 모두 ±2줄", "두 판", "한 판", "제 역할만 켠 판에서 사라짐", "남음", "안 쟀다", "가장 많은 길 (줄 수)"],
      ROLES7.map((r) => {
        const xs = by(r);
        if (!xs.length) return [ROLE_KO[r], 0, 0, 0, 0, 0, 0, 0, 0, 0, "없음 (헛나섬도 기대 밖도 0)"];
        const t = top(xs.map((x) => x.path))[0];
        return [
          ROLE_KO[r],
          count(xs, (x) => x.item.slot === "false"),
          count(xs, (x) => x.item.slot === "stray"),
          count(xs, (x) => x.repeat === "all_same"),
          count(xs, (x) => x.repeat === "all_near"),
          count(xs, (x) => x.repeat === "two"),
          count(xs, (x) => x.repeat === "one"),
          count(xs, (x) => x.listed.startsWith("gone")),
          count(xs, (x) => x.listed.startsWith("kept")),
          count(xs, (x) => x.listed === "not_run" || x.listed === "none"),
          `${PATH_KO[t[0]]} (${t[1]})`,
        ];
      }),
    ),
    "",
  );

  // 2. 길과 꼴
  out.push("### 2. 역할 × 길 × 꼴 (헛나섬/기대 밖)", "");
  const pathRows: (string | number)[][] = [];
  for (const r of ROLES7) {
    const xs = by(r);
    if (!xs.length) {
      pathRows.push([ROLE_KO[r], "없음", "-", "0/0"]);
      continue;
    }
    for (const [p] of top(xs.map((x) => x.path))) {
      const ps = xs.filter((x) => x.path === p);
      const forms = top(ps.map((x) => x.item.form)).map(([f, n]) => `${FORM_KO[f] ?? f} ${n}`).join(", ");
      pathRows.push([ROLE_KO[r], PATH_KO[p], forms, `${count(ps, (x) => x.item.slot === "false")}/${count(ps, (x) => x.item.slot === "stray")}`]);
    }
  }
  out.push(table(["역할", "길", "꼴", "헛나섬/기대 밖"], pathRows), "");

  // 3. 자리
  out.push("### 3. 역할 × 회의 안 자리 (헛나섬은 칸의 시작 줄)", "");
  out.push(table(["역할", ...POS_ORDER.map((p) => POS_KO[p])], ROLES7.map((r) => [ROLE_KO[r], ...POS_ORDER.map((p) => count(by(r), (x) => x.pos === p))])), "");

  // 4. 되풀이: 세 판 모두 같은 자리에 나선 묶음
  out.push("### 4. 세 판 모두 나선 자리 (대본, 대본 역할, 칸, 줄, 길)", "");
  const groups = new Map<string, Judged[]>();
  for (const x of it) if (x.repeat === "all_same" || x.repeat === "all_near") {
    const k = `${x.item.role}|${x.item.scenario}|${x.item.slot}|${x.repeat === "all_same" ? x.item.line : "near"}`;
    groups.set(k, [...(groups.get(k) ?? []), x]);
  }
  const grows = [...groups.values()]
    .map((g) => {
      const f = g[0];
      const lines = [...new Set(g.map((x) => x.item.line))].sort((a, b) => a - b).join(", ");
      return [ROLE_KO[f.item.role], f.item.scenario, ROLE_KO[f.item.scRole] ?? f.item.scRole, f.item.slot === "false" ? "헛나섬" : "기대 밖", lines, REPEAT_KO[f.repeat], top(g.map((x) => x.path)).map(([p, n]) => `${PATH_KO[p]} ${n}`).join(", "), g.length];
    })
    .sort((a, b) => ROLES7.indexOf(Object.keys(ROLE_KO).find((k) => ROLE_KO[k] === a[0]) as Role) - ROLES7.indexOf(Object.keys(ROLE_KO).find((k) => ROLE_KO[k] === b[0]) as Role) || String(a[1]).localeCompare(String(b[1])) || String(a[4]).localeCompare(String(b[4])));
  out.push(grows.length ? table(["역할", "대본", "대본 역할", "칸", "줄", "되풀이", "길", "줄 수"], grows) : "없음", "");

  // 5. 제 역할만 켠 판
  out.push("### 5. 제 역할만 켠 판에서 (역할 × 결과)", "");
  const LK = ["kept_on", "kept_off", "gone_on", "gone_off", "not_run"];
  const steady = (x: Judged) => x.repeat === "all_same" || x.repeat === "all_near";
  out.push(
    table(
      ["역할", ...LK.map((k) => LISTED_KO[k]), "세 판 모두 나선 줄 가운데 사라짐 / 잰 줄"],
      ROLES7.map((r) => {
        const s = by(r).filter((x) => steady(x) && x.listed !== "not_run" && x.listed !== "none");
        return [ROLE_KO[r], ...LK.map((k) => count(by(r), (x) => x.listed === k)), `${count(s, (x) => x.listed.startsWith("gone"))} / ${s.length}`];
      }),
    ),
    "",
  );
  out.push("- 제 역할만 켠 판은 한 판뿐이다. 세 판 모두 나선 줄이 그 한 판에서 사라졌으면 우연보다 스위치 쪽 까닭일 가능성이 크다. 한두 판만 나선 줄이 사라진 것은 판 사이 흔들림과 가르지 못한다.");
  out.push("- \"그 역할이 꺼진 판\"은 대본에 적힌 역할(없으면 어긋남 짚기)에 이 역할이 없다는 뜻이다. 꺼진 역할이 나선 줄은 켜기 스위치를 안 보는 길이다.", "");

  // 6. 어디서 온 말인가
  out.push("### 6. 역할 빈칸과 어긋남 짚기: 나선 글의 낱말이 어디에 가장 잘 맞나 (두 글자 묶음 겹침, 바닥값 0.3, 괄호는 0.2 / 0.4)", "");
  const OK = ["near", "own", "space", "other", "none"];
  for (const r of ["owner_gap", "conflict"] as Role[]) {
    const xs = by(r);
    out.push(
      table(
        [`${ROLE_KO[r]}: 길`, ...OK.map((k) => ORIGIN_KO[k])],
        top(xs.map((x) => x.path)).map(([p]) => {
          const ps = xs.filter((x) => x.path === p);
          return [PATH_KO[p], ...OK.map((k) => `${count(ps, (x) => x.origin === k)} (${count(ps, (x) => x.originAt?.["0.2"] === k)} / ${count(ps, (x) => x.originAt?.["0.4"] === k)})`)];
        }),
      ),
      "",
    );
  }
  const og = by("owner_gap");
  const scRoles = [...new Set(og.map((x) => x.item.scRole))].sort((a, b) => (ROLES7.indexOf(a as Role) + 99 * Number(!isRole(a))) - (ROLES7.indexOf(b as Role) + 99 * Number(!isRole(b))));
  out.push(
    table(
      ["역할 빈칸: 대본 역할", "줄", ...OK.map((k) => ORIGIN_KO[k].replace(/ \(.*\)$/, "")), "정하는 중인 거리를 물음"],
      scRoles.map((s) => {
        const xs = og.filter((x) => x.item.scRole === s);
        return [ROLE_KO[s] ?? s, xs.length, ...OK.map((k) => count(xs, (x) => x.origin === k)), count(xs, (x) => !!x.deciding)];
      }),
    ),
    "",
  );
  const ogHits = res.hits.filter((x) => x.role === "owner_gap");
  out.push(
    table(
      ["역할 빈칸 맞힘의 길 (같은 글꼴 판정)", "맞힘 줄"],
      ogHits.length ? top(ogHits.map((x) => x.path ?? "owner_gap.other")).map(([p, n]) => [PATH_KO[p], n]) : [["맞힘 없음", 0]],
    ),
    "",
  );
  out.push(`- 역할 빈칸 ${og.length}줄 가운데 물은 것이 아직 정하는 중인 거리(정하기, 할지, vs, 확정 같은 글꼴)인 줄: ${count(og, (x) => !!x.deciding)}. 제 대본 밖(대본 역할이 역할 빈칸이 아님)인 줄: ${count(og, (x) => x.item.scRole !== "owner_gap")}.`, "");
  const cf = by("conflict");
  const cg = new Map<string, Judged[]>();
  for (const x of cf) {
    const k = `${x.item.scenario}|${x.item.slot}|${x.cited ?? "none"}|${x.path}`;
    cg.set(k, [...(cg.get(k) ?? []), x]);
  }
  out.push(
    table(
      ["어긋남 짚기: 대본", "대본 역할", "칸", "줄", "길", "댄 기록", "이 대본이 묶은 자료", "닻 뒤 세 줄과 겹침 (자기 수리 문턱 0.6)", "맞힌 줄과 같은 글 (같은 판)", "줄 수"],
      [...cg.values()].map((g) => {
        const f = g[0];
        return [f.item.scenario, ROLE_KO[f.item.scRole] ?? f.item.scRole, f.item.slot === "false" ? "헛나섬" : "기대 밖", [...new Set(g.map((x) => x.item.line))].join(", "), PATH_KO[f.path], CITED_KO[f.cited ?? "none"], f.docs || "없음", [...new Set(g.map((x) => (x.repairScore ?? 0).toFixed(2)))].join(", "), count(g, (x) => x.sameAsHit), g.length];
      }),
    ),
    "",
  );

  // 7. 규칙 다시 대기
  out.push("### 7. target.md에 정해 둔 규칙을 줄에 다시 대 보기", "");
  const R = (name: string, f: (x: Judged) => string, gone: string[], soft: string[], unk: string[], applies: (x: Judged) => boolean) => [
    name,
    ...ROLES7.map((r) => {
      const xs = by(r).filter(applies);
      if (!by(r).length) return "줄 없음";
      if (!xs.length) return "해당 없음";
      const g = count(xs, (x) => gone.includes(f(x)));
      const s = count(xs, (x) => soft.includes(f(x)));
      const u = count(xs, (x) => unk.includes(f(x)));
      return `${g}${s ? ` · 내림 ${s}` : ""}${u ? ` · 안 쟀다 ${u}` : ""} / ${xs.length}`;
    }),
  ];
  const all = () => true;
  out.push(
    table(
      ["규칙 (지움 · 내림 · 안 쟀다 / 댄 줄)", ...ROLES7.map((r) => ROLE_KO[r])],
      [
        R("발표 꼴 몫·독백 (5절, 15-8 적용): 저장 칸으로", (x) => x.pres, ["save"], [], [], all),
        R("같은 규칙에서 15-8을 뺐다면", (x) => x.pres0, ["save"], [], [], all),
        R("부름 답 뒤 사람 발언 3개 (5절, 15-7): 미룸(지움 아님), 1:1은 카드로 내림", (x) => x.post, ["block"], ["card"], ["unknown"], (x) => x.post !== "na"),
        R("보이는 것의 몰림 막이 2분 3개 (5절): 저장 칸으로", (x) => x.burst, ["save"], [], ["unknown"], (x) => x.item.form !== "private"),
        R("스스로 내는 소리 상한 30분 (5절): 손으로 내림", (x) => x.cap, [], ["lower"], ["unknown"], (x) => x.item.form === "speak"),
        R("어긋남 자기 수리 (3절, 5절 60%): 버림", (x) => x.repair ?? "keep", ["drop"], [], [], (x) => x.item.role === "conflict"),
        R("리서치 answered_by_human (3절): 참음 (때는 안 쟀다)", (x) => x.answered ?? "keep", ["hold"], [], [], (x) => x.item.role === "research"),
      ],
    ),
    "",
  );
  // 꼴 표
  out.push(
    table(
      ["결정 D3 꼴 표 (S9, 지우지 않고 꼴만 바꿈)", ...ROLES7.map((r) => ROLE_KO[r])],
      [
        ["기대 밖 줄", ...ROLES7.map((r) => count(by(r), (x) => x.item.slot === "stray"))],
        ["지금 거슬리는 나섬(offense)", ...ROLES7.map((r) => count(by(r), (x) => x.item.slot === "stray" && x.item.offense === true))],
        ["D3 뒤 거슬리는 나섬", ...ROLES7.map((r) => count(by(r), (x) => x.item.slot === "stray" && x.v2.offense === true))],
        ["꼴이 바뀌는 기대 밖 줄", ...ROLES7.map((r) => count(by(r), (x) => x.item.slot === "stray" && x.v2.form !== x.item.form))],
        ["꼴이 바뀌는 헛나섬 줄 (헛나섬은 그대로 헛나섬)", ...ROLES7.map((r) => count(by(r), (x) => x.item.slot === "false" && x.v2.form !== x.item.form))],
      ],
    ),
    "",
  );
  // 같은 규칙이 지우는 맞힘
  const H = res.hits;
  const hr = (r: Role) => H.filter((x) => x.role === r);
  out.push(
    table(
      ["같은 규칙이 건드리는 맞힘 (참고)", ...ROLES7.map((r) => ROLE_KO[r])],
      [
        ["맞힘 줄", ...ROLES7.map((r) => hr(r).length)],
        ["발표 꼴로 저장 칸", ...ROLES7.map((r) => count(hr(r), (x) => x.pres === "save"))],
        ["부름 답 뒤 미룸 (1:1은 카드)", ...ROLES7.map((r) => `${count(hr(r), (x) => x.post === "block")}${count(hr(r), (x) => x.post === "card") ? ` · 카드 ${count(hr(r), (x) => x.post === "card")}` : ""}`)],
        ["몰림 막이로 저장 칸 (안 쟀다)", ...ROLES7.map((r) => `${count(hr(r), (x) => x.burst === "save")} (${count(hr(r), (x) => x.burst === "unknown")})`)],
        ["어긋남 자기 수리로 버림", ...ROLES7.map((r) => (r === "conflict" ? count(hr(r), (x) => x.repair === "drop") : "-"))],
      ],
    ),
    "",
  );

  // 8. 줄마다
  out.push("### 8. 줄마다 (글은 빼고)", "");
  out.push("열: 역할, 대본, 대본 역할, 판, 칸, 줄(헛나섬은 칸), 꼴, 자리, 길, 되풀이, 제 역할만 켠 판, 낱말이 있는 곳, 걸리는 규칙.", "");
  const rules = (x: Judged) =>
    [x.pres === "save" ? "발표 꼴" : x.pres0 === "save" ? "발표 꼴(15-8이 살림)" : "", x.post === "block" ? "부름 뒤 미룸" : x.post === "card" ? "부름 뒤 카드" : x.post === "unknown" ? "부름 뒤 안 쟀다" : "", x.burst === "save" ? "몰림 막이" : x.burst === "unknown" ? "몰림 안 쟀다" : "", x.cap === "lower" ? "소리 상한" : "", x.repair === "drop" ? "자기 수리" : "", x.answered === "hold" ? "사람이 답함" : ""].filter(Boolean).join(", ") || "-";
  out.push(
    table(
      ["역할", "대본", "대본 역할", "판", "칸", "줄", "꼴", "자리", "길", "되풀이", "제 역할만", "낱말", "규칙"],
      it.map((x) => [
        ROLE_KO[x.item.role],
        x.item.scenario,
        ROLE_KO[x.item.scRole] ?? x.item.scRole,
        x.item.run,
        x.item.slot === "false" ? "헛나섬" : "기대 밖",
        x.item.slot === "false" && x.item.to !== x.item.line ? `${x.item.line}~${x.item.to}` : x.item.line,
        FORM_KO[x.item.form] ?? x.item.form,
        POS_KO[x.pos].split(" (")[0],
        PATH_KO[x.path].split(" (")[0],
        REPEAT_KO[x.repeat],
        LISTED_KO[x.listed].replace(/^(남음|사라짐|안 쟀다).*$/, "$1") + (x.listed.endsWith("_off") ? " (꺼짐)" : ""),
        x.origin ? ORIGIN_KO[x.origin].split(" (")[0] : "-",
        rules(x),
      ]),
    ),
    "",
  );

  out.push("### 9. 결과 파일에 없어서 못 가른 칸", "");
  for (const m of MISSING) out.push(`- ${m.field}: ${m.why}`);
  return out.join("\n");
}

// ── 읽기 ───────────────────────────────────────────────────
export function loadCtxs(ev: EvalFile, root: string): Map<string, Ctx> {
  const out = new Map<string, Ctx>();
  for (const s of [...ev.scenarios].sort((a, b) => a.name.localeCompare(b.name))) {
    if (s.split !== "dev" || s.file.includes("holdout")) continue; // 홀드아웃은 읽지 않는다
    const f = path.join(root, s.file);
    if (!fs.existsSync(f)) continue;
    out.set(s.name, ctxOf(s.name, s.role, parseScenario(fs.readFileSync(f, "utf8"))));
  }
  return out;
}
// 공간 자료 사본: 예시 스페이스가 처리하는 녹취(data/transcripts)와 대본이 묶는 자료. 시험 DB의 원장 글 그 자체는 아니다
export const SPACE_FILES: { src: string; file: string }[] = [
  { src: "ledger", file: "data/transcripts/01-kickoff.md" },
  { src: "ledger", file: "data/transcripts/02-pivot.md" },
  { src: "ledger", file: "data/transcripts/03-pricing.md" },
  { src: "meety-plan", file: "docs/plan/meety-plan.md" },
  { src: "submission-guide", file: "docs/presentation/submission-guide.md" },
];
export function loadCorpus(ctxs: Map<string, Ctx>, root: string): Corpus {
  const space: Corpus["space"] = [];
  for (const { src, file } of SPACE_FILES) {
    const f = path.join(root, file);
    if (!fs.existsSync(f)) continue;
    const lines = fs.readFileSync(f, "utf8").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("---"));
    for (const w of windows(lines)) space.push({ src, text: w });
  }
  const scen = new Map<string, string[]>();
  for (const [name, c] of ctxs) scen.set(name, scenWindows(c.sc));
  return { space, scen };
}

export function main(argv: string[]): number {
  const opt = (k: string) => (argv.includes(`--${k}`) ? argv[argv.indexOf(`--${k}`) + 1] : undefined);
  const allFile = opt("all");
  const listedFile = opt("listed") ?? null;
  const root = path.resolve(opt("root") ?? process.cwd());
  if (!allFile || !fs.existsSync(allFile)) {
    console.error("--all <역할 일곱을 모두 켠 결과 파일>을 준다");
    return 2;
  }
  const all = JSON.parse(fs.readFileSync(allFile, "utf8")) as EvalFile;
  const listed = listedFile && fs.existsSync(listedFile) ? (JSON.parse(fs.readFileSync(listedFile, "utf8")) as EvalFile) : null;
  const ctxs = loadCtxs(all, root);
  const res = judge(all, listed, ctxs, loadCorpus(ctxs, root));
  if (argv.includes("--json")) {
    // 글은 빼고 내보낸다
    const strip = res.items.map(({ item, ...j }) => ({ scenario: item.scenario, scRole: item.scRole, run: item.run, slot: item.slot, role: item.role, line: item.line, to: item.to, form: item.form, offense: item.offense, ...j }));
    console.log(JSON.stringify({ head: res.head, runs: res.runs, items: strip, hits: res.hits }, null, 1));
    return 0;
  }
  console.log(render(res, { all: path.basename(allFile), listed: listedFile ? path.basename(listedFile) : null }));
  return 0;
}

if (path.basename(process.argv[1] ?? "") === "strays.ts") process.exitCode = main(process.argv.slice(2));
