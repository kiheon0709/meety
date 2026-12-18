// 출력 같음 시험 틀 (개선 루프 주기 1, S0 "터, 출력 같음", docs/pipeline/target.md 10절).
// 진짜 두뇌(src/lib/live/brain)를 가짜 모델과 가짜 시계로 정해진 회의 대본대로 돌리고,
// 두뇌가 내보낸 사건 전부(내용 그대로)와 모델 호출마다 보낸 글(역할, 줄, system, user)을 순서대로 받아 적는다.
// 이 받아 적은 것을 바꾸기 전 코드로 한 번 만들어 golden/에 두고, 그 뒤로는 글자 하나까지 같아야 한다.
// 시계(Date.now, setTimeout), 난수(Math.random), actionId(crypto.randomUUID)를 모두 고정한다.
// 저장소(live-store)는 시험 파일이 vi.mock으로 바꿔 끼운다 (회의 끝 저장이 회의 id를 새로 뽑아서).
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { vi } from "vitest";
import type { z } from "zod";
import { ingestFile } from "../../../src/lib/ingest";
import type { Extractor } from "../../../src/lib/ingest/extract";
import { addMember, createSpace } from "../../../src/lib/service";
import type { AgendaItem, Intensity, ModelRole, RoleKind } from "../../../src/lib/live/contract";
import { bindDoc, getFacts } from "../../../src/lib/live/docs";
import { setLlm, type CallInput, type LlmFn } from "../../../src/lib/live/llm";
import { endMeeting, onBarge, onGap, onParticipation, onRespond, onUtterance, resetTemplateCache, shutdownMeetings, startMeeting, subscribe, TIMING, WEB, type Meeting, type OutEvent } from "../../../src/lib/live/meeting";
import { AGREE_SYSTEM, ANSWER_SYSTEM, CHECKLIST_SYSTEM, FEEDBACK_SYSTEM, ONE_LINE_FIX_SYSTEM, PLAN_SYSTEM, SECOND_SYSTEM, SOLO_SYSTEM, SPEAK_SYSTEM, STATE_SYSTEM, STRUCTURE_SYSTEM, SUGGEST_SYSTEM, SUMMARY_SYSTEM, TEMPLATE_SYSTEM, VERIFY_SYSTEM, WATCH_SYSTEM, WEB_SYSTEM } from "../../../src/lib/live/prompts";
import { DECIDE_SYSTEM } from "../../../src/lib/ai/decide";
import { CLASSIFY_SYSTEM } from "../../../src/lib/guard/inbound";

export const GOLDEN_DIR = path.join(__dirname, "golden");
export const EPOCH = Date.parse("2026-11-20T01:00:00.000Z");

// ── 두뇌 시간 값: 환경 변수와 상관없이 늘 같은 값으로 (코드 기본값, 환경 변수가 하나도 없을 때와 같다) ──
// 능동형(agent)만 대본마다 고른다. 시험(VITEST)에서는 코드 기본이 끔이다.
export const BASE_TIMING: typeof TIMING = {
  cooldownMs: 20_000,
  checklistDelayMs: 3000,
  failsToPause: 3,
  pauseMs: 10_000,
  pauseMaxMs: 60_000,
  netRetryMs: 2_000,
  partialEnabled: true,
  decide: true,
  decideMs: 400,
  decidePartial: true,
  watchRoles: true,
  planGate: "on",
  partialDial: 5,
  fillerMs: 0,
  agent: false,
  stateEvery: 12,
  paceScale: 1,
  openingDelayMs: 1500,
  backchannelAgainMs: 20_000,
  turnMin: 0.5,
  turnWaitMs: 1500,
  phraseSpeak: true,
  nudgeMergeMs: 3000,
  preAnswer: false,
  preAnswerLong: false,
  preAnswerLongMs: 5000,
  preCall: true,
  earlyAck: false,
  earlyPre: false,
  draft: false,
  fastFirst: true,
  splitSpeak: true,
  fillerAgainMs: 5000,
  callFollowMs: 8000,
  callHoldMs: 1200,
  partialGapMs: 0,
  judgeCapMs: 2000,
  lateWatchMs: 3000,
  suggestWaitMs: 5000,
  batchMaxMs: 45_000,
  batchGapMs: 800,
  bargeWaitMs: 3000,
  researchWaitMs: 1500,
  leadMs: { high: 800, mid: 1200 },
  budgetUsd: 1,
};

// ── 팀과 자료 (한 번만 만든다. id는 회의 사건에 안 나온다) ──
const lineExtractor: Extractor = async ({ chunks }) => ({
  facts: chunks.flatMap((c, i) =>
    c.text
      .split("\n")
      .map((l) => l.replace(/^[-#\s]+/, "").trim())
      .filter(Boolean)
      .map((l) => ({ chunk: i, kind: "plan" as const, text: l, quote: l, keys: [] })),
  ),
  usage: { model: "fake", input_tokens: 0, output_tokens: 0, cost_usd: 0, ms: 0, calls: 1 },
});

export interface Setup {
  spaceId: string;
  docId: string;
  facts: { id: string; text: string }[];
  F: (part: string) => string; // 글 일부로 자료 사실 id
}

let setupOnce: Promise<Setup> | undefined;
export function setupTeam(): Promise<Setup> {
  return (setupOnce ??= (async () => {
    process.env.GALPI_INGEST_DIR = path.join(process.cwd(), "tests", ".tmp", `same-output-${process.pid}`, "ingest");
    process.env.LIVE_AUTO_PROCESS = "0";
    fs.rmSync(process.env.GALPI_INGEST_DIR, { recursive: true, force: true });
    const sp = createSpace("축제 부스 팀");
    for (const n of ["기헌", "준영", "태은"]) addMember(sp.id, n);
    // 지난 회의의 합의된 결정 하나 (n1)
    const { getDb, newId, now } = await import("../../../src/lib/db");
    const { rebuildHead } = await import("../../../src/lib/head");
    const db = getDb();
    const ses = newId("se");
    db.prepare(`INSERT INTO sessions (id, space_id, title, held_at, participants, transcript, status, kind, created_at) VALUES (?, ?, '회의 3', '2026-10-10', '', '', 'done', 'meeting', ?)`).run(ses, sp.id, now());
    const src = Number(db.prepare(`INSERT INTO sources (session_id, idx, speaker, text, created_at) VALUES (?, 1, '기헌', '주문은 현장 줄서기로 받자', ?)`).run(ses, now()).lastInsertRowid);
    const changes = [{ op: "add", node_id: "n1", node: { type: "decision", title: "주문은 현장 줄서기로 받는다", body: "앱 사전 주문은 이번 축제에서 하지 않는다", topic: "주문", owner: null, status: "agreed", due: null }, source_ids: [src], reason: "" }];
    db.prepare(`INSERT INTO commits (id, space_id, session_id, seq, message, status, needs_review, review_reason, reverted, changes_json, created_at) VALUES (?, ?, ?, 1, 'x', 'applied', 0, NULL, 0, ?, ?)`).run(newId("c"), sp.id, ses, JSON.stringify(changes), now());
    rebuildHead(sp.id);
    const r = await ingestFile(path.join("tests", "live", "same-output", "plan-fixture.md"), { extractor: lineExtractor });
    bindDoc(sp.id, r.info.id);
    const facts = getFacts(r.info.id).map((f) => ({ id: f.id, text: f.text }));
    const F = (part: string) => {
      const f = facts.find((x) => x.text.includes(part));
      if (!f) throw new Error(`자료 사실 없음: ${part}`);
      return f.id;
    };
    return { spaceId: sp.id, docId: r.info.id, facts, F };
  })());
}

// ── 대본 ──
export type Step =
  | { say: string; who?: string; after?: number; echo?: boolean }
  | { gap: number; after?: number }
  | { wait: number }
  | { respond: "hand"; accept: boolean; after?: number }
  | { barge: number; after?: number }
  | { dial: number; after?: number }
  | { end: true };

// 가짜 모델이 대본마다 낼 답. when은 그 호출의 "이번 발화"(또는 질문)에 들어 있는 글
export interface ModelRules {
  watch?: { when: string; conflict?: string[]; agreement?: { title: string; to: string; from?: string }; roles?: { kind: string; text: string; ids?: string[] }[]; resolve?: boolean; call?: string }[];
  decideIgnore?: string[];
  verifyNo?: string[];
  secondOk?: string[];
  research?: { when: string; text: string }[];
  answer?: { when: string; text: string }[];
  feedback?: { when: string; text: string }[];
  structure?: { when: string; json: string }[];
  suggest?: { when: string; text: string }[];
  plan?: { when: string; text: string }[];
  agree?: { when: string; json: string }[];
}

export interface Script {
  name: string;
  title: string;
  participation: number;
  intensity?: Intensity;
  participants: string[];
  agenda: AgendaItem[];
  agent?: boolean;
  roles?: Partial<Record<RoleKind, boolean>>;
  model: ModelRules;
  steps: Step[];
}

// ── 받아 적기 ──
export interface CallLog {
  role: ModelRole;
  route?: string;
  system: number[]; // blocks의 번호 (같은 긴 글을 한 번만 적는다)
  user: string;
  maxTokens?: number;
  schema: boolean;
  stream: boolean;
}
export type Entry = { t: number; ev: OutEvent } | { t: number; call: CallLog };
export interface Capture {
  name: string;
  blocks: string[];
  log: Entry[];
}

let cur: Capture | undefined;
let rules: ModelRules = {};

const block = (s: string) => {
  const c = cur!;
  let i = c.blocks.indexOf(s);
  if (i < 0) i = c.blocks.push(s) - 1;
  return i;
};
const kindOf = (s: string) =>
  (
    {
      [WATCH_SYSTEM]: "watch",
      [DECIDE_SYSTEM]: "decide",
      [TEMPLATE_SYSTEM]: "template",
      [VERIFY_SYSTEM]: "verify",
      [SECOND_SYSTEM]: "second",
      [SPEAK_SYSTEM]: "speak",
      [ANSWER_SYSTEM]: "answer",
      [SOLO_SYSTEM]: "solo",
      [FEEDBACK_SYSTEM]: "feedback",
      [STRUCTURE_SYSTEM]: "structure",
      [SUGGEST_SYSTEM]: "suggest",
      [CHECKLIST_SYSTEM]: "checklist",
      [SUMMARY_SYSTEM]: "summary",
      [STATE_SYSTEM]: "state",
      [PLAN_SYSTEM]: "plan",
      [AGREE_SYSTEM]: "agree",
      [CLASSIFY_SYSTEM]: "classify",
      [WEB_SYSTEM]: "web",
      [ONE_LINE_FIX_SYSTEM]: "one_line",
    } as Record<string, string>
  )[s] ?? "other";
const after = (user: string, head: RegExp) => user.split(head)[1] ?? "";
const pick = <T extends { when: string }>(list: T[] | undefined, text: string) => list?.find((x) => text.includes(x.when));

const fakeLlm = (async (role: ModelRole, input: CallInput<z.ZodType>) => {
  if (cur) cur.log.push({ t: Date.now() - EPOCH, call: { role, ...(input.route ? { route: input.route } : {}), system: input.system.map(block), user: input.user, ...(input.maxTokens !== undefined ? { maxTokens: input.maxTokens } : {}), schema: !!input.schema, stream: !!input.onText } });
  const kind = kindOf(input.system[0]);
  const now = after(input.user, /## (?:이번 발화|방금 발화|질문|팀원끼리 한 물음[^\n]*|방금 나온 말[^\n]*|방금 정한 것)[^\n]*\n/);
  let text = "";
  let out: unknown;
  switch (kind) {
    case "watch": {
      const r = pick(rules.watch, now.split("\n")[0]);
      const ids = r?.conflict ?? [];
      const resolved = r?.resolve ? [...input.user.matchAll(/^- ([0-9a-f-]{36}):/gm)].map((x) => x[1]) : [];
      text = JSON.stringify({
        conflict: { found: ids.length > 0, node_ids: ids.filter((x) => /^n\d+$/.test(x)), fact_ids: ids.filter((x) => !/^n\d+$/.test(x)), said: ids.length ? "다른 말" : "", against: ids.length ? "정한 것" : "" },
        agreement: r?.agreement ? { found: true, title: r.agreement.title, from: r.agreement.from ?? null, to: r.agreement.to, utt_ids: [] } : { found: false, title: "", from: null, to: "", utt_ids: [] },
        call: r?.call ? { addressed: true, want: "question", question: r.call } : { addressed: false, want: "none", question: "" },
        resolved,
        roles: r?.roles ?? [],
      });
      input.onText?.(text);
      break;
    }
    case "decide": {
      const said = after(input.user, /## 이번 발화\n/);
      text = rules.decideIgnore?.some((w) => said.includes(w)) ? "ignore" : "watch";
      break;
    }
    case "template": {
      const ids = [...input.user.matchAll(/^(\S+) \| .*?: (.+)$/gm)];
      text = ids.map(([, id, body]) => `${id} | 잠깐만요, 정한 건 이거예요: ${body.replace(/^.*?—\s*/, "").slice(0, 30)}`).join("\n");
      break;
    }
    case "verify": {
      const no = rules.verifyNo?.some((w) => now.includes(w));
      const id = /근거 id: ([^\n,]+)/.exec(input.user)?.[1]?.trim() ?? "";
      text = no ? "NO\n세부를 정하는 말" : `OK\n정한 것과 반대\n근거: ${id}`;
      break;
    }
    case "second": {
      const ok = rules.secondOk?.some((w) => now.includes(w));
      const id = /^- \[([^\]]+)\]/m.exec(input.user)?.[1] ?? "";
      text = ok ? `OK\n반대\n근거: ${id}` : "NO\n맞는 말\n근거:";
      break;
    }
    case "speak":
      text = "정한 것과 다른 말이에요.";
      break;
    case "answer": {
      if (input.route === "research") text = pick(rules.research, now)?.text ?? "NONE";
      else text = pick(rules.answer, now)?.text ?? "기록에는 그렇게 되어 있어요.\n근거:";
      input.onText?.(text);
      break;
    }
    case "solo":
      text = "NONE";
      break;
    case "feedback":
      text = pick(rules.feedback, now)?.text ?? "NONE";
      break;
    case "structure":
      text = pick(rules.structure, input.user)?.json ?? "NONE";
      break;
    case "suggest":
      text = pick(rules.suggest, input.user)?.text ?? "NONE";
      break;
    case "plan":
      text = pick(rules.plan, input.user)?.text ?? "NONE";
      break;
    case "agree":
      text = pick(rules.agree, input.user)?.json ?? JSON.stringify({ found: false, title: "", from: null, to: "" });
      break;
    case "state":
      text = JSON.stringify({ topic: "부스 준비", decided: [], open: ["담당"], todos: [] });
      break;
    case "summary":
      text = "부스 준비를 이야기했다.";
      break;
    case "checklist":
      out = { items: [{ n: 1, agenda: "x", expected: "x", status: "open", note: "아직", utt_ids: [1] }] };
      break;
    case "classify":
      text = "OK";
      break;
    default:
      text = "NONE";
  }
  if (out === undefined) out = input.schema ? input.schema.parse(JSON.parse(text)) : text;
  return { text, out, stat: { role, model: "fake", ms: 1, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 } };
}) as LlmFn;

// 같은 가짜 모델을 진짜 시계 시험에서 쓴다 (trail.test.ts의 부름 첫 소리 시각). 받아 적기는 안 한다
export function installModel(r: ModelRules) {
  rules = r;
  setLlm(fakeLlm);
}

// 난수를 고정한다 (맞장구 고르기, 저장소 id). mulberry32
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 가짜 시계를 이만큼 앞으로 (그 사이 약속과 타이머를 다 돌린다)
const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);
async function settle(m: Meeting, ms = 300) {
  await tick(ms);
  for (let i = 0; i < 50 && m.busy > 0; i++) await tick(100);
}

export interface Run {
  capture: Capture;
  meeting: Meeting;
}

// 대본 하나를 처음부터 돌린다. 같은 대본은 몇 번을 돌려도 같은 것을 받아 적어야 한다
export async function runScript(script: Script, setup: Setup, hooks: { beforeStart?: () => void } = {}): Promise<Run> {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "setImmediate", "clearImmediate", "Date"] });
  vi.setSystemTime(EPOCH);
  const random = vi.spyOn(Math, "random").mockImplementation(rng(7));
  let n = 0;
  const uuid = vi.spyOn(crypto, "randomUUID").mockImplementation(() => {
    n++;
    return `${n.toString(16).padStart(8, "0")}-0000-4000-8000-${n.toString(16).padStart(12, "0")}` as `${string}-${string}-${string}-${string}-${string}`;
  });
  const capture: Capture = { name: script.name, blocks: [], log: [] };
  cur = capture;
  rules = script.model;
  setLlm(fakeLlm);
  resetTemplateCache();
  Object.assign(TIMING, structuredClone(BASE_TIMING), { agent: !!script.agent });
  WEB.on = true;
  WEB.maxPerMeeting = 10;
  hooks.beforeStart?.();
  let m: Meeting | undefined;
  try {
    m = startMeeting({ spaceId: setup.spaceId, meetingId: `mt_${script.name}`, title: script.title, agenda: script.agenda, intensity: script.intensity ?? "mid", participation: script.participation, docIds: [setup.docId], participants: script.participants, ...(script.roles ? { roles: script.roles } : {}) });
    const mm = m;
    subscribe(mm, (ev) => capture.log.push({ t: Date.now() - EPOCH, ev: JSON.parse(JSON.stringify(ev)) as OutEvent }));
    let ready = false;
    void mm.templatesReady.then(() => (ready = true));
    for (let i = 0; i < 50 && !ready; i++) await tick(10);
    let id = 0;
    for (const s of script.steps) {
      if ("say" in s) {
        id++;
        onUtterance(mm, { id, t0: id * 3, t1: id * 3 + 2, text: s.say, speaker: s.who ?? "기헌", ...(s.echo ? { echo: true } : {}) });
        await settle(mm, s.after ?? 300);
      } else if ("gap" in s) {
        onGap(mm, id, s.gap);
        await settle(mm, s.after ?? 300);
      } else if ("wait" in s) {
        await settle(mm, s.wait);
      } else if ("respond" in s) {
        const hand = [...mm.cands].reverse().find((c) => c.state === "raised");
        if (hand) onRespond(mm, hand.actionId, s.accept);
        await settle(mm, s.after ?? 300);
      } else if ("barge" in s) {
        onBarge(mm, s.barge);
        await settle(mm, s.after ?? 300);
      } else if ("dial" in s) {
        onParticipation(mm, s.dial, true, { token: mm.controlToken });
        await settle(mm, s.after ?? 300);
      } else if ("end" in s) {
        let done = false;
        void endMeeting(mm).then(() => (done = true));
        for (let i = 0; i < 200 && !done; i++) await tick(100);
      }
    }
    return { capture, meeting: mm };
  } finally {
    cur = undefined;
    vi.clearAllTimers();
    shutdownMeetings();
    setLlm(null);
    random.mockRestore();
    uuid.mockRestore();
    vi.useRealTimers();
  }
}

// golden 파일 글: 줄마다 한 항목이라 다를 때 어디가 다른지 보기 쉽다
export function serialize(c: Capture): string {
  return [`{"name":${JSON.stringify(c.name)},`, `"blocks":[`, c.blocks.map((b) => JSON.stringify(b)).join(",\n"), `],`, `"log":[`, c.log.map((e) => JSON.stringify(e)).join(",\n"), `]}`, ""].join("\n");
}
export const goldenPath = (name: string) => path.join(GOLDEN_DIR, `${name}.json`);
