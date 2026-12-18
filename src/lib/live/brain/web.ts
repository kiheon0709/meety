// 미티 두뇌: web (11/10 meeting.ts에서 나눔, 동작은 그대로 — docs/plan/brain-structure.md)
import crypto from "node:crypto";
import { type Evidence } from "../contract";
import { uttLine, type Utt } from "../context";
import { ROLE_MODELS, type ModelChoice } from "../models";
import { type CallResult } from "../llm";
import { ANSWER_SYSTEM, WEB_SYSTEM, splitWebQuery, parseLines } from "../prompts";
import { hasWakeWord, looksLikeAnswer, overlap, splitSentences } from "../rules";
import type { Meeting } from "./state";
import { ask, emit, fail, record } from "./runtime";
import { latestId, latestRealId, rolling, stateBlock } from "./memory";
import { markReady, newCandidate } from "./conflict";
import { chan, sayNow, stripSpokenIds } from "./speak";
import { capSpoken } from "./answer";
import { keepThought, meetyBusy, sayProactive } from "./proactive";
import { guardWebQuery } from "../../guard/live";
import { TRAIL, fire, hold, step, type HoldCode } from "../trail";
import { GROUND, carryGround, groundShadow } from "../ground-shadow";

// 사건 기록: 리서치가 웹에서 찾는 길의 판정 (TRAIL.on일 때만 부른다). 부름(call)으로 찾는 것은 대답 길이라 역할 판정이 아니어서 안 적는다.
// via: 리서치 카드에서 온 웹 찾기는 web, 먼저 꺼내기의 찾아보기(lookup)에서 온 것은 plan_web
const webVia = (via: WebVia) => (via === "lookup" ? "plan_web" : "web");
const webHold = (m: Meeting, via: WebVia, u: { id: number }, code: HoldCode, extra?: Record<string, unknown>) => {
  if (via !== "call") hold(m, Date.now(), "research", code, { uttId: u.id, via: webVia(via), ...extra });
};

// ── 웹에서 찾기 (11/1 기헌): 기록·자료에 없는 바깥 정보. Claude API 웹 검색 도구(서버 도구)를 붙여 한 번 부른다 ──
// 대답 줄을 막지 않게 늘 뒤에서. 결과는 출처(웹) 카드로, 부른 말이면 한 문장으로 답하고, 리서치·찾아보기는 다이얼이 소리면 한 문장.
// 웹 내용은 기록·결정으로 안 남긴다(m.found에도 안 넣음). 결과 속 지시문은 WEB_SYSTEM이 데이터로만 다룬다.
export const WEB = {
  on: process.env.LIVE_WEB !== "0",
  maxPerMeeting: Number(process.env.LIVE_WEB_MAX) || 10, // 회의당 부르는 횟수 상한 (검색 한 번 $0.01 + 토큰)
  maxUses: 1, // 한 번 부를 때 검색 횟수
  timeoutMs: 20_000,
  choice: { ...ROLE_MODELS.speak, hedgeMs: undefined } as ModelChoice, // 늦어도 한 번 더 보내지 않는다(검색 값이 두 번)
};
export const WEB_ACK = "한번 찾아볼게요.";
export const WEB_DOMAIN = /\s*[(（][^()（）]*\b[a-z0-9-]+\.(?:com|net|org|kr|io|ai|co|me|ooo)\b[^()（）]*[)）]/gi;
export type WebVia = "call" | "research" | "lookup";
export interface WebLog {
  uttId: number;
  via: WebVia;
  query: string;
  ms?: number;
  searches: number;
  cost: number;
  sources: { title: string; url: string }[];
  reply: string | null;
  note?: string;
}
export const WEB_WAIT = "지금 찾고 있어요, 금방 알려 드릴게요.";
export const WEB_NUDGE = "그거 지금 찾아보고 있어요.";
export interface WebOut {
  say: string[];
  sources: { title: string; url: string }[];
}
// 웹 검색 하나 (TTS 파이프라인처럼 이어지게, 11/2 기헌): 찾는 중에도 들고 있어서 같은 물음이 오면 붙고, 끝나면 붙은 부름에 대답한다
export interface WebJob {
  query: string;
  via: WebVia;
  u: Utt; // 찾기를 시작한 말
  done: boolean;
  out: WebOut | null; // 못 찾았거나 실패하면 null
  waiters: { u: Utt; query: string }[]; // 찾는 사이 같은 걸 물은 부름 — 결과가 나오면 그 대답으로
  nudged: boolean; // "그거 지금 찾아보고 있어요."를 이미 했음 (한 번만)
}
// 같은 걸 찾는(찾은) 검색 — 겹침 기준은 검색어끼리 0.6 (못 찾은 건 다시 찾을 수 있게 뺀다)
// 양쪽으로 본다 — 리서치가 "회의 AI 시장 규모 AI meeting assistant market size"로, 부름이 "회의 AI 시장 규모 2025"로 찾으면 한쪽 비율만으론 0.6이 안 된다 (11/2 S6 상황 5)
// 찾은 결과엔 없는 숫자(연도 등)를 사람이 물으면 다른 물음 — "27년도에는?"은 "회의 AI 시장 규모"(2025·2026년 답)와 검색어가 겹쳐도 새로 찾는다 (11/2 실제 녹음 s5-t1: 세 번 옛 답)
// 검색어의 숫자는 안 본다 — 모델이 "그거 얼마예요?"에 스스로 "2025"를 붙이기도 한다 (11/2 S6 상황 5)
export const answers = (j: WebJob, said: string) => !!j.out && (said.match(/\d+/g) ?? []).every((n) => `${j.query} ${j.out!.say.join(" ")}`.includes(n));
export function webJobFor(m: Meeting, query: string, said = ""): WebJob | undefined {
  return m.webJobs.find((j) => Math.max(overlap(j.query, query), overlap(query, j.query)) >= 0.6 && (!j.done || answers(j, said)));
}
export const webTitle = (query: string) => `웹에서 찾음 · ${query.length > 30 ? `${query.slice(0, 29)}…` : query}`;
export const webEvidence = (out: WebOut): Evidence[] => out.sources.map((s) => ({ label: `웹 · ${s.title}`, loc: s.url }));
export function webCard(m: Meeting, job: WebJob, actionId: string) {
  const out = job.out!;
  emit(m, { type: "show", actionId, canvas: { kind: "text", title: webTitle(job.query), lines: [...out.say, ...out.sources.map((s) => `출처(웹): ${s.title} — ${s.url}`)] }, ttlMs: 90_000 });
}
// 부름에 대답: 카드 + 한두 문장 (이미 끝난 결과로도, 찾는 중에 붙은 부름에도)
export function webAnswer(m: Meeting, u: Utt, job: WebJob) {
  webCard(m, job, crypto.randomUUID());
  sayNow(m, "answer", job.out!.say.flatMap(splitSentences), webEvidence(job.out!), u);
}

export async function webResearch(m: Meeting, u: Utt, query: string, via: WebVia): Promise<void> {
  const log = (e: Partial<WebLog>) => m.webLog.push({ uttId: u.id, via, query, searches: 0, cost: 0, sources: [], reply: null, ...e });
  const tell = (text: string) => {
    if (via === "call" && !m.ended) sayNow(m, "answer", [text], [], u);
  };
  // 같은 걸 찾는 중이거나 찾았으면 다시 안 찾는다. 부름이면: 찾는 중엔 그 검색에 붙고(대답은 결과가 나올 때), 끝났으면 그 결과로 바로
  const same = webJobFor(m, query, u.text);
  if (same && via === "call") {
    if (!same.done) {
      same.waiters.push({ u, query });
      return void log({ note: `찾는 중인 검색에 붙음 (${same.via} · "${same.query}")` });
    }
    log({ reply: same.out!.say.join(" "), sources: same.out!.sources, note: `이미 찾은 결과로 (${same.via} · "${same.query}")` });
    return webAnswer(m, u, same);
  }
  if (same) {
    log({ note: "같은 걸 이미 찾음" });
    if (TRAIL.on) webHold(m, via, u, "dup");
    return;
  }
  // 방어 겹 5: 검색어에 회의에서 말하지 않은 팀 자료 구절·숫자가 섞이면 바깥(검색)으로 내보내지 않는다 (src/lib/guard/live.ts)
  if (!guardWebQuery(m, query)) {
    log({ note: "검색어에 팀 자료가 섞여 안 찾음" });
    if (TRAIL.on) webHold(m, via, u, "check_fail", { by: "web_query_guard" });
    return tell("그건 우리 자료 내용이라 웹 검색에는 넣지 않을게요.");
  }
  if (!WEB.on || m.webOff) {
    log({ note: m.webOff ? `꺼짐 (${m.webOff})` : "꺼짐 (LIVE_WEB=0)" });
    if (TRAIL.on) webHold(m, via, u, "no_source", { by: "web_off" });
    return tell("지금은 웹 검색이 꺼져 있어요.");
  }
  if (m.webCalls >= WEB.maxPerMeeting) {
    log({ note: `회의당 상한 ${WEB.maxPerMeeting}회` });
    if (TRAIL.on) webHold(m, via, u, "cap", { by: "web_max" });
    return tell("이번 회의에선 웹 검색을 다 써서 더 못 찾아요.");
  }
  const job: WebJob = { query, via, u, done: false, out: null, waiters: [], nudged: false };
  m.webJobs.push(job);
  m.webCalls++;
  emit(m, { type: "draft", uttId: u.id, kind: "research", state: "thinking", why: `웹에서 찾는 중 · ${query}` }); // 화면 "찾는 중" — 끝나면 dropped
  if (TRAIL.on && via !== "call") step(m, Date.now(), "research", "search_start", { uttId: u.id, via: webVia(via) });
  const t0 = Date.now();
  const recent = m.utts.filter((x) => !x.echo && x.id <= u.id).slice(-4).map(uttLine).join("\n");
  let r: CallResult<unknown> | undefined;
  let failed = "";
  try {
    r = await ask(m, "speak", {
      system: [WEB_SYSTEM],
      user: `## 최근 회의 (무엇을 찾는지 알아듣는 데만 쓴다)\n${recent || "(없음)"}\n\n## 찾을 것\n${query}`,
      maxTokens: 400,
      webSearch: { maxUses: WEB.maxUses },
      choice: WEB.choice,
      timeoutMs: WEB.timeoutMs,
      maxRetries: 0,
      meety: via === "call" ? "answer" : "research", // 부름이면 대답 몫, 리서치와 스스로 찾기는 research
    }, true); // 회의 건강 상태엔 안 셈 — 웹이 안 돼도 회의 판단은 그대로
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const status = (e as { status?: number }).status;
    if ((status === 400 || status === 403) && /web.?search/i.test(msg)) m.webOff = msg.slice(0, 160); // 계정에서 꺼짐 — 콘솔에서 켜야 한다
    log({ ms: Date.now() - t0, note: `실패: ${msg.slice(0, 160)}` });
    fail(m, "web", e);
    failed = "웹 검색이 지금 안 돼요.";
  }
  let out: WebOut | null = null;
  if (r) {
    record(m, r.stat);
    const web = r.web ?? { searches: 0, sources: [] };
    // 괄호 속 사이트 주소("(money.luvpp.com)")는 소리로 읽히면 안 된다 — 출처는 카드가 보여 준다 (11/2 S6 상황 2)
    const say = capSpoken(parseLines(r.text).lines.map((l) => stripSpokenIds(l).replace(WEB_DOMAIN, "")).filter(Boolean)).slice(0, 2);
    // 설명 뒤에 "NONE"을 붙여 쓰는 일이 있다 ("…맞는다고 보기 어렵습니다. NONE"이 소리로 나감, 11/14 실제 부름 bench) — 어느 줄에든 NONE이면 못 찾음
    const none = !say.length || say.some((l) => /(^|[\s.])NONE[.!]?$/i.test(l.trim())) || !web.sources.length;
    if (!none) out = { say, sources: web.sources };
    log({ ms: Date.now() - t0, searches: web.searches, cost: r.stat.cost, sources: web.sources, reply: none ? null : say.join(" "), ...(web.error ? { note: `검색 도구 오류 ${web.error}` } : {}) });
  }
  job.done = true;
  job.out = out;
  emit(m, { type: "draft", uttId: u.id, kind: "research", state: "dropped", why: out ? "카드로" : "못 찾음" });
  if (m.ended) return void (TRAIL.on && webHold(m, via, u, "ended"));
  const entry = m.webLog[m.webLog.length - 1];
  // 부름(시작한 게 부름이거나 찾는 사이 붙은 부름): 그 부름의 대답으로 — 여럿이 붙었으면 가장 나중 부름에 한 번
  const caller = [...(via === "call" ? [{ u, query }] : []), ...job.waiters].at(-1);
  if (caller) {
    // 사건 기록: 리서치로 시작한 찾기에 부름이 붙어 대답 길이 결과를 가져감
    if (TRAIL.on) webHold(m, via, u, "addressed", { by: "web_waiter" });
    if (job.waiters.length) entry.note = `${entry.note ? `${entry.note} · ` : ""}붙은 부름 ${job.waiters.length}개에 대답`;
    if (!out) return void sayNow(m, "answer", [failed || "웹에서 마땅한 걸 못 찾았어요."], [], caller.u);
    // 찾는 사이 붙은 부름이 결과에 없는 숫자를 물었으면 그걸로 새로 찾는다 (옛 답을 대답으로 내지 않게)
    if (!answers(job, caller.u.text)) return webResearch(m, caller.u, caller.query, "call");
    return webAnswer(m, caller.u, job);
  }
  // 사건 기록: 찾기가 실패했으면 judge_failed, 찾았는데 쓸 게 없으면 no_source (실패 글은 안 넣는다)
  if (!out) return void (TRAIL.on && webHold(m, via, u, failed ? "judge_failed" : "no_source"));
  // 리서치: 찾는 사이 팀원이 답했으면 안 낸다 (research와 같은 규칙)
  if (via === "research" && m.utts.some((x) => x.id > u.id && !x.echo && looksLikeAnswer(x.text))) {
    entry.note = "찾는 사이 답이 나옴";
    if (TRAIL.on) webHold(m, via, u, "answered_by_human");
    return;
  }
  const ch = chan(m, "research");
  const voice = ch === "voice" && !meetyBusy(m) && latestRealId(m) - u.id <= 2; // 새 후보를 만들기 전에 본다(그 후보도 '준비 중'이라)
  const c = newCandidate(m, u, "research", { sentences: [`찾아봤는데요, ${out.say[0]}`], evidence: webEvidence(out), verified: true, staleAfter: 2 });
  c.why = "웹에서 찾아봤어요";
  if (GROUND.mode === "shadow") carryGround.web(c, query, out.sources); // 근거 검사 그림자: 찾은 곳(바깥 글)과 찾기 결과를 후보 안 칸에 (세지 않는 칸)
  webCard(m, job, c.actionId);
  if (TRAIL.on) fire(m, Date.now(), "research", "card", { actionId: c.actionId, uttId: u.id, via: webVia(via) });
  if (GROUND.mode === "shadow") groundShadow.out(m, c, "web", out.say); // 근거 검사 그림자: 카드에 나간 글 (세기만 한다)
  if (voice) {
    entry.note = "카드 + 한 문장";
    c.queued = true;
    emit(m, { type: "queued", actionId: c.actionId, kind: c.kind, preview: c.sentences[0], why: c.why, evidence: c.evidence.slice(0, 1) });
    return markReady(m, c);
  }
  c.state = "shown";
  c.t.delivered = Date.now();
  if (ch !== "voice") return void (entry.note = `카드만 (다이얼 ${m.participation})`);
  // 소리 채널인데 지금은 말할 차례가 아님(미티가 말하는 중·대화가 넘어감) → 들고 있다가 다음 긴 침묵에 (webHeldTick)
  entry.note = `카드 + 들고 있음 (${meetyBusy(m) ? "미티가 다른 말 하는 중" : "대화가 넘어감"})`;
  const held: Held = { u, query, line: out.say[0], evidence: webEvidence(out), at: Date.now(), web: true };
  if (GROUND.mode === "shadow") carryGround.held(c, held); // 근거 검사 그림자: 나중에 말할 때 같은 근거와 찾기 결과로 보게 (세지 않는 칸)
  m.webHeld.push(held);
}

export interface Held {
  u: Utt; // 찾기를 시작한 말
  query: string;
  line: string; // 말할 한 문장 (앞에 "아까 그거 찾아봤는데요, "를 붙인다)
  evidence: Evidence[];
  at: number;
  web: boolean; // 웹 결과(웹 로그에 남김) · 아니면 기록·자료에서 찾은 것
}
// "아 그거요, …"로 시작하는 대답 글을 "아까 그거 찾아봤는데요, " 뒤에 붙일 때 앞머리를 뗀다
export const stripOpenerLead = (s: string) => s.replace(/^(아\s*그거요|아\s*그거|음…?|네)\s*[,.]?\s*/, "");
// 긴 침묵마다 (onGap): 들고 있는 웹 결과를 말할 차례면 "아까 그거 찾아봤는데요, …" — 주제가 넘어갔으면 버린다.
// 스스로 찾는 중인데 팀이 같은 물음을 다시 하고 조용하면 한 번만 "그거 지금 찾아보고 있어요."
export const WEB_HOLD = { maxMs: 120_000, maxUtts: 8 };
export function webGapTick(m: Meeting, afterId: number, ms: number) {
  if (m.ended || ms < 800 || afterId !== latestId(m) || meetyBusy(m) || chan(m, "research") !== "voice") return;
  const latest = latestRealId(m);
  const last = m.utts.find((x) => x.id === afterId);
  if (ms >= 1500 && last && !last.echo && !hasWakeWord(last.text)) {
    const job = m.webJobs.find((j) => !j.done && j.via !== "call" && !j.nudged && last.id > j.u.id && (overlap(j.u.text, last.text) >= 0.5 || overlap(j.query, last.text) >= 0.5));
    if (job) {
      job.nudged = true;
      m.webLog.push({ uttId: last.id, via: job.via, query: job.query, searches: 0, cost: 0, sources: [], reply: null, note: "같은 물음이 다시 나옴 — 찾는 중이라고 한 번" });
      return sayNow(m, "ack", [WEB_NUDGE], [], last);
    }
  }
  while (m.webHeld.length) {
    const h = m.webHeld.shift()!;
    const since = m.utts.filter((x) => !x.echo && x.id > h.u.id).slice(-3);
    const near = (a: string, b: string) => Math.max(overlap(a, b), overlap(b, a)) >= 0.2; // 짧은 말끼리라 양쪽으로 본다
    const onTopic = latest - h.u.id <= 2 || since.some((x) => near(h.query, x.text) || near(h.u.text, x.text));
    const note = (n: string) => h.web && m.webLog.push({ uttId: afterId, via: "research", query: h.query, searches: 0, cost: 0, sources: [], reply: null, note: n });
    if (Date.now() - h.at > WEB_HOLD.maxMs || latest - h.u.id > WEB_HOLD.maxUtts || !onTopic) {
      note("들고 있던 결과 — 주제가 넘어가서 버림");
      // 사건 기록: 카드는 이미 나갔고, 같이 하려던 한 문장을 주제가 넘어가 버림
      if (TRAIL.on) hold(m, Date.now(), "research", "stale_agenda", { uttId: h.u.id, via: h.web ? "web" : "records", at: "held_line" });
      continue;
    }
    note("들고 있던 결과 — 지금 말함");
    const c = newCandidate(m, last ?? h.u, "research", { sentences: [`아까 그거 찾아봤는데요, ${stripOpenerLead(h.line)}`], evidence: h.evidence, verified: true, staleAfter: 1 });
    c.why = "웹에서 찾아봤어요";
    if (GROUND.mode === "shadow") carryGround.copy(h, c); // 근거 검사 그림자: 들고 있던 결과의 근거와 찾기 결과 (세지 않는 칸)
    c.queued = true;
    emit(m, { type: "queued", actionId: c.actionId, kind: c.kind, preview: c.sentences[0], why: c.why, evidence: c.evidence.slice(0, 1) });
    return markReady(m, c);
  }
}

// 사건 기록: 먼저 꺼내기의 찾아보기가 아무것도 안 낸 자리 (TRAIL.on일 때만 부른다)
const planLookupHold = (m: Meeting, atId: number, code: HoldCode, extra?: Record<string, unknown>) => hold(m, Date.now(), "research", code, { uttId: atId, via: "plan", tag: "LOOKUP", ...extra });
// 뒤에서 찾아보기: 우리 기록·자료에서. 바깥 정보면 "웹: " 줄을 내고 웹에서 (webResearch)
export async function lookup(m: Meeting, query: string, startId: number, atId: number): Promise<void> {
  const u: Utt = m.utts.find((x) => x.id === atId) ?? { id: atId, t0: 0, t1: 0, text: query, receivedAt: Date.now() };
  const roll = rolling(m, atId);
  const r = await ask(m, "speak", {
    system: [ANSWER_SYSTEM, m.ctx.text, ...stateBlock(m)],
    user: `${roll.text}\n\n## 질문 (미티가 스스로 찾아보는 것 — 기록·자료에 없으면 NONE 한 줄, 바깥 정보면 "웹: " 줄)\n${query}`,
    maxTokens: 300,
    meety: "research",
  }, true);
  record(m, r.stat);
  const { lines: all, ids } = parseLines(r.text);
  const web = splitWebQuery(all);
  if (web.query) return webResearch(m, u, web.query, "lookup");
  const lines = web.lines;
  // 사건 기록: 먼저 꺼내기의 찾아보기(LOOKUP)는 리서치 판정으로 적는다 (via plan)
  if (!lines.length || /^NONE\b/i.test(lines[0]) || !ids.length || m.ended) return void (TRAIL.on && planLookupHold(m, atId, m.ended ? "ended" : "no_source"));
  // 못 찾았다는 말("기록엔 전환율 숫자가 없어요")은 안 꺼낸다 — 리서치(team-roles research)와 같은 거름.
  // 11/10 실제 부름 r2-rate: 자료에 2.3%가 있는데 "아까 그거 찾아봤는데요, 지난달 인스타 전환율은 기록엔 없어요"를 소리로 냈다
  if (lines.some((l) => /(기록|자료)(에는|엔|에)[^.?!]*없/.test(l))) {
    m.planLog.push({ uttId: atId, trigger: "찾아보기", tag: "LOOKUP", text: lines[0], note: "못 찾음 — 안 함" });
    if (TRAIL.on) planLookupHold(m, atId, "no_source");
    return;
  }
  // 리서치가 2분 안에 같은 걸 찾아 말했으면(카드·소리) 또 꺼내지 않는다 (11/2 리허설 상황 2: 2.3%를 두 번)
  const said = m.cands.filter((c) => c.kind === "research" && c.state !== "dropped" && Date.now() - c.t.final < 120_000);
  if (said.some((c) => overlap(lines[0], c.sentences.join(" ")) >= 0.35 || ids.some((i) => c.nodeIds.includes(i) || c.factIds.includes(i) || c.evidence.some((e) => e.nodeId === i)))) {
    m.planLog.push({ uttId: atId, trigger: "찾아보기", tag: "LOOKUP", text: lines[0], note: "리서치가 방금 같은 걸 냄 — 안 함" });
    if (TRAIL.on) planLookupHold(m, atId, "dup");
    return;
  }
  m.found.push({ query, lines });
  // 대화가 그사이 크게 안 넘어갔으면 바로 꺼낸다. 넘어갔으면 생각으로 보관 — 다음 먼저 꺼내기가 고를 수 있게
  if (latestRealId(m) - startId > 1 || meetyBusy(m)) {
    // 사건 기록: 대화가 넘어갔으면 뒤처진 생각, 아니면 미티가 다른 말을 하는 중 (meetyBusy를 다시 부르지 않고 앞 조건으로 가른다)
    if (TRAIL.on) planLookupHold(m, atId, latestRealId(m) - startId > 1 ? "stale_think" : "busy", { kept: true });
    return keepThought(m, "LOOKUP", `아까 그거 찾아봤는데요, ${lines[0]}`, atId);
  }
  if (GROUND.mode === "shadow") carryGround.lookup(m, query, ids); // 근거 검사 그림자: 이 찾아보기의 결과를 맡겨 두면 sayProactive 안에서 생기는 리서치 후보가 가져간다
  sayProactive(m, "LOOKUP", [`아까 그거 찾아봤는데요, ${lines[0]}`, ...lines.slice(1, 2)], ids);
  if (GROUND.mode === "shadow") carryGround.lookupEnd(m); // 근거 검사 그림자: 후보가 안 생겼으면 맡긴 것을 비운다
  void u;
}
