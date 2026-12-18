// 역할 일곱 개를 새 경로(작업자, 폰 WebSocket)가 옛 경로(화면 LiveClient + 두뇌 HTTP·SSE)와 똑같이 나르는지.
// 역할별 대본(tests/live/scenarios OG1, RC1, FB1, SC1, QM1, SG1, AG2)을 가짜 음성 서버로 흘리고 모델은 가짜로 막는다.
// 두 길을 같은 때에 나란히 돌려, 화면 reducer에 들어간 미티 이벤트가 같은 종류로 같은 차례인지 본다.
// 사설은 새 경로에서 받는 사람 폰(me)에만 가야 한다 (호스트 폰엔 "host" 몫만).
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { z } from "zod";
import { fetchStream, httpBrain, LiveClient, type AudioOut } from "../../src/components/live/client";
import { RtPhone } from "../../src/components/live/rt-client";
import type { LiveAction } from "../../src/components/live/state";
import type { ModelRole, StartMeetingReq, VoiceEvent } from "../../src/lib/live/contract";
import { ingestFile } from "../../src/lib/ingest";
import type { Extractor } from "../../src/lib/ingest/extract";
import { allowedDocIds, bindDoc, getFacts, refreshDocs } from "../../src/lib/live/docs";
import { setLlm, type CallInput, type LlmFn } from "../../src/lib/live/llm";
import { getMeeting, shutdownMeetings, startMeeting, subscribe, TIMING, type OutEvent } from "../../src/lib/live/meeting";
import { ANSWER_SYSTEM, CHECKLIST_SYSTEM, FEEDBACK_SYSTEM, PLAN_SYSTEM, STATE_SYSTEM, STRUCTURE_SYSTEM, SUGGEST_SYSTEM, VERIFY_SYSTEM, WATCH_SYSTEM } from "../../src/lib/live/prompts";
import { parseScenario, type Scenario } from "../../src/lib/live/scenario";
import { createSpace } from "../../src/lib/service";
import * as streamRoute from "../../src/app/api/live/[meetingId]/stream/route";
import { localBrain, localKeyOk } from "../../services/realtime/brain-local";
import { internalHandler } from "../../services/realtime/internal";
import { startRtServer } from "../../services/realtime/server";
import { signTicket } from "../../services/realtime/ticket";
import { fakePlayer, fakeVoice } from "./helpers";

const SECRET = "s";
const tmp = path.join(process.cwd(), "tests", ".tmp", `rt-roles-${process.pid}`);
process.env.GALPI_INGEST_DIR = path.join(tmp, "ingest");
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
// 역할들이 근거로 쓸 자료 (리서치: 마감, 피드백: 캘린더 의견, 제안: 시연 첫 장면)
const DOC_TEXT = ["# 기획", "- 대회 마감은 11월 2일이다", "- 9/22 의견: 구글 캘린더 연동까지 넣으면 범위가 너무 크다", "- 시연은 미티가 어긋남을 잡는 회의 장면으로 시작한다"].join("\n");
const F = { deadline: "", calendar: "", demo: "" };
let DOC = "";

// ── 가짜 모델: 역할마다 그 역할이 나올 만한 답 ──
const NOCALL = { addressed: false, want: "none", question: "" };
const said = (input: CallInput<z.ZodType>) => input.user.split(/## 이번 발화[^\n]*\n/)[1] ?? "";
const fakeLlm = (async (role: ModelRole, input: CallInput<z.ZodType>) => {
  const sys = input.system[0];
  let text = "";
  let out: unknown;
  // 귀(watch): 다이얼·묶음에 따라 WATCH_SYSTEM 뒤에 덧붙인 꼴도 온다
  if (sys.startsWith(WATCH_SYSTEM.slice(0, 40))) {
    const now = said(input);
    const agree = /좋아요, 그렇게 해요/.test(now);
    const cal = input.user.includes("캘린더");
    text = JSON.stringify({
      conflict: { found: false, node_ids: [], fact_ids: [], said: "", against: "" },
      agreement: agree ? { found: true, title: cal ? "기능 범위: 구글 캘린더 연동" : "리허설", from: null, to: cal ? "구글 캘린더 연동까지 넣음" : "토요일 오후 세 시", utt_ids: [1] } : { found: false, title: "", from: null, to: "", utt_ids: [] },
      call: NOCALL,
      resolved: [],
    });
    input.onText?.(text);
  } else if (sys === FEEDBACK_SYSTEM) text = `캘린더 연동은 범위가 너무 크다는 의견이 있었는데 괜찮을까요?\n근거: ${F.calendar}`;
  else if (sys === ANSWER_SYSTEM) {
    text = `대회 마감은 11월 2일이에요.\n근거: ${F.deadline}`;
    input.onText?.(text);
  } else if (sys === STRUCTURE_SYSTEM) text = `{"topic":"입구","a_label":"기헌","a":"웹을 먼저","b_label":"준영","b":"봇을 먼저"}`;
  else if (sys === SUGGEST_SYSTEM) text = `미티가 어긋남을 잡는 회의 장면으로 시작해 보면 어때요?\n근거: ${F.demo}`;
  else if (sys === VERIFY_SYSTEM) text = "OK\n맞음\n근거:";
  // 먼저 꺼내기(AG2 막힌 데서 거들기): 막힌 말("글쎄요") 뒤에만 아이디어 하나
  else if (sys === PLAN_SYSTEM) text = /글쎄요/.test(input.user.split("## 미티가 이미 꺼낸 것")[0].trim().split("\n").at(-1) ?? "") ? `IDEA\n미티가 어긋남을 잡는 장면으로 끝내 보면 어때요?\n근거: ${F.demo}` : "NONE";
  else if (sys === STATE_SYSTEM) text = JSON.stringify({ topic: "회의", decided: [], open: [], todos: [] });
  else if (sys === CHECKLIST_SYSTEM) out = { items: [] };
  else text = "NONE";
  if (out === undefined) out = input.schema ? input.schema.parse(JSON.parse(text)) : text;
  return { text, out, stat: { role, model: "fake", ms: 1, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 } };
}) as LlmFn;

// ── 대본 → 음성 서버 이벤트 (말 0.5초, 쉼 0.3·0.8초마다 gap, 줄 사이 1.1초. "(침묵 N초)"면 1.5초 gap도) ──
const STEP = 1.6;
const SCALE = 0.5; // 대본 시각을 반으로 (일곱 대본을 나란히 돌려 30초 안쪽)
function voiceScript(sc: Scenario): (VoiceEvent & { recv: number })[] {
  const out: (VoiceEvent & { recv: number })[] = [];
  let t = 0.2 + (sc.leadPauseMs ?? 0) / 1000;
  sc.lines.forEach((l, i) => {
    const id = i + 1;
    const end = t + 0.5;
    // RT_ROLES_PARTIAL=1: 말 끝 전에 partial, speech_end에 말끝 확률 (11/13 받침말 미리·부름 대답 짧은 기다림을 켜고 두 길을 견줄 때)
    if (process.env.RT_ROLES_PARTIAL === "1") out.push({ type: "speech_start", id, t, recv: t }, { type: "partial", id, text: l.text, stable: l.text.length, recv: end - 0.05 } as VoiceEvent & { recv: number }, { type: "speech_end", id, t0: t, t1: end, turn: 0.9, recv: end + 0.05 });
    else out.push({ type: "speech_start", id, t, recv: t }, { type: "speech_end", id, t0: t, t1: end, recv: end + 0.05 });
    out.push({ type: "final", id, t0: t, t1: end, text: l.text, speaker: l.speaker, turn: 0.9, recv: end + 0.1 } as VoiceEvent & { recv: number });
    out.push({ type: "gap", after_id: id, ms: 300, recv: end + 0.3 }, { type: "gap", after_id: id, ms: 800, recv: end + 0.8 });
    const pause = (l.pauseAfterMs ?? 0) / 1000;
    if (pause >= 1.5) out.push({ type: "gap", after_id: id, ms: 1500, recv: end + 1.5 });
    t += STEP + pause;
  });
  return out;
}

// 화면 reducer로 들어간 미티 이벤트 → 비교할 꼴 (id·시각은 길마다 달라 빼고 종류·역할·글)
const sig = (a: LiveAction): string | null => {
  if (a.src !== "agent") return null;
  const e = a.ev;
  if (e.type === "latency" || e.type === "status") return null; // 잰 시간·건강 상태는 길마다 다르다
  const kind = "kind" in e ? `:${e.kind}` : "";
  const text =
    e.type === "speak" ? e.text : e.type === "queued" || e.type === "hand_raise" ? e.preview : e.type === "private" ? `${e.to}>${e.text}` : e.type === "show" ? `${e.canvas.kind}:${"title" in e.canvas ? e.canvas.title : ""}` : e.type === "prepare" ? e.sentences.join(" ") : e.type === "change_card" ? e.title : e.type === "cancel" ? e.reason : e.type === "settings" ? e.intensity : e.type === "think" ? e.text : "";
  return `${e.type}${kind} ${text}`;
};
const sigs = (xs: LiveAction[]) => xs.map(sig).filter((x): x is string => !!x);
// speak는 소리를 틀기 시작할 때 화면에 넘기니 앞뒤 이벤트와의 차례가 소리 길에 따라 다를 수 있다 → 따로 모아 본다
const order = (xs: string[]) => xs.filter((x) => !x.startsWith("speak"));
const speaks = (xs: string[]) => xs.filter((x) => x.startsWith("speak")).sort();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => boolean, ms: number) => {
  const t = Date.now();
  while (!f() && Date.now() - t < ms) await sleep(50);
};

// 옛 경로: 화면의 LiveClient가 두뇌를 HTTP(라우트 함수 그대로)와 SSE 스트림(라우트 함수 그대로)으로
function oldPath(meetingId: string, token: string, voiceUrl: string, participants: string[]) {
  const got: LiveAction[] = [];
  const clips: { rate: number; bytes: number; stopped: boolean }[] = [];
  const routes = new Map<string, () => Promise<{ POST(req: Request, ctx: { params: Promise<{ meetingId: string }> }): Promise<Response> }>>([
    ["barge", () => import("../../src/app/api/live/[meetingId]/barge/route")],
    ["end", () => import("../../src/app/api/live/[meetingId]/end/route")],
    ["gap", () => import("../../src/app/api/live/[meetingId]/gap/route")],
    ["partial", () => import("../../src/app/api/live/[meetingId]/partial/route")],
    ["respond", () => import("../../src/app/api/live/[meetingId]/respond/route")],
    ["settings", () => import("../../src/app/api/live/[meetingId]/settings/route")],
    ["speech", () => import("../../src/app/api/live/[meetingId]/speech/route")],
    ["utterance", () => import("../../src/app/api/live/[meetingId]/utterance/route")],
  ]);
  // 브라우저 fetch 흉내: /api/live/…는 Next 라우트 함수로, 나머지(음성 서버 /tts…)는 진짜 fetch로
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://local");
    const m = url.pathname.match(/^\/api\/live\/([^/]+)\/([a-z]+)$/);
    if (!m) return fetch(input, init);
    const ctx = { params: Promise.resolve({ meetingId: decodeURIComponent(m[1]) }) };
    const req = new Request(url, init);
    if (m[2] === "stream") return streamRoute.GET(req, ctx);
    const r = routes.get(m[2]);
    return r ? (await r()).POST(req, ctx) : new Response("{}", { status: 404 });
  }) as typeof fetch;
  const audio: AudioOut = { play: () => ({ first: Promise.resolve(), done: Promise.resolve(true), stop() {} }), stream: fakePlayer(clips) };
  const client = new LiveClient({
    meetingId,
    brain: "http://local",
    brainPort: httpBrain({ brain: "http://local", meetingId, token, fetch: f, openStream: fetchStream(f) }),
    voiceUrl,
    fetch: f,
    token,
    participants,
    dispatch: (a) => got.push(a),
    audio,
    quietMs: 100,
    minLeadMs: 100,
  });
  return { got, clips, client };
}

const NAMES = ["OG1-owner-gap", "RC1-research", "FB1-feedback", "SC1-structure", "QM1-quiet-member", "SG1-suggest", "AG2-brainstorm"] as const;
// 역할마다 두뇌가 이것만은 내야 시험이 뜻이 있다 (가짜 모델로)
const MUST: Record<(typeof NAMES)[number], string> = {
  "OG1-owner-gap": "owner_gap",
  "RC1-research": "show",
  "FB1-feedback": "hand_raise:feedback",
  "SC1-structure": "show",
  "QM1-quiet-member": "private:quiet_member",
  "SG1-suggest": "show",
  "AG2-brainstorm": "suggest",
};

type Run = { name: string; brain: string[]; old: string[]; host: string[]; member: string[]; memberName: string };
const runs: Run[] = [];

async function runOne(name: (typeof NAMES)[number]): Promise<Run> {
  const sc = parseScenario(fs.readFileSync(`tests/live/scenarios/${name}.md`, "utf8"));
  const sp = createSpace(`roles-${name}`);
  bindDoc(sp.id, DOC);
  const roles = sc.roles?.length ? Object.fromEntries(["conflict", "owner_gap", "structure", "quiet_member", "research", "feedback", "suggest"].map((k) => [k, sc.roles!.includes(k as never)])) : undefined;
  const req: StartMeetingReq = { spaceId: sp.id, title: sc.title, agenda: sc.agenda, intensity: sc.intensity, participants: sc.participants, docIds: [DOC], ...(roles ? { roles } : {}), ...(sc.mode ? { mode: sc.mode } : {}) };
  const script = voiceScript(sc);
  const [vOld, vNew] = await Promise.all([fakeVoice(script, SCALE), fakeVoice(script, SCALE)]);
  // 옛 경로: /api/live/start가 하던 대로 두뇌를 열고 화면이 붙는다
  await refreshDocs(allowedDocIds(sp.id, [DOC]));
  const mo = startMeeting(req);
  const brainOld: OutEvent[] = [];
  subscribe(mo, (e) => brainOld.push(e));
  await mo.templatesReady;
  const old = oldPath(mo.id, mo.controlToken, vOld.url, sc.participants);
  // 새 경로: 작업자 /internal/start, 호스트 폰 + 조용한 사람 폰(me)
  const rt = await startRtServer({
    ticketSecret: SECRET,
    voiceUrl: vNew.url,
    brain: (t) => localBrain(t.m, t.k),
    authorize: (t) => localKeyOk(t.m, t.k),
    internal: internalHandler("it"),
    session: { client: { quietMs: 100, minLeadMs: 100 }, audio: { tailMs: 50 }, endGraceMs: 2000 },
  });
  const r = await fetch(`http://127.0.0.1:${rt.port}/internal/start`, { method: "POST", headers: { "content-type": "application/json", "x-rt-internal": "it" }, body: JSON.stringify(req) });
  const { meetingId, controlToken } = (await r.json()) as { meetingId: string; controlToken: string };
  await getMeeting(meetingId)!.templatesReady;
  const memberName = sc.participants.at(-1)!;
  const host: LiveAction[] = [];
  const member: LiveAction[] = [];
  const clips: { rate: number; bytes: number; stopped: boolean }[] = [];
  const hp = new RtPhone({ url: rt.url, ticket: signTicket({ m: meetingId, k: controlToken, r: "host", p: sc.participants }, SECRET), audio: true, dispatch: (a) => host.push(a), player: fakePlayer(clips) });
  const mp = new RtPhone({ url: rt.url, ticket: signTicket({ m: meetingId, k: controlToken, r: "member", me: memberName }, SECRET), audio: false, dispatch: (a) => member.push(a) });
  await hp.connect();
  await mp.connect();
  // 둘 다 시작 (옛: 화면이 begin, 새: 호스트 폰이 begin) — 음성 서버가 start를 받으면 대본을 흘린다
  old.client.connectStream();
  await old.client.connectVoice();
  old.client.begin({ save: false });
  hp.cmd({ name: "begin", save: false });
  await Promise.all([vOld.done, vNew.done]);
  // 마지막 줄 뒤 판단(체크리스트 등)이 마저 오게
  const fin = (xs: LiveAction[]) => xs.some((a) => a.src === "agent" && a.ev.type === "checklist" && a.ev.final);
  await until(() => fin(old.got) && fin(host), 8000);
  await sleep(300);
  hp.close();
  mp.close();
  old.client.close();
  await rt.close();
  await Promise.all([vOld.close(), vNew.close()]);
  // 회의를 열 때 미리 굽는 말(templates)은 화면이 붙기 전에 나가 두 길 다 안 받는다
  const brainSigs = sigs(brainOld.filter((ev) => !(ev.type === "prepare" && ev.actionId === "templates")).map((ev) => ({ src: "agent", ev }) as LiveAction));
  return { name, brain: brainSigs, old: sigs(old.got), host: sigs(host), member: sigs(member), memberName };
}

beforeAll(async () => {
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  const docPath = path.join(tmp, "roles-plan.md");
  fs.writeFileSync(docPath, DOC_TEXT);
  const d = await ingestFile(docPath, { extractor: lineExtractor });
  DOC = d.info.id;
  const facts = getFacts(DOC);
  F.deadline = facts.find((x) => x.text.includes("마감"))!.id;
  F.calendar = facts.find((x) => x.text.includes("캘린더"))!.id;
  F.demo = facts.find((x) => x.text.includes("시연"))!.id;
  setLlm(fakeLlm);
  process.env.LIVE_AUTO_PROCESS = "0";
  // 능동형(먼저 꺼내기·맞장구·여는 말)도 켠다: AG2는 먼저 꺼내기로 거든다
  Object.assign(TIMING, { agent: true, paceScale: 0.05, fastFirst: false, decide: false, researchWaitMs: 100, suggestWaitMs: 100, checklistDelayMs: 100, openingDelayMs: 50, cooldownMs: 0, leadMs: { high: 100, mid: 100 } });
  // 대본끼리는 회의·작업자·음성 서버가 따로라 나란히 돌린다 (모델은 가짜라 같은 입력이면 같은 답)
  runs.push(...(await Promise.all(NAMES.filter((n) => !process.env.ROLES_ONLY || n === process.env.ROLES_ONLY).map(runOne))));
}, 120_000);

afterAll(async () => {
  setLlm(null);
  shutdownMeetings();
});

describe("역할 일곱 개: 새 경로가 옛 경로와 같은 이벤트를 같은 차례로 나른다", () => {
  for (const name of NAMES) {
    it(name, () => {
      const r = runs.find((x) => x.name === name)!;
      // 두뇌가 그 역할을 실제로 냈고 옛 경로 화면이 그걸 받았다 (가짜 모델로도 시험이 뜻이 있게)
      expect(r.brain.some((x) => x.includes(MUST[name])), r.brain.join("\n")).toBe(true);
      expect(r.old.some((x) => x.includes(MUST[name])), r.old.join("\n")).toBe(true);
      // 옛 경로 화면은 두뇌가 낸 것을 다 받는다 (기준)
      expect(order(r.old)).toEqual(order(r.brain));
      expect(speaks(r.old)).toEqual(speaks(r.brain));
      // 사설은 받는 사람 폰에만: 옛 경로 화면은 다 받고(화면이 사람마다 걸러 보임) 새 경로 호스트 폰은 "host" 몫만
      const forHost = (xs: string[]) => xs.filter((x) => !x.startsWith("private") || x.includes(" host>"));
      expect(order(r.host)).toEqual(order(forHost(r.old)));
      expect(speaks(r.host)).toEqual(speaks(r.old));
      // 멤버 폰은 자기 몫 사설을 받는다 (남의 사설·host 몫은 안 받는다)
      const priv = r.old.filter((x) => x.startsWith("private"));
      expect(r.member.filter((x) => x.startsWith("private"))).toEqual(priv.filter((x) => x.includes(` ${r.memberName}>`)));
    });
  }
});

// 계약(contract.ts AgentEvent)의 종류 17개를 한 회의 두뇌에서 하나씩 내고, 옛 경로 화면과 새 경로 폰이 다 받는지.
// 대본으로는 안 나오는 것(설정 바뀜, 지연, 건강 상태, 예산, 자동 침묵, 미리 생각, 떠올림, 맞장구, 거둠)까지
const ALL: OutEvent[] = [
  { type: "queued", actionId: "q1", kind: "conflict", preview: "잠깐만요", why: "기획과 달라요", evidence: [] },
  { type: "prepare", actionId: "q1", kind: "conflict", sentences: ["잠깐만요, 기획과 달라요."] },
  { type: "speak", actionId: "q1", kind: "conflict", text: "잠깐만요, 기획과 달라요.", sentences: ["잠깐만요, 기획과 달라요."], evidence: [] },
  { type: "hand_raise", actionId: "h1", kind: "owner_gap", preview: "누가 맡을까요?", evidence: [] },
  { type: "show", actionId: "s1", canvas: { kind: "text", title: "마감", lines: ["11월 2일"] }, ttlMs: 60_000 },
  { type: "private", actionId: "p1", to: "host", kind: "structure", text: "소수 의견이 있어요", evidence: [] },
  { type: "private", actionId: "p2", to: "지호", kind: "quiet_member", text: "지호님 생각은요?", evidence: [] },
  { type: "budget", used: 1, limit: 3, windowMin: 10 },
  { type: "mode", quiet: true, reason: "heated", message: "잠깐 조용히 있을게요" },
  { type: "draft", uttId: 1, kind: "conflict", state: "thinking" },
  { type: "think", kind: "idea", text: "시연 첫 장면" },
  { type: "backchannel", text: "네네" },
  { type: "cancel", actionId: "h1", reason: "stale", note: "주제가 넘어감" },
  { type: "change_card", cardId: "c1", title: "리허설", to: "토요일", evidence: [] },
  { type: "settings", intensity: "mid", by: "screen", participation: 5, roles: { feedback: false } },
  { type: "latency", role: "watch", ms: 100 },
  { type: "status", state: "degraded", message: "판단이 느려요" },
  { type: "checklist", items: [], final: true },
] as OutEvent[];

describe("계약의 미티 이벤트 종류가 다 폰까지 간다", () => {
  it("옛 경로 화면과 새 경로 호스트 폰이 같은 종류를 받고, 사람 몫 사설은 그 사람 폰에만", async () => {
    const { emit } = await import("../../src/lib/live/brain/runtime");
    const v = await fakeVoice([{ type: "tick", t: 0, recv: 30 }]);
    const rt = await startRtServer({ ticketSecret: SECRET, voiceUrl: v.url, brain: (t) => localBrain(t.m, t.k), authorize: (t) => localKeyOk(t.m, t.k), internal: internalHandler("it"), session: { client: { quietMs: 50, minLeadMs: 50 }, endGraceMs: 2000 } });
    const sp = createSpace("all-types");
    const req: StartMeetingReq = { spaceId: sp.id, title: "종류", agenda: [], intensity: "mid", participants: ["기헌", "지호"] };
    const r = await fetch(`http://127.0.0.1:${rt.port}/internal/start`, { method: "POST", headers: { "content-type": "application/json", "x-rt-internal": "it" }, body: JSON.stringify(req) });
    const { meetingId, controlToken } = (await r.json()) as { meetingId: string; controlToken: string };
    const m = getMeeting(meetingId)!;
    await m.templatesReady;
    // 같은 두뇌 회의에 옛 화면(SSE)과 새 폰 둘(호스트, 지호)이 같이 붙는다
    const old = oldPath(meetingId, controlToken, v.url, req.participants!);
    const host: LiveAction[] = [];
    const member: LiveAction[] = [];
    const hp = new RtPhone({ url: rt.url, ticket: signTicket({ m: meetingId, k: controlToken, r: "host" }, SECRET), audio: true, dispatch: (a) => host.push(a), player: fakePlayer([]) });
    const mp = new RtPhone({ url: rt.url, ticket: signTicket({ m: meetingId, k: controlToken, r: "member", me: "지호" }, SECRET), audio: false, dispatch: (a) => member.push(a) });
    await hp.connect();
    await mp.connect();
    old.client.connectStream();
    await old.client.connectVoice();
    old.client.begin({ save: false });
    hp.cmd({ name: "begin", save: false });
    await sleep(300);
    for (const ev of ALL) {
      emit(m, ev);
      await sleep(ev.type === "speak" ? 400 : 30);
    }
    await sleep(500);
    // 우리가 낸 첫 이벤트(q1)부터 (회의를 열 때 두뇌가 스스로 낸 지연 기록 등은 뺀다)
    const types = (xs: LiveAction[]) => {
      const t = xs.flatMap((a) => (a.src === "agent" ? [a.ev.type === "private" ? `private>${a.ev.to}` : a.ev.type] : []));
      return t.slice(t.indexOf("queued"));
    };
    const want = ALL.map((e) => (e.type === "private" ? `private>${e.to}` : e.type));
    // 옛 화면은 다 받는다 (사람마다 거르는 건 화면 몫). 상태(status)는 화면이 붙을 때 한 번 더 올 수 있어 겹친 것은 뺀다
    const uniq = (xs: string[]) => xs.filter((x, i) => xs.indexOf(x) === i);
    expect(uniq(types(old.got))).toEqual(want);
    expect(uniq(types(host))).toEqual(want.filter((x) => x !== "private>지호"));
    expect(types(member).filter((x) => x.startsWith("private"))).toEqual(["private>지호"]);
    hp.close();
    mp.close();
    old.client.close();
    await rt.close();
    await v.close();
  }, 20_000);
});
