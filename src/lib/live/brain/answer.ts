// 미티 두뇌: answer (11/10 meeting.ts에서 나눔, 동작은 그대로 — docs/plan/brain-structure.md)
import crypto from "node:crypto";
import { evidenceFor, type Utt } from "../context";
import { ANSWER_MODEL } from "../models";
import { ANSWER_SYSTEM, SOLO_SYSTEM, splitWebQuery, parseLines } from "../prompts";
import { isGreeting, GREETING_TEXT, isRequest, isOpinionAsk, SHORT_FILLER, stripLeadFiller, callWithoutQuestion, isTrailingCall, joinWakeSplits, cleanText, hasWakeWord, FACT_ONLY_LEAD, isBareCall, isCommaCall, isNudge, isRecordQuestion, isWebAck, overlap, isWebAsk, isWebFiller, FILLER, isBackchannel, isHideRecordingRequest, isIdentityRequest, isLeadingCall, isVocative, parseSettingsCommand, splitSentences } from "../rules";
import { TIMING, voiceOut } from "./state";
import type { Meeting } from "./state";
import { ask, canThink, emit, fail, record, track } from "./runtime";
import { latestId, latestRealId, rolling, stateBlock } from "./memory";
import { PREFIX_SAME } from "./watch";
import { sayNow, stripSpokenIds } from "./speak";
import { speakingAfter } from "./proactive";
import { WEB, WEB_ACK, WEB_WAIT, webJobFor, webResearch } from "./web";
import { lookupOnCall, NOT_IN_RECORDS, startLookup } from "./lookup";
import { holdBack } from "../../guard/inbound";
import { leanRoute } from "../../ai/lean";

export function filler(m: Meeting, u: Utt, text: string) {
  if (!text) return void (m.lastFillerText = ""); // 받침말 없이 (다음 의견 물음은 "음," 할 수 있게)
  if (Date.now() - m.lastFillerAt < TIMING.fillerAgainMs) return;
  m.lastFillerAt = Date.now();
  m.fillerUtt = u.id;
  m.lastFillerText = text;
  sayNow(m, "ack", [text], [], u);
}
// 부름 대답 앞 받침말 고르기 (11/14 기헌 "음.. 어색하다"): 웹을 찾는 부름(몇 초 걸림)만 긴 "네, 한번 찾아볼게요.", 나머지는 한 음절.
// 사실·기록 물음은 "네,", 의견 물음은 "음,". 바로 앞 받침말과 같은 글자는 피한다(같은 소리가 잇달아 나면 기계 같다)
// 빈 글이면 받침말 없이 바로 대답
export function shortFiller(m: Meeting, text: string): string {
  if (isGreeting(text)) return "";
  if (isWebAsk(text) && !isRecordQuestion(text)) return FILLER.web;
  if (isRequest(text)) return SHORT_FILLER.request;
  if (isOpinionAsk(text)) return m.lastFillerText === SHORT_FILLER.opinion ? "" : SHORT_FILLER.opinion; // "음,"은 가끔 — 잇달아 안 냄
  return ""; // 사실 물음·못 가린 말
}

// question: 앞 부름과 합친 물음 (맨 부름 "미티." 뒤 다음 말 등). 없으면 이 말 그대로
export function fastCall(m: Meeting, u: Utt, question?: string) {
  if (question === undefined && callWithoutQuestion(u.text)) {
    // 물음 없는 부름: callFollowMs 안의 다음 말을 이 부름의 물음으로 잇는다 (utterance.ts). 맨 부름은 "네?"로 받는다
    const bare = isBareCall(u.text);
    m.awaitCall = { id: u.id, until: Date.now() + TIMING.callFollowMs, text: bare ? "" : u.text, u };
    if (bare) {
      // 이미 다음 말을 시작했으면 "네?"는 안 한다 — 지휘가 사람 말이 끝나길 기다렸다 내서 물음 뒤에 "네?"가 들린다
      const busy = speakingAfter(m, u.id);
      m.partialLog.push({ uttId: u.id, stable: 0, reason: busy ? "맨 부름: 이어 말하는 중이라 '네?' 안 함" : "맨 부름: '네?'" });
      if (!busy) filler(m, u, FILLER.what);
      return;
    }
    // "…정해요, 미티.": 곧 이어 말하지 않으면(partial이 안 오면) 그 말만으로 대답한다
    setTimeout(() => holdDone(m, u.id), TIMING.callHoldMs);
    return;
  }
  // 판단이 꺼졌으면(키·인증) 바로 사과. 쉬는 중(연결 끊김 등)이면 부름은 한 번 해 본다 — 몇 초 끊김은 이미 풀렸을 수 있다 (11/2 실제 녹음: 두 번 다 바로 사과)
  if (m.health.state === "down") return sayNow(m, "answer", [NO_ANSWER_TEXT], [], u);
  const said = takeDraft(m, u.id, u.text, "final");
  // 쓰는 중인 초안이 이 말을 덮으면 받침말은 미룬다 — "네, 잠깐만요."(1.4초)가 먼저 나면 초안 줄이 그 뒤로 밀린다 (11/14 새 팀 bench: 초안을 final에 말했는데
  // 내용 첫 소리 1.73초 = 받침말 끝). 초안이 끝내 안 되면 대답 줄(runAnswer)이 그때 받침말을 낸다
  if (!said && !draftPending(m, u.id, u.text)) callFiller(m, u);
  queueAnswer(m, { u, mode: "call", question: question ?? u.text, ...(said !== undefined ? { said } : {}) });
}
function holdDone(m: Meeting, id: number) {
  const w = m.awaitCall;
  if (!w || w.id !== id || w.text === "" || m.ended) return;
  // 이어 말하는 중이면 그 말의 final이 물음으로 잇는다(utterance.ts). 그 말이 비거나 맞장구뿐이면 기다림이 끝날 때 이 말만으로
  if (speakingAfter(m, id)) return void setTimeout(() => holdDone(m, id), Math.max(50, Math.min(500, w.until - Date.now())));
  m.awaitCall = undefined;
  fastCall(m, w.u, w.u.text);
}
// 물음 없는 부름 뒤 이 말이 그 부름의 물음인가: 기다리는 시간 안, 부름보다 뒤의 말, 맞장구만은 아님. 맞으면 합친 물음을 돌려주고 기다림을 푼다
export function takeCallFollow(m: Meeting, u: Utt): string | undefined {
  const w = m.awaitCall;
  if (!w || u.id <= w.id) return undefined;
  if (Date.now() > w.until) {
    m.awaitCall = undefined;
    if (w.text) fastCall(m, w.u, w.u.text); // 뒤 부름은 기다림이 끝났으니 그 말만으로
    return undefined;
  }
  if (isBackchannel(u.text)) return undefined;
  m.awaitCall = undefined;
  // "미티." 하고 쉬지 않고 바로 물으면 "네?"는 지휘가 사람 말이 끝나길 기다리다 물음 뒤에 낸다 (11/14 새 팀: "네?"가 물음 끝 0.4초 뒤, 대답 바로 앞).
  // 물음이 왔으니 아직 안 난 "네?"는 거둔다 (이미 났으면 지휘가 그냥 넘긴다)
  for (const c of m.cands) if (c.kind === "ack" && c.uttId === w.id && c.state === "spoken") emit(m, { type: "cancel", actionId: c.actionId, reason: "stale", note: "물음이 이어짐" });
  return w.text ? `${w.text} ${u.text}` : u.text;
}

// 받침말은 대답이 없는 첫 부름에만 — 이미 대답을 만들고 있으면 그 대답을 끊지 않게 안 한다
export function callFiller(m: Meeting, u: Utt) {
  if (m.answering) return;
  // 대답 글이 아직 안 오기 시작했을 때만 — 첫 토큰이 왔으면 첫 문장이 곧 나와서, 받침말은 바로 뒤 대답과 겹쳐 들린다
  setTimeout(() => {
    if (m.ended || m.lastAnsweredUtt >= u.id || m.streamingFor >= u.id) return;
    filler(m, u, shortFiller(m, u.text)); // 1:1도 같은 짧은 받침말 (전엔 "음…" 생각 소리 — 매번 "음…"이라 어색했다)
  }, TIMING.fillerMs);
}
// 받침말 미리 (MEETY_EARLY_ACK=1, 11/13 지연 500ms): 말끝 확률이 높은 speech_end에서 지휘가 그 말의 마지막 partial을 넘긴다(partial end).
// 부르는 꼴이면 final(약 0.13초 뒤)을 기다리지 않고 받침말을 낸다. MEETY_EARLY_PRE=1이면 대답도 그 글로 미리 시작한다(startPre, final이 다르면 버림).
// final이 오면 fastCall의 받침말은 fillerAgainMs에 걸려 다시 안 나간다. 설정 명령·정해진 답(사람인 척, 녹음)은 final에서만.
// 잘못 낸 받침말(final이 부름이 아님)은 m.partialLog "받침말 미리"와 final로 센다 (docs/plan/latency-500-2026-11-13.md)
export function earlyAck(m: Meeting, id: number, raw: string) {
  if (!TIMING.earlyAck || m.ended || id <= latestId(m) || m.health.state === "down") return;
  const t = joinWakeSplits(cleanText(raw));
  if (!hasWakeWord(t) || !(isVocative(t) || isCommaCall(t) || isBareCall(t) || isTrailingCall(t))) return;
  if (!isBareCall(t) && callWithoutQuestion(t)) return; // "…정해요, 미티.": 물음이 뒤에 올 수 있어 final에서 정한다
  if (parseSettingsCommand(t, "high") || parseSettingsCommand(t, "low") || isIdentityRequest(t) || isHideRecordingRequest(t) || holdBack(t)) return;
  const u: Utt = { id, t0: 0, t1: 0, text: t, receivedAt: Date.now() };
  m.partialLog.push({ uttId: id, stable: t.length, reason: "받침말 미리" });
  if (isBareCall(t)) return filler(m, u, FILLER.what);
  // 인사는 받침말 없이 정해진 인사로 바로 (final은 같은 말이면 다시 안 함 — m.answered)
  if (isGreeting(t)) {
    m.answered.add(id);
    m.lastAnsweredUtt = Math.max(m.lastAnsweredUtt, id);
    return sayNow(m, "answer", [GREETING_TEXT], [], u);
  }
  // 말하는 동안 써 둔 첫 줄 초안이 이 글을 덮으면 받침말 대신 그 줄 (MEETY_DRAFT=1)
  if (takeDraft(m, id, t, "speech_end") !== undefined) return;
  if (draftPending(m, id, t)) return void m.partialLog.push({ uttId: id, stable: t.length, reason: "받침말 미룸(초안 쓰는 중)" });
  // 대답도 이 글로 미리 시작 (MEETY_EARLY_PRE=1, 기본 끔): 11/13 실측에서 speech_end의 partial이 final 끝을 못 덮어 한 회에 1번 쓰고 8번 버렸다
  if (TIMING.earlyPre && TIMING.preCall && canThink(m) && preMode(m, t) === "call") startPre(m, id, t, "call", t.length, "말 끝 미리");
  if (m.answering) return;
  filler(m, u, shortFiller(m, t));
}

// ── 말하는 동안 첫 줄 초안 (MEETY_DRAFT=1, 11/14 call-answer) ──────────────
// 받침말만 빨리 내고 대답 내용은 말 끝 뒤 3초쯤에야 나왔다(latency-500). 대답 첫 줄을 말하는 동안 써 둔다:
// 부르는 말의 partial이 자랄 때마다(이름 빼고 DRAFT_MIN자부터, DRAFT_GROW자 늘 때, DRAFT_EVERY_MS 간격, 한 마디에 DRAFT_MAX번) 빠른 모델(lead 줄)로
// "질문 끝이 어떻게 맺어지든 맞는 첫 줄"만 쓰고, 목소리도 미리 굽는다(prepare). 말 끝(speech_end, 받침말 미리 자리)이나 final에서
// 그 글이 마지막 초안의 입력 + 짧은 꼬리(DRAFT_TAIL자)면 받침말 대신 그 줄을 말하고, 대답은 final로 그 뒤를 잇는다(job.said).
// 버린 초안·잘못 나간 초안은 partialLog로 센다 ("초안 …")
export interface CallDraft {
  input: string; // 초안을 쓸 때 본 글 (부르는 말 partial)
  at: number;
  n: number;
  line?: string;
  done: boolean;
  gen: Promise<void>;
  said?: "speech_end" | "final";
}
export const DRAFT_MIN = 6;
export const DRAFT_GROW = 4;
export const DRAFT_EVERY_MS = 350;
export const DRAFT_MAX = 4;
export const DRAFT_TAIL = 10;
export const DRAFT_WAIT_MS = 700; // final 때 쓰는 중이던 초안을 이만큼까지 기다린다 (새로 쓰면 첫 줄까지 약 0.9~1.0초)
export const DRAFT_NOTE =
  "\n\n(사람이 아직 말하는 중이라 질문 끝이 안 들렸을 수 있다. 대답의 첫 줄 하나만 쓴다: 질문 끝이 어떻게 맺어지든 맞는 말로 — 기록·자료에 그대로 있는 사실 하나, 또는 물음의 주제를 받아 말하기. 25자 안쪽 한 문장. 짐작·제안·되묻기·인사 금지. 그런 말이 없으면 NONE 한 줄)";
const NAME_ANY = /(?:미티|미띠|밋티|밋띠|메티|메띠|미트|밋트|미치)(?:야|아|씨|님)?/g;
const normQ = (x: string) => joinWakeSplits(x).replace(NAME_ANY, "").replace(/[\s\p{P}]/gu, "");
// 초안 입력이 이 글의 앞부분이고(끝 두 글자까지는 흔들려도 됨) 꼬리가 짧은가
export function draftCovers(input: string, text: string): boolean {
  const a = normQ(input);
  const b = normQ(text);
  let k = 0;
  while (k < a.length && k < b.length && a[k] === b[k]) k++;
  return a.length >= DRAFT_MIN && k >= a.length - 2 && b.length - k <= DRAFT_TAIL;
}
export function maybeDraft(m: Meeting, id: number, raw: string) {
  if (!TIMING.draft || m.ended || id <= latestId(m) || !canThink(m) || m.health.state === "down") return;
  const t = joinWakeSplits(cleanText(raw));
  const w = m.awaitCall;
  const follow = !!w && id > w.id && Date.now() <= w.until; // "미티." 뒤 이어 묻는 말
  if (!follow && !(hasWakeWord(t) && (isVocative(t) || isCommaCall(t) || isLeadingCall(t) || isTrailingCall(t)))) return;
  if (isBareCall(t) || isBackchannel(t) || parseSettingsCommand(t, "high") || parseSettingsCommand(t, "low") || isIdentityRequest(t) || isHideRecordingRequest(t) || holdBack(t)) return;
  if (normQ(t).length < DRAFT_MIN) return;
  const prev = m.callDrafts.get(id);
  if (prev && (prev.said || prev.n >= DRAFT_MAX || normQ(t).length - normQ(prev.input).length < DRAFT_GROW || Date.now() - prev.at < DRAFT_EVERY_MS)) return;
  const d: CallDraft = { input: t, at: Date.now(), n: (prev?.n ?? 0) + 1, done: false, gen: Promise.resolve() };
  m.callDrafts.set(id, d);
  m.partialLog.push({ uttId: id, stable: t.length, reason: `초안 시작 ${d.n}` });
  const question = follow && w?.text ? `${w.text} ${t}` : t;
  d.gen = (async () => {
    try {
      const roll = rolling(m, id, { splitSummary: true });
      const system = [ANSWER_SYSTEM, m.ctx.text, ...(roll.summaryBlock ? [roll.summaryBlock] : []), ...stateBlock(m)]; // 대답과 같은 앞부분 (캐시)
      const r = await ask(m, "speak", { system, user: `${roll.text}\n\n## 질문 (말하는 중)\n팀원: ${question}${FACT_ONLY_LEAD}${DRAFT_NOTE}`, maxTokens: 80, route: "lead", allowTruncated: true, meety: "answer" });
      record(m, r.stat);
      const line = stripSpokenIds(parseLines(r.text).lines[0]?.trim() ?? "");
      if (!line || /^(NONE|근거|웹\s*[:：])/i.test(line) || isWebFiller(line) || line.length > 60) return;
      d.line = line;
      if (m.callDrafts.get(id) === d && !m.ended) voiceOut(m, { type: "prepare", actionId: `draft-${id}-${d.n}`, kind: "answer", sentences: [line] }); // 목소리 미리 굽기
    } finally {
      d.done = true;
    }
  })().catch((e) => fail(m, "answer", e));
}
// 아직 쓰는 중이고 이 글을 덮는 초안이 있나 (그러면 받침말을 미룬다)
export function draftPending(m: Meeting, id: number, text: string): boolean {
  const d = m.callDrafts.get(id);
  return TIMING.draft && !!d && !d.done && !d.said && draftCovers(d.input, text);
}
// 말 끝·final에서 초안을 쓸 수 있으면 말하고 그 줄을 돌려준다. 이미 말 끝에서 말했으면 final은 그 줄을 돌려주고(대답이 이어 씀),
// final이 그 초안을 안 덮으면 "잘못 나간 초안"으로 센다
export function takeDraft(m: Meeting, id: number, text: string, at: "speech_end" | "final"): string | undefined {
  const d = m.callDrafts.get(id);
  if (!TIMING.draft || !d) return undefined;
  if (d.said) {
    if (at === "final") {
      m.callDrafts.delete(id);
      if (!draftCovers(d.input, text)) m.partialLog.push({ uttId: id, stable: d.input.length, reason: "초안 틀림(말 끝에 말했는데 final이 다름)" });
    }
    return d.line;
  }
  // final 때 아직 쓰는 중인데 글이 맞으면 버리지 않는다 — final부터 새로 쓰는 것보다 먼저 끝난다. 대답 줄이 그걸 기다렸다 쓴다(runAnswer, DRAFT_WAIT_MS)
  if (at === "final" && !d.done && draftCovers(d.input, text)) {
    m.partialLog.push({ uttId: id, stable: d.input.length, reason: "초안 기다림(final 때 쓰는 중)" });
    return undefined;
  }
  if (!d.done || !d.line || !draftCovers(d.input, text)) {
    if (at === "final") {
      m.callDrafts.delete(id);
      m.partialLog.push({ uttId: id, stable: d.input.length, reason: !d.done ? "초안 버림(아직 안 됨)" : !d.line ? "초안 버림(NONE)" : "초안 버림(final이 다름)" });
    }
    return undefined;
  }
  d.said = at;
  m.partialLog.push({ uttId: id, stable: d.input.length, reason: `초안 말함(${at === "final" ? "final" : "말 끝"})` });
  const u: Utt = { id, t0: 0, t1: 0, text, receivedAt: Date.now() };
  m.lastAnsweredUtt = Math.max(m.lastAnsweredUtt, id); // 받침말이 뒤에 안 나오게
  sayNow(m, "answer", [d.line], [], u);
  if (at === "final") m.callDrafts.delete(id);
  return d.line;
}

export const NO_ANSWER_TEXT = "지금은 대답을 못 만들었어요. 잠시 뒤에 다시 물어봐 주세요.";

// ── 대답 줄 ────────────────────────────────────────────────
// 부름·1:1·2인칭 대답은 한 줄로 세워 하나씩 만든다 → speak가 말한 순서대로 나간다(화면은 speak를 받은 차례로 튼다, S6 d14c949).
// 대답을 만드는 동안 들어온 재촉("대답해야지"·"어떻게 생각해?")은 그 대답에 합친다. 줄에 쌓인 건 한 번에:
// 부름이 있으면 내용 있는 부름들을 한 질문으로, 1:1 말만 있으면 마지막 말에만(앞 말은 이미 지나감).
export type AnswerMode = "call" | "solo" | "group";
export interface AnswerJob {
  u: Utt;
  mode: AnswerMode;
  question: string;
  waited?: boolean; // 말 끝이 애매해서 한 번 기다렸음
  said?: string; // 이미 말한 첫 줄 (말하는 동안 써 둔 초안) — 대답은 그 뒤를 잇는다
}
export interface PreAnswer {
  text: string; // 미리 본 글
  mode: AnswerMode;
  n: number;
  gen?: Promise<Generated>;
  gate?: Gate;
}
// 미리 만드는 대답의 문: final이 같은 말이라고 정해질 때까지(commit) 흘러온 글을 쥐고 있다가, 열리면 그때까지 온 글부터 말한다.
// 버리면(drop) 첫 문장 뒤 Sonnet은 안 부른다
export interface Gate {
  live: boolean;
  u: Utt;
  soFar: string;
  flush?: () => void;
  decided: Promise<boolean>;
  commit: (u: Utt) => void;
  drop: () => void;
}
export function gateOf(u: Utt, live: boolean): Gate {
  let decide!: (v: boolean) => void;
  const g: Gate = {
    live,
    u,
    soFar: "",
    decided: new Promise((r) => (decide = r)),
    commit: (fu) => {
      g.u = fu;
      g.live = true;
      decide(true);
      g.flush?.();
    },
    drop: () => decide(false),
  };
  if (live) decide(true);
  return g;
}
export interface Generated {
  text: string;
  actionId: string;
  firstSpoken: boolean; // splitSpeak: 첫 문장은 이미 말함
}

export function queueAnswer(m: Meeting, job: AnswerJob) {
  // 1:1에서 말 끝 확률(turn)이 애매하면 바로 대답하지 않고 조금 더 기다린다 — 그 사이 이어 말하면 이 말엔 대답 안 함 (글 3: "다 말한 거야?")
  if (job.mode === "solo" && job.u.turn !== undefined && job.u.turn < TIMING.turnMin && !job.waited) {
    setTimeout(() => {
      if (m.ended || latestRealId(m) > job.u.id) return void m.soloLog.push({ uttId: job.u.id, reply: "(말이 이어짐 — 안 대답)" });
      queueAnswer(m, { ...job, waited: true });
    }, TIMING.turnWaitMs);
    return;
  }
  // 대답을 만드는 중이거나 방금(3초 안) 대답했으면 재촉은 그 대답이 받는다 (대답을 다 듣기 전에 또 부르는 일이 잦다)
  const recent = Date.now() - m.lastAnswerAt < TIMING.nudgeMergeMs;
  if (job.mode === "call" && isNudge(job.u.text) && (m.answering || recent || m.answerQ.some((j) => j.mode === "call"))) {
    m.soloLog.push({ uttId: job.u.id, reply: "(재촉 — 만드는 대답에 합침)" });
    return;
  }
  m.answerQ.push(job);
  if (!m.answering) void track(m, answerWorker(m)).catch((e) => fail(m, "answer", e));
}

export async function answerWorker(m: Meeting) {
  m.answering = true;
  try {
    while (m.answerQ.length && !m.ended) {
      const jobs = m.answerQ.splice(0);
      const calls = jobs.filter((j) => j.mode === "call");
      let job: AnswerJob;
      if (calls.length) {
        const asked = calls.filter((j) => !isNudge(j.u.text)).map((j) => j.question);
        const said = calls.map((j) => j.said).filter(Boolean).join(" ");
        job = { u: calls[calls.length - 1].u, mode: "call", question: asked.length ? asked.join(" / 그리고 ") : calls[calls.length - 1].question, ...(said ? { said } : {}) };
      } else job = jobs[jobs.length - 1];
      try {
        await runAnswer(m, job, calls.length === 1 && jobs.length === 1);
      } catch (e) {
        fail(m, "answer", e);
        if (job.mode === "call" && !m.ended) {
          m.lastAnsweredUtt = Math.max(m.lastAnsweredUtt, job.u.id); // 사과도 대답 — 받침말이 그 뒤에 나오지 않게
          sayNow(m, "answer", [NO_ANSWER_TEXT], [], job.u);
        }
      }
    }
  } finally {
    m.answering = false;
  }
}

// partial 안정 글자로 대답 미리 만들기 (기헌 하이브리드 아이디어): 부르는 꼴이거나 1:1이면, 말이 끝나기 전에 시작해 둔다.
// final이 오면 앞부분이 같고 final의 거의 전부(85%)를 덮을 때만 그 대답을 쓴다 — 아니면 버리고 final로 다시.
export const PRE_MIN = 6;
export const PRE_COVER = 0.85;
export const PRE_CAUGHT_UP = 4; // 말한 글자 − 안정 글자
export function onPreAnswer(m: Meeting, id: number, text: string, stable = 0) {
  if (!m.firstPartialAt.has(id)) m.firstPartialAt.set(id, Date.now());
  if (id > latestId(m)) {
    m.lastPartial.set(id, text);
    m.lastPartialAt = Date.now();
  }
  maybeDraft(m, id, text);
  const long = TIMING.preAnswerLong && m.solo && Date.now() - m.firstPartialAt.get(id)! >= TIMING.preAnswerLongMs;
  if (!(TIMING.preAnswer || TIMING.preCall || long) || m.ended || id <= latestId(m) || !canThink(m)) return;
  const t = cleanText(text.slice(0, stable));
  if (t.length < PRE_MIN) return;
  // 안정 글자가 말한 데까지 거의 따라왔을 때만(쉼 = 말이 끝났을 수 있는 때) — 말하는 도중에 시작하면 물음이 뒤에 와서 버리게 된다(WV 13번 시작 3번 버림)
  if (cleanText(text).length - t.length > PRE_CAUGHT_UP) return;
  const mode = preMode(m, t);
  if (!mode || (mode === "call" ? !(TIMING.preAnswer || TIMING.preCall) : !(TIMING.preAnswer || long))) return;
  startPre(m, id, t, mode, stable, "안정");
}

// 말 끝(gap 300)이 final보다 먼저 온다(약 0.28초): 그 말의 마지막 partial 글 전체로 부름 대답을 미리 시작한다
export function preOnGap(m: Meeting, afterId: number, ms: number) {
  if (!TIMING.preCall || ms < 300 || m.ended || afterId <= latestId(m) || !canThink(m)) return;
  const raw = m.lastPartial.get(afterId);
  if (!raw) return;
  const t = cleanText(raw);
  if (t.length < PRE_MIN || preMode(m, t) !== "call") return;
  startPre(m, afterId, t, "call", t.length, "말 끝");
}

export function preMode(m: Meeting, t: string): AnswerMode | null {
  const call = hasWakeWord(t) && (isVocative(t) || isLeadingCall(t) || isTrailingCall(t));
  const mode: AnswerMode | null = call ? "call" : m.solo && !hasWakeWord(t) ? "solo" : null;
  if (!mode || isBareCall(t) || parseSettingsCommand(t, "high") || parseSettingsCommand(t, "low") || isBackchannel(t)) return null;
  if (mode === "call" && (isIdentityRequest(t) || isHideRecordingRequest(t))) return null; // 정해진 말로 바로 답한다
  if (holdBack(t)) return null; // 방어 겹 3이 final에서 먼저 본다
  return mode;
}

export function startPre(m: Meeting, id: number, t: string, mode: AnswerMode, stable: number, why: string) {
  const prev = m.preAnswers.get(id);
  // 안정 글자로는 한 마디에 세 번까지, 늘었을 때만 다시. 말 끝은 그 말의 거의 다 된 글이라 한도와 상관없이 (글이 같으면 그대로 둔다)
  // (11/10 Soniox 흉내: 안정 글자로 세 번을 다 써서 말 끝 시작이 막혔다)
  if (prev && (why === "말 끝" ? prev.text === t : prev.n >= 3 || t.length < prev.text.length * 1.2)) return;
  prev?.gate?.drop();
  const u: Utt = { id, t0: 0, t1: 0, text: t, receivedAt: Date.now() };
  const gate = gateOf(u, false);
  const pre: PreAnswer = { text: t, mode, n: (prev?.n ?? 0) + 1, gate };
  pre.gen = generate(m, { u, mode, question: t }, gate);
  pre.gen.catch(() => {});
  m.preAnswers.set(id, pre);
  m.partialLog.push({ uttId: id, stable, reason: `대답 미리 시작(${mode}, ${why})` });
}

export function dropStalePre(m: Meeting, id: number) {
  const pre = m.preAnswers.get(id);
  if (!pre || m.answerQ.some((j) => j.u.id === id)) return;
  pre.gate?.drop();
  m.preAnswers.delete(id);
  m.partialLog.push({ uttId: id, stable: pre.text.length, reason: "대답 미리 버림(대답할 말 아님)" });
}

export function covers(seen: string, final: string): boolean {
  const norm = (x: string) => [...x.replace(/[\s\p{P}]/gu, "")];
  const a = norm(seen);
  const b = norm(final);
  let k = 0;
  while (k < a.length && k < b.length && a[k] === b[k]) k++;
  return k >= a.length * PREFIX_SAME && a.length >= b.length * PRE_COVER;
}

// 대답 글 만들기. 문(gate)이 열려 있으면 첫 줄이 끝나는 대로 prepare(또는 splitSpeak면 첫 문장 speak)를 보낸다
// 첫 구: 쉼표·물음표·마침표 뒤까지 (첫 토큰 뒤 바로 TTS로 — 글 1 "TTFT가 지연의 절반 이상").
// 11/10: 쉼표가 없을 때 10자 넘은 어절에서 자르던 것은 뺐다 — "기록에는 대회 마감" / "날짜가 없어요."처럼 문장 한가운데가 끊겨 따로 읽혔다(Q2)
export function firstPhrase(text: string): string | null {
  const t = text.trimStart();
  const punct = t.slice(3).search(/[,，?!.]\s/);
  return punct >= 0 ? t.slice(0, 3 + punct + 1).trim() : null;
}

export async function generate(m: Meeting, job: AnswerJob, gate: Gate): Promise<Generated> {
  const { u, mode, question } = job;
  const roll = rolling(m, u.id, { splitSummary: true });
  // 안 바뀌는 것부터 앞에: 지시문 → 기록·자료(회의 내내 같음) → 앞부분 요약(1분쯤마다) → 상태 메모(몇 마디마다). 매번 바뀌는 최근 발화·질문은 user (11/10: 요약을 user에서 옮김)
  const system = [mode === "call" ? ANSWER_SYSTEM : SOLO_SYSTEM, m.ctx.text, ...(roll.summaryBlock ? [roll.summaryBlock] : []), ...stateBlock(m)];
  const g: Generated = { text: "", actionId: crypto.randomUUID(), firstSpoken: false };
  const cards = `## 오늘 회의에서 합의한 것\n${m.cards.map((c) => `- ${c.title}${c.from ? ` (전엔 ${c.from})` : ""}`).join("\n") || "(아직 없음)"}`;
  const note = mode === "group" ? "\n\n(지금은 여럿이 하는 회의다. 미티가 방금 말한 뒤에 나온 말이라 미티에게 묻는 말일 수 있다. 다른 팀원에게 한 말이면 NONE.)" : "";
  // 팀 바깥 사실을 묻는 말이면(업계 평균·다른 AI 서비스 …) 짐작하지 말고 웹 줄로 가라고 한 번 더 — 11/2 리허설 2/3이 출처 없이 짐작으로 답함
  const outside = isWebAsk(u.text) && !isRecordQuestion(u.text);
  const hint = outside ? `\n\n(팀 바깥 사실을 묻는 말로 보인다 — 기록·자료에 답이 없으면 짐작하지 말고 "한번 찾아볼게요." + "웹: " 줄로)` : "";
  const saidNote = job.said ? `\n\n## 미티가 방금 한 첫마디 (질문을 다 듣기 전에 말함)\n${job.said}\n(이 첫마디에 이어서 말한다 — 같은 말 되풀이 금지. 첫마디가 질문과 어긋났으면 짧게 바로잡는다. 더 할 말이 없으면 NONE 한 줄)` : "";
  const userBase = mode === "call" ? `${roll.text}\n\n${cards}\n\n## 질문\n${u.speaker ?? "팀원"}: ${question}${hint}` : `${roll.text}\n\n${cards}\n\n## 방금 한 말\n${u.speaker ?? "팀원"}: ${u.text}${note}${hint}`;
  const user = `${userBase}${saidNote}`;
  // 이미 말한 첫마디와 거의 같은 말은 다시 안 한다 (11/14 새 팀 bench: "커피 한 잔 원가는 1200원이에요." 뒤에 "커피 한 잔 원가는 1200원이라,")
  const repeats = (x: string) => !!job.said && overlap(x, job.said) >= 0.5;
  let firstDone = false;
  let phraseLen = 0; // phraseSpeak: 첫 줄에서 이미 말한 앞부분 길이
  const onText = (soFar: string) => {
    gate.soFar = soFar;
    if (!gate.live) return; // 미리 만드는 중: final이 같은 말로 정해지면 그때 flush
    const u = gate.u;
    if (soFar) m.streamingFor = Math.max(m.streamingFor, u.id);
    if (firstDone) return;
    const nl = soFar.indexOf("\n");
    // 첫 구 흘리기(LIVE_PHRASE_SPEAK=1, 부름만): 첫 줄이 다 오기 전에 쉼표·어절 경계(10자 넘게)에서 그 앞부분을 먼저 speak
    if (nl < 0) {
      if (TIMING.phraseSpeak && TIMING.splitSpeak && mode === "call" && !phraseLen && !m.ended) {
        const raw = firstPhrase(soFar);
        // 받침말이 이미 났으면 대답 첫머리 군말("음… ", "아, ")은 뗀다 — 두 번 들린다. 군말만 있는 첫 구는 다음 구를 기다린다
        const lead = m.fillerUtt === u.id;
        if (raw && lead && /^\s*(?:음+|아+|아\s*네|네|예)[\s.…,~]*$/.test(raw)) return;
        const head = raw && lead ? stripLeadFiller(raw) : raw;
        if (raw && head && !/^(NONE|근거|웹\s*[:：])/.test(head) && !isWebFiller(head)) {
          phraseLen = raw.length;
          g.firstSpoken = true;
          if (!repeats(head)) sayNow(m, "answer", [stripSpokenIds(head)], [], u, g.actionId);
          m.lastAnsweredUtt = Math.max(m.lastAnsweredUtt, u.id);
        }
      }
      return;
    }
    firstDone = true;
    const firstRaw = stripSpokenIds(soFar.slice(phraseLen, nl).trim());
    const first = !phraseLen && m.fillerUtt === u.id ? stripLeadFiller(firstRaw) : firstRaw; // 받침말이 났으면 첫머리 군말을 뗀다
    if (phraseLen) {
      if (first) sayNow(m, "answer", [first], [], u); // 첫 줄 나머지
      return;
    }
    // "한번 찾아볼게요."는 흘려 말하지 않는다 — 다음 줄(웹: 검색어)을 봐야 받침말·찾는 중인 검색과 겹치는지 안다 (runAnswer가 고른다)
    if (!first || /^(NONE|근거|웹\s*[:：])/.test(first) || isWebFiller(first) || m.ended) return;
    if (TIMING.splitSpeak && mode === "call") {
      g.firstSpoken = true;
      if (!repeats(first)) sayNow(m, "answer", splitSentences(first), [], u, g.actionId);
      m.lastAnsweredUtt = Math.max(m.lastAnsweredUtt, u.id);
    } else voiceOut(m, { type: "prepare", actionId: g.actionId, kind: "answer", sentences: splitSentences(first) });
  };
  // 빠른 첫 문장(LIVE_FAST_FIRST=1, 부름만): 첫 문장은 Haiku가 같은 대답 프롬프트로(문장이 끝나는 게 Sonnet보다 약 0.5초 빠름 —
  // scripts/live-latency.ts), 나머지는 Sonnet이 그 첫 문장을 받아 이어서. 짧게 줄인 프롬프트는 사실이 틀려서 안 쓴다
  // 바깥 사실 물음은 빠른 첫 문장(Haiku)을 안 쓴다 — Haiku가 첫 줄을 짐작으로 말해 버린다("대부분은 부를 때만 답하는 편이에요")
  gate.flush = () => onText(gate.soFar);
  if (TIMING.fastFirst && mode === "call" && TIMING.splitSpeak && !ANSWER_MODEL && !outside) {
    // 첫 문장만 쓰면 되니 잘려도 받는다 (안 그러면 max_tokens에 잘린 대답이 오류로 "대답을 못 만들었어요"가 됨)
    // lead 줄(라우팅 표, 지금 Haiku): 첫 문장만 빨리. 첫 소리는 쉼표 첫 구(phraseSpeak)가 당긴다.
    // 11/10: 첫 줄을 20자 안쪽으로 짧게 하라고 했더니 핵심이 뒤 문장으로 밀려 실제 부름 "들어갈 것" 4/7 → 3/7, 채점 1.69 → 1.38 — 뺐다
    // 기록에 있는 사실만 (FACT_ONLY_LEAD): lead 줄을 빠른 모델(DeepSeek V4.1 Flash, 첫 줄 0.67초)로 바꿀 때 지어내기를 막는다.
    // 11/10 실제 부름 입력 7개 × 2: DeepSeek 그대로 지어냄 3/14 → 지시 붙임 1/14 (Haiku 지금 2/14), scripts/measure/lead-fab.ts
    const h = await ask(m, "speak", { system, user: `${userBase}${FACT_ONLY_LEAD}${saidNote}`, maxTokens: 200, onText, route: "lead", allowTruncated: true, meety: "answer" }); // 120은 자기소개 한 줄(100자 안쪽)이 잘렸다
    record(m, h.stat);
    if (!(await gate.decided)) return g; // 미리 만든 게 버려졌다 — 이어 말할 Sonnet은 안 부른다
    if (phraseLen && !firstDone) {
      // 첫 구는 말했는데 줄바꿈 없이 끝났다(max_tokens에 잘림) — 마지막 문장 끝까지 나머지만 말하고 끝 (11/1 "목소리 지문은 이 컴")
      const cut = h.text.replace(/[^.?!]*$/, "");
      const remain = stripSpokenIds(cut.slice(phraseLen).trim());
      if (remain && !m.ended) sayNow(m, "answer", splitSentences(remain), [], gate.u);
      g.text = cut.trim();
      return g;
    }
    const first = parseLines(h.text);
    if (!g.firstSpoken || !first.lines.length) {
      // 줄바꿈이 안 왔으면 max_tokens에 잘린 것 — 마지막 문장 끝까지만 (11/1 자기소개: "목소리 지문은 이 컴"에서 끊긴 채 읽힘). 한 문장도 못 끝냈으면 아래 보통 대답으로
      g.text = h.text.includes("\n") ? h.text : h.text.replace(/[^.?!]*$/, "");
      if (g.text.trim() || g.firstSpoken) return g;
    } else if (splitWebQuery(first.lines).query) {
      g.text = h.text; // "한번 찾아볼게요." + 웹 줄 — 나머지는 웹에서 찾아 말한다
      return g;
    } else {
      const rest = await ask(m, "speak", {
        system,
        user: `${user}\n\n## 미티가 방금 한 첫 문장\n${first.lines[0]}\n(이어서 할 말이 있으면 한 문장만 — 같은 말 되풀이 금지. 없으면 NONE 한 줄. 마지막 줄 "근거: ")`,
        maxTokens: 200,
        ...leanRoute("answer_rest"), // MEETY_LEAN=answer_rest일 때만 싼 모델 하네스 줄 (lean-models.md 4절). 꺼지면 칸이 없다
        meety: "answer",
      });
      record(m, rest.stat);
      const more = parseLines(rest.text);
      const tail = more.lines.length && !/^NONE\b/i.test(more.lines[0]) ? more.lines : [];
      g.text = [first.lines[0], ...tail, `근거: ${[...new Set([...first.ids, ...more.ids])].join(", ")}`].join("\n");
      return g;
    }
  }
  const { text, stat } = await ask(m, "speak", {
    system,
    user,
    maxTokens: 400,
    onText,
    ...(ANSWER_MODEL ? { choice: ANSWER_MODEL } : {}),
    meety: "answer",
  });
  record(m, stat);
  g.text = text;
  return g;
}

export async function runAnswer(m: Meeting, job: AnswerJob, single: boolean) {
  const { u, mode } = job;
  // "노션에서 ~ 찾아 줘"는 노션에서 바로 찾는다 (lookup.ts). 노션이 연결 안 된 팀이면 원래 길로
  if (!job.said && lookupOnCall(m, u, mode === "call")) {
    m.preAnswers.get(u.id)?.gate?.drop();
    m.preAnswers.delete(u.id);
    m.callDrafts.delete(u.id);
    return;
  }
  const pre = m.preAnswers.get(u.id);
  m.preAnswers.delete(u.id);
  let g: Generated | undefined;
  if (pre?.gen && single && !job.said && pre.mode === mode && covers(pre.text, u.text)) {
    pre.gate?.commit(u); // 그때까지 흘러온 첫 구·첫 문장을 바로 말한다
    g = await pre.gen.catch(() => undefined);
    m.partialLog.push({ uttId: u.id, stable: pre.text.length, reason: g ? "대답 미리 씀" : "대답 미리 실패 — 다시" });
  } else if (pre) {
    pre.gate?.drop();
    m.partialLog.push({ uttId: u.id, stable: pre.text.length, reason: "대답 미리 버림(final이 다름)" });
  }
  // final 때 쓰는 중이던 초안 (MEETY_DRAFT): 그게 끝나길 조금 기다려 쓸 수 있으면 그 줄부터 말하고 대답은 뒤를 잇는다
  const d = TIMING.draft && !g && !job.said && mode === "call" ? m.callDrafts.get(u.id) : undefined;
  if (d && !d.said) {
    await Promise.race([d.gen, sleep(DRAFT_WAIT_MS)]);
    m.callDrafts.delete(u.id);
    if (d.done && d.line && m.lastAnsweredUtt < u.id && m.streamingFor < u.id) {
      d.said = "final";
      m.partialLog.push({ uttId: u.id, stable: d.input.length, reason: "초안 말함(기다려서)" });
      m.lastAnsweredUtt = Math.max(m.lastAnsweredUtt, u.id);
      sayNow(m, "answer", [d.line], [], u);
      job.said = d.line;
    } else {
      m.partialLog.push({ uttId: u.id, stable: d.input.length, reason: d.done && !d.line ? "초안 버림(NONE)" : "초안 버림(기다려도 안 됨)" });
      if (m.lastAnsweredUtt < u.id && m.streamingFor < u.id) filler(m, u, shortFiller(m, u.text)); // 미뤘던 받침말 (대답 줄 안이라 callFiller는 안 됨)
    }
  }
  g ??= await generate(m, job, gateOf(u, true));
  if (m.ended) return;
  const { lines: all, ids } = parseLines(g.text);
  const web = splitWebQuery(all);
  // 웹에서 찾을 거면 먼저 "한번 찾아볼게요."만 말하고(대답 줄을 막지 않게) 찾는 건 뒤에서 — 결과는 카드와 한 문장으로
  // 받침말이 이미 나갔으면 "한번 찾아볼게요."는 빼고(두 번 들림), 안 나갔으면 그게 첫 말.
  // 같은 걸 찾는 중이면 "지금 찾고 있어요, 금방 알려 드릴게요."(받침말이 나갔으면 생략), 이미 찾았으면 받침 없이 바로 그 결과 (webResearch가 말함)
  const wj = web.query ? webJobFor(m, web.query, job.u.text) : undefined; // webResearch가 새 검색을 만들기 전에 본다
  const noAck = web.lines.filter((l) => !(web.query ? isWebFiller(l) : isWebAck(l)));
  const canSearch = WEB.on && !m.webOff && m.webCalls < WEB.maxPerMeeting; // 못 찾을 거면 "한번 찾아볼게요." 없이 안내만
  const lines = g.firstSpoken
    ? web.query && !web.lines.length ? [WEB_ACK] : web.lines
    : wj
      ? wj.done || m.fillerUtt === u.id ? noAck : [WEB_WAIT, ...noAck]
      : m.fillerUtt !== u.id && canSearch ? (web.query ? (noAck.length ? noAck : [WEB_ACK]) : web.lines) : noAck;
  // "기록엔 없어요"면 그 말 대신 노션에서 찾는다 (노션이 연결된 팀만, lookup.ts)
  if (mode === "call" && !web.query && !g.firstSpoken && !job.said && lines.some((l) => NOT_IN_RECORDS.test(l)) && startLookup(m, u, u.text, "call")) return;
  // 웹 검색은 이 대답 줄을 말한 뒤에 시작한다(finally) — 꺼짐·상한 안내나 이미 찾은 결과가 "한번 찾아볼게요."보다 먼저 들리지 않게
  try {
    const none = !lines.length || /^NONE\b/i.test(lines[0]);
    if (mode !== "call") {
      m.soloLog.push({ uttId: u.id, reply: none ? null : lines.join(" ") });
      if (none || latestRealId(m) > u.id) return; // 그 사이 다음 말을 했으면 지난 말엔 대답 안 함
      // 같은 말로 어긋남 후보가 있으면 그게 대답이다(미리 만든 말이라 더 빠름) — 말하거나 버려질 때까지 기다렸다가,
      // 말했으면 접고 버려졌으면 대답한다 (B: 발표 중 어긋남을 대답이 가로챔 / S2: 확인이 어긋남을 버리자 아무 말도 안 함)
      const conf = () => m.cands.filter((c) => c.uttId === u.id && c.kind === "conflict" && c.state !== "dropped");
      for (const t0 = Date.now(); conf().some((c) => c.state === "preparing" || c.state === "ready") && Date.now() - t0 < SOLO_WAIT_MS; ) await sleep(50);
      if (conf().length || m.ended || latestRealId(m) > u.id) return;
    } else if (none) return;
    // 대화는 짧게 — 두 줄까지, 합쳐 SPOKEN_MAX자 안쪽(한 줄에 세 문장을 몰아 쓰는 일이 있다, AG1). splitSpeak로 첫 줄을 이미 말했으면 나머지만
    // 짧은 말엔 한 문장 (글 3 · 기헌: 대답이 길다)
    const maxLines = cleanText(u.text).replace(/(?:미티|미띠|밋티)(?:야|아)?/g, "").trim().length < SHORT_ASK ? 1 : SOLO_MAX_SENTENCES;
    const say = capSpoken(lines.slice(0, maxLines)).slice(g.firstSpoken ? 1 : 0).flatMap(splitSentences);
    m.lastAnsweredUtt = Math.max(m.lastAnsweredUtt, u.id);
    m.lastAnswerAt = Date.now();
    const ev = evidenceFor(m.ctx, ids.filter((id) => m.ctx.nodes.has(id)), ids.filter((id) => m.ctx.facts.has(id)));
    // 흘려 말한 첫 문장은 근거 줄이 오기 전에 나가 근거가 비어 있다 — 다 받은 뒤 채워 둔다 (회의 뒤 한 줄 요약 바로잡기가 본다)
    const first = g.firstSpoken ? m.cands.find((c) => c.actionId === g.actionId) : undefined;
    if (first && !first.evidence.length) first.evidence = ev;
    if (say.length) sayNow(m, "answer", say, ev, u, g.firstSpoken ? undefined : g.actionId);
  } finally {
    if (web.query) void track(m, webResearch(m, u, web.query, "call")).catch((e) => fail(m, "web", e));
  }
}
// 줄(모델이 쓴 단위)을 앞에서부터 SPOKEN_MAX자까지. 첫 줄이 너무 길면 문장 끝(요·다.·?)에서 자른다
export const SPOKEN_MAX = 110;
export function capSpoken(lines: string[]): string[] {
  const out: string[] = [];
  let n = 0;
  for (const l of lines) {
    if (n + l.length <= SPOKEN_MAX) {
      out.push(l);
      n += l.length;
      continue;
    }
    if (!out.length) {
      const cut = [...l.slice(0, SPOKEN_MAX).matchAll(/[요다][.!?]|[?!]/g)].pop();
      out.push(cut ? l.slice(0, cut.index! + cut[0].length) : l);
    }
    break;
  }
  return out;
}
export const SOLO_MAX_SENTENCES = 2;
export const SHORT_ASK = 12; // 호출어 빼고 이보다 짧은 말엔 한 줄만 // 모델이 한 줄에 한 문장씩 쓴다 — 줄로 자른다(splitSentences는 "팀원마다 " 같은 데서도 끊는다)
export const SOLO_WAIT_MS = 4000;
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
