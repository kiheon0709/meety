// 미티 두뇌: team-roles (11/10 meeting.ts에서 나눔, 동작은 그대로 — docs/plan/brain-structure.md)
import type { z } from "zod";
import { evidenceFor, isConfirmed, uttLine, type Utt } from "../context";
import { ANSWER_SYSTEM, ROLE_KINDS, splitWebQuery, STRUCTURE_SYSTEM, StructureOut, SUGGEST_SYSTEM, FEEDBACK_SYSTEM, parseLines } from "../prompts";
import { hasWakeWord, isKnowledgeGap, isRecordQuestion, isWebAsk, looksLikeAnswer, isDisagreement, isHeated, isIdeaSeeking, isStall, isAssignment, isBackchannel, overlap, stripOpener } from "../rules";
import { terms } from "../../ingest/search";
import { TIMING } from "./state";
import type { Card, Meeting } from "./state";
import { ask, canThink, emit, fail, record, thinkPaused, track } from "./runtime";
import { allFactsBlock, latestRealId, rolling } from "./memory";
import { markReady, newCandidate } from "./conflict";
import { chan, META_SENTENCE, quiet } from "./speak";
import { meetyBusy } from "./proactive";
import { webResearch } from "./web";
import { NOT_IN_RECORDS, startLookup } from "./lookup";
import { TRAIL, append, fire, hold, holdChanged, isTrailRole, type HoldCode, type TrailRole } from "../trail";
import { GROUND, carryGround, groundShadow } from "../ground-shadow";
import { OWNER_CHECK, ownerActs, countVerdict, countWait, countWaitEnded, hasOwnerWaits, ownerCheck, ownerWaits, ownerWaitStep, recordOwnersFor, type OwnerCode, type OwnerView } from "./owner-check";

// 사건 기록 (TRAIL.on일 때만 부른다). holdChanged는 발화마다 도는 규칙 검사용 — 같은 코드를 마디마다 되풀이해 적지 않는다
// (건너뛴 것도 trail의 repeats에 발화 번호로 남아 완결성에서 판정으로 센다)
const H = (m: Meeting, role: TrailRole, code: HoldCode, u?: { id: number }, extra?: Record<string, unknown>) => hold(m, Date.now(), role, code, { ...(u ? { uttId: u.id } : {}), ...extra });
const HC = (m: Meeting, role: TrailRole, code: HoldCode, u?: { id: number }) => holdChanged(m, Date.now(), role, code, u ? { uttId: u.id } : undefined);

// ── 피드백 (feedback, brain-design §2-2 #6) ────────────────────────
// 새 결정(바꾸는 게 아니라 처음 정함)이 제안부터 동의까지 3마디 안에, 반론 말 없이 정해졌고, 그 결정과 글이 겹치는 기록(의견·거절된 안·
// 질문)이나 자료 사실이 있을 때만 모델에 "걸리는 게 있나"를 묻는다. 근거가 붙은 질문이 오면 한 번 짚는다(예산 1). 없으면 아무것도 안 함.
export const OBJECTION = /근데|하지만|그런데|글쎄|반대|걱정|아닌\s*것\s*같|별로|어렵|위험|괜찮을까|시간\s*되/;
export const FEEDBACK_MIN_OVERLAP = 0.25;
export const FEEDBACK_WINDOW = 3; // 제안부터 동의까지 이 마디 안이면 "빨리 정함"
export const FEEDBACK_OBJECTION_BACK = 2; // 반론 말꼴은 카드가 따온 말이 없어도 동의 앞 이 마디까지 본다
// 드문 낱말 (12/9 c03 피드백): 글자 두 개 겹침 비율(0.25)만 보면 걱정 기록이 결정과 핵심 낱말 하나만 같이 쓸 때 못 찾는다.
// c02 문 판 피드백 꺼낼 줄 넷에 나온 합의 카드 24장이 모두 대상 0개로 모델까지 못 갔다 (기대한 걱정 기록과의 겹침 0.05~0.19). 그래서 카드 글과 카드가 따온 말(제안·동의 발화)에 나온 낱말 가운데
// 팀 기록에 드물게(기록 수의 1/12 이하, 적어도 2개까지) 나오는 낱말을 같이 쓰는 기록도 대상에 넣는다. 걸리는지는 피드백 모델이 정한다(애매하면 NONE).
// 드문 낱말로 찾는 기록은 의견·우려·거절된 안·질문뿐이다. 참석자 이름, 말버릇·때 낱말(STOP), 조사 토막과 서술어·이음 꼴(GRAMMAR)은 낱말로 안 친다
// (기록 글과 말이 우연히 같아지는 자리. c02 문 판 카드 449장으로 훑어 넣었다, docs/pipeline/cycles/c03/feedback-notes.md)
export const FEEDBACK_RARE_SHARE = 1 / 12;
const FEEDBACK_STOP = new Set(
  "그럼 그렇게 이렇게 저렇게 그냥 일단 우리 저희 이번 다음 지난 오늘 내일 어제 지금 아까 이제 먼저 바로 계속 다시 너무 조금 많이 되게 혹시 정말 진짜 같이 함께 각자 모두 직접 아직 무조건 반드시 미리 따로 거의 그대 제대 하나 다섯 여섯 일곱 여덟 아홉 제가 저는 저도 그거 이거 저거 그게 이게 그건 이건 그래서 그리고 그런 이런 근데 그런데 하지만 아니 아니요 아니라 맞아 좋아 좋네 오케이 미티 회의 바뀐 나온 부분 대신 위한 준비 정리 작성 처리".split(" "),
);
// 조사만 남은 토막(영문 낱말 뒤 "으로"), 서술어·이음 꼴("하고", "두자", "있어야", "정했던", "아쉬운"). 낱말 끝이 이 꼴이면 내용 낱말로 안 친다
const FEEDBACK_GRAMMAR = /^(으로|에서|에게|한테|처럼|보다|부터|까지|마다|이랑|이나)$|(는데|지만|니까|어서|아서|면서|라고|다고|이라|[다고자야기던운])$/;
export function contentWords(text: string, names: readonly string[] = []): Set<string> {
  const out = new Set<string>();
  for (const t of terms(text)) {
    if (!t.startsWith("w:")) continue;
    const w = t.slice(2);
    if ([...w].length < 2 || /^\d+$/.test(w) || FEEDBACK_STOP.has(w) || FEEDBACK_GRAMMAR.test(w) || names.some((n) => n.length >= 2 && w.startsWith(n))) continue;
    out.add(w);
  }
  return out;
}
// 바꾸는 결정이면(withAgreed) 합의된 결정도 넣는다 — 바뀌는 그 결정이 걸리는 기록 (새 결정마다 넣으면 오탐: 11/2 리허설 상황 2).
// 미티가 방금(3마디 안) 어긋남으로 짚은 근거는 빼서 되풀이하지 않는다 — 오래전에 짚었고 그 뒤 급히 정했으면 다시 물을 만하다
// (11/2 리허설 상황 3: #1에서 10/28 결정을 짚고 #6에서 급히 정함)
// quotes: 결정이 선 발화(카드가 따온 말). 드문 낱말 찾기에만 쓴다 (겹침 비율은 예전처럼 카드 글로만)
// rareWords: 드문 낱말 길을 쓸지. watch 역할 후보 길은 watch가 기록 id를 댔을 때만 쓴다 (onRoleCandidates)
export function feedbackTargets(m: Meeting, text: string, withAgreed = false, atId = Infinity, quotes: readonly string[] = [], rareWords = true): { id: string; line: string }[] {
  const justSaid = (id: string) => m.cands.some((c) => c.kind === "conflict" && c.state !== "dropped" && (c.nodeIds.includes(id) || c.factIds.includes(id)) && atId - c.uttId <= 3);
  // voice: 의견·우려·거절된 안·질문 기록 (드문 낱말로 찾는 것은 이것만. 결정과 사실은 예전처럼 겹침 비율로만 찾는다)
  const items = [
    ...[...m.ctx.nodes.values()].filter((n) => n.type !== "action" && !justSaid(n.id) && (withAgreed || !(n.type === "decision" && n.status === "agreed"))).map((n) => ({ id: n.id, title: n.title, line: `${n.title} — ${n.body}`, voice: n.type === "claim" || n.type === "question" })),
    ...[...m.ctx.facts.values()].filter((f) => !justSaid(f.id)).map((f) => ({ id: f.id, title: f.text, line: f.text, voice: false })),
  ];
  // 드문 낱말: 기록 전부(할 일·합의된 결정 포함)에서 몇 개의 기록에 나오는지 센다
  const all = [...[...m.ctx.nodes.values()].map((n) => `${n.title} ${n.body}`), ...[...m.ctx.facts.values()].map((f) => f.text)].map((t) => contentWords(t, m.participants));
  const df = new Map<string, number>();
  for (const ws of all) for (const w of ws) df.set(w, (df.get(w) ?? 0) + 1);
  const rareMax = Math.max(2, Math.floor(all.length * FEEDBACK_RARE_SHARE));
  const said = contentWords([text, ...quotes].join(" "), m.participants);
  const rare = (line: string) => [...contentWords(line, m.participants)].filter((w) => said.has(w) && (df.get(w) ?? 0) <= rareMax).length;
  // 카드 글이 길면 겹침 비율이 묽어진다 → 기록 제목이 카드에 얼마나 들어 있는지도 같이 본다. 드문 낱말 하나는 겹침 문턱 하나만큼 친다
  return items
    .map((x) => ({ id: x.id, line: x.line, s: Math.max(overlap(text, x.line), overlap(x.title, text)), r: rareWords && x.voice ? rare(x.line) : 0 }))
    .filter((x) => x.s >= FEEDBACK_MIN_OVERLAP || x.r > 0)
    .sort((a, b) => b.s + b.r * FEEDBACK_MIN_OVERLAP - (a.s + a.r * FEEDBACK_MIN_OVERLAP))
    .slice(0, 4)
    .map(({ id, line }) => ({ id, line }));
}
// 바꾸는 결정(card.from)도 반론 없이 급하게 바꿨으면 본다 — 바뀌는 그 결정이 걸리는 기록이다
// (11/2 리허설 상황 3: "테스트 결과 보고 정하기"(10/28)를 "그냥 한 장으로"로 바꿨는데 0/3 — from이 있으면 아예 안 봤음)
// 합의 카드 길의 시간 문: 오래 논의했나(debated), 반론 말꼴이 나왔나(objection). 시험(tests/live/feedback-targets.test.ts)이 직접 부른다
export function feedbackWindow(m: Meeting, card: Card, u: Utt): { debated: boolean; objection: boolean } {
  const quoted = m.utts.filter((x) => card.evidence.some((e) => e.quote === x.text));
  const firstId = Math.min(u.id, ...quoted.map((x) => x.id));
  // 반론 말꼴은 카드가 따온 말만이 아니라 동의 앞 두 마디까지 본다 (12/9 c03): 카드는 제안 줄 없이 동의 둘레만 따오기도 해서,
  // 제안, 걱정 말("근데 …?"), 답, 동의 꼴에서 걱정 말을 못 보고 넘길 수 있었다. 대상 찾기를 넓힌 만큼 참는 쪽도 맞춘다.
  // 세 마디 앞까지 넓히면 바로 앞 다른 안건의 걱정 말까지 이 결정 몫으로 친다 (출력 같음 대본 B의 메뉴판 결정)
  const from = Math.min(firstId, u.id - FEEDBACK_OBJECTION_BACK);
  return { debated: u.id - firstId > FEEDBACK_WINDOW, objection: m.utts.some((x) => x.id >= from && x.id <= u.id && OBJECTION.test(x.text)) };
}
export function watchFeedback(m: Meeting, card: Card, u: Utt) {
  if (!m.roles.feedback || !canThink(m)) return void (TRAIL.on && H(m, "feedback", m.roles.feedback ? "paused" : "role_off", u, { cardId: card.cardId }));
  const w = feedbackWindow(m, card, u);
  if (w.debated) return void (TRAIL.on && H(m, "feedback", "debated", u, { cardId: card.cardId }));
  if (w.objection) return void (TRAIL.on && H(m, "feedback", "objection_raised", u, { cardId: card.cardId }));
  const targets = feedbackTargets(m, `${card.title} ${card.from ?? ""} ${card.to}`, !!card.from, u.id, card.evidence.map((e) => e.quote ?? ""));
  if (!targets.length) return void (TRAIL.on && H(m, "feedback", "no_source", u, { cardId: card.cardId }));
  void track(m, feedback(m, card, u, targets)).catch((e) => fail(m, "feedback", e));
}
export async function feedback(m: Meeting, card: Card, u: Utt, targets: { id: string; line: string }[]): Promise<void> {
  const roll = rolling(m, u.id);
  // 자료 전체(m.ctx.text, 약 7천 토큰)는 안 넣는다: 판단할 항목은 user에 이미 있다. 11/10 통합 멘토링 15분: Sonnet verify 3번이 $0.031, 그중 자료 캐시 쓰기 한 번이 $0.021
  const r = await ask(m, "verify", {
    system: [FEEDBACK_SYSTEM],
    user: `${roll.text}\n\n## 방금 정한 것\n${card.title} — ${card.from ? `전엔 "${card.from}"였는데 이번에 ` : ""}${card.to}\n\n## 관련 기록·자료\n${targets.map((t) => `- [${t.id}] ${t.line}`).join("\n")}`,
    maxTokens: 300,
    meety: "feedback",
  });
  record(m, r.stat);
  if (m.ended) return void (TRAIL.on && H(m, "feedback", "ended", u));
  const { lines, ids } = parseLines(r.text);
  const ok = ids.filter((id) => targets.some((t) => t.id === id));
  if (!lines.length || /^NONE\b/i.test(lines[0]) || !ok.length) return void (TRAIL.on && H(m, "feedback", !lines.length || /^NONE\b/i.test(lines[0]) ? "model_none" : "no_source", u));
  const nodeIds = ok.filter((id) => m.ctx.nodes.has(id));
  const factIds = ok.filter((id) => m.ctx.facts.has(id));
  const c = newCandidate(m, u, "feedback", { sentences: [stripOpener(lines[0])], evidence: evidenceFor(m.ctx, nodeIds, factIds), nodeIds, factIds, verified: true, staleAfter: 1 });
  c.why = "정한 것과 걸리는 기록이 있어요";
  // 그 사이 반론이 나왔으면 그 사람을 두고 미티는 빠진다
  if (m.utts.some((x) => x.id > u.id && OBJECTION.test(x.text))) {
    c.state = "dropped";
    c.note = "반론이 나옴";
    if (TRAIL.on) H(m, "feedback", "objection_raised", u, { actionId: c.actionId });
    return;
  }
  c.queued = !quiet(m) && chan(m, c.kind) === "voice";
  if (c.queued) emit(m, { type: "queued", actionId: c.actionId, kind: c.kind, preview: c.sentences[0], why: c.why, evidence: c.evidence.slice(0, 1) });
  markReady(m, c);
}

// ── 리서치 카드 (research, brain-design §2-2 #5) ─────────────────
// 팀원끼리 "그게 언제였지?"처럼 기억이 안 나는 걸 물었는데 다음 말에 답이 없거나 1.5초 조용하면, 기록·자료에서 찾아 소리 없이 카드로.
// 근거가 없으면 안 낸다. 1분에 1장. 미티를 부른 말은 대답 길이 따로 있다.
export const RESEARCH_CARD_GAP_MS = 60_000;
export function checkResearch(m: Meeting, u: Utt) {
  const p = m.researchPending;
  if (p && u.id > p.uttId && !u.echo && !isBackchannel(u.text)) {
    m.researchPending = undefined;
    if (!looksLikeAnswer(u.text)) startResearch(m, p);
    else if (TRAIL.on) H(m, "research", "answered_by_human", { id: p.uttId }, { by: u.id });
  }
  if (!m.roles.research || u.echo || hasWakeWord(u.text) || !isKnowledgeGap(u.text)) {
    // 사건 기록: 지식 공백 꼴인데 안 보는 까닭은 사건마다, 공백 꼴이 아닌 말(계기가 안 섬)은 같은 코드를 되풀이해 쌓지 않게
    if (TRAIL.on) {
      if (isKnowledgeGap(u.text)) H(m, "research", !m.roles.research ? "role_off" : u.echo ? "echo_input" : "addressed", u);
      else HC(m, "research", !m.roles.research ? "role_off" : u.echo ? "echo_input" : hasWakeWord(u.text) ? "addressed" : "no_trigger", u);
    }
    return;
  }
  m.researchPending = { uttId: u.id, question: u.text };
}
export function startResearch(m: Meeting, p: { uttId: number; question: string; find?: { text: string; ids: string[] } }) {
  if (m.ended || !canThink(m) || Date.now() - m.lastCardAt < RESEARCH_CARD_GAP_MS) return void (TRAIL.on && H(m, "research", m.ended ? "ended" : thinkPaused(m) ? "paused" : "cooldown", { id: p.uttId }));
  const u = m.utts.find((x) => x.id === p.uttId);
  if (!u) return;
  m.lastCardAt = Date.now();
  void track(m, research(m, u, p.question, p.find)).catch((e) => fail(m, "research", e));
}
// find: watch 역할 후보에서 온 것 — 찾을 것과 근거 id를 같이 준다 (11/10 11차: 안 주면 멘토 말에 답하다 제안으로 샜다 "AI 툴 추천까지 얹으면 수익 경로…")
export async function research(m: Meeting, u: Utt, question: string, find?: { text: string; ids: string[] }): Promise<void> {
  const roll = rolling(m, u.id);
  const ask_ = find
    ? `## 방금 나온 말 (미티를 부른 건 아님 — 기록·자료에 있는 사실을 화면 카드로만 보여 준다)\n${uttLine(u)}\n\n## 찾아서 보여 줄 것 (기록·자료에 적힌 그대로, 제안·되묻기 말고 사실만)\n${find.text}${find.ids.length ? `\n근거 후보: ${find.ids.join(", ")}` : ""}`
    : `## 팀원끼리 한 물음 (미티를 부른 건 아님 — 답은 화면 카드로만 보여 준다)\n${uttLine(u)}`;
  const { text, stat } = await ask(m, "speak", {
    route: "research", // 역할별 줄 (기본은 speak와 같은 Sonnet, routes.ts)
    system: [ANSWER_SYSTEM, m.ctx.text, ...allFactsBlock(m)],
    user: `${roll.text}\n\n## 오늘 회의에서 합의한 것\n${m.cards.map((c) => `- ${c.title}`).join("\n") || "(아직 없음)"}\n\n${ask_}`,
    maxTokens: 600,
    meety: "research",
  });
  record(m, stat);
  if (m.ended) return void (TRAIL.on && H(m, "research", "ended", u));
  const { lines: all, ids } = parseLines(text);
  const web = splitWebQuery(all);
  if (web.query) return webResearch(m, u, web.query, "research"); // 기록·자료엔 없고 바깥 정보 — 웹에서 찾아 카드로
  const lines = web.lines;
  // 기록·자료에 없으면 노션에서 찾아 본다 (노션이 연결된 팀만, lookup.ts — 못 찾으면 말없이 넘어감)
  if (!find && (!lines.length || /^\s*NONE\b/i.test(lines[0]) || lines.some((l) => NOT_IN_RECORDS.test(l))) && startLookup(m, u, question, "research")) return;
  if (!lines.length || /^\s*NONE\b/i.test(lines[0])) return void (TRAIL.on && H(m, "research", "no_source", u, { by: "none" })); // 못 찾음 (12차: 후보 id를 근거로 붙이면 "NONE"이 카드로 나왔다)
  // 답이 근거 id를 안 적었으면 watch 역할 후보가 댄 근거 id를 쓴다 (12차: 안 C는 {kind, ids, text})
  const useIds = ids.length ? ids : (find?.ids ?? []);
  const nodeIds = useIds.filter((id) => m.ctx.nodes.has(id));
  const factIds = useIds.filter((id) => m.ctx.facts.has(id));
  const evidence = evidenceFor(m.ctx, nodeIds, factIds);
  // "기록엔 ~ 없어요"처럼 못 찾았다는 대답은 안 낸다 (11/2 리허설: 다이얼 9에서 "기록엔 전환율 숫자가 없어요"를 소리로 — "기록엔"을 못 걸렀음)
  if (!lines.length || !evidence.length || lines.some((l) => /(기록|자료)(에는|엔|에)[^.?!]*없/.test(l))) return void (TRAIL.on && H(m, "research", "no_source", u));
  // 사실 없이 되묻기만 하는 말("어디가 아쉬웠는지 말해 주면 같이 볼게요")은 리서치 카드가 아니다 (11/10 11차: c3 참을 자리 24초에 나옴)
  if (lines.every((l) => /[?？]\s*$|말해\s*주(면|세요)|알려\s*주(면|세요)/.test(l))) return void (TRAIL.on && H(m, "research", "not_answerable", u));
  // watch 역할 후보에서 온 리서치는 확정된 기록(합의된 결정·기한 있는 할 일)이나 자료 사실이 근거일 때만, 맞장구로 시작하는 답("네, 맞는 말씀이에요")은 안 낸다.
  // 12차: 멘토 설명(참을 자리) 중에 "기록에도 남아 있어요"(근거는 멘토 의견 기록뿐)가 카드로 나왔다
  if (find && (!factIds.length && !nodeIds.some((id) => isConfirmed(m.ctx.nodes.get(id)!)) || /^\s*(네|맞아요|맞습니다|맞는\s*말씀)/.test(lines[0]))) return void (TRAIL.on && H(m, "research", !factIds.length && !nodeIds.some((id) => isConfirmed(m.ctx.nodes.get(id)!)) ? "proposal_only" : "not_answerable", u));
  const c = newCandidate(m, u, "research", { sentences: lines, evidence, nodeIds, factIds, verified: true });
  if (GROUND.mode === "shadow") carryGround.records(c, question, nodeIds, factIds); // 근거 검사 그림자: 이 길이 돈 찾기 결과를 후보 안 칸에 (세지 않는 칸)
  // 찾는 사이 누가 답했으면 카드는 안 낸다 (RC2 채점: 1.5초 쉬고 "11월 2일이요"가 나옴)
  if (m.utts.some((x) => x.id > u.id && !x.echo && looksLikeAnswer(x.text))) {
    c.state = "dropped";
    c.note = "찾는 사이 답이 나옴";
    if (TRAIL.on) H(m, "research", "answered_by_human", u, { actionId: c.actionId });
    return;
  }
  m.found.push({ query: question, lines });
  const title = question.length > 40 ? `${question.slice(0, 39)}…` : question;
  const sources = [...new Set(evidence.map((e) => e.label))].slice(0, 2);
  emit(m, { type: "show", actionId: c.actionId, canvas: { kind: "text", title, lines: [...lines, ...sources.map((x) => `출처: ${x}`)] }, ttlMs: 60_000 });
  if (TRAIL.on) fire(m, Date.now(), "research", "card", { actionId: c.actionId, uttId: u.id });
  if (GROUND.mode === "shadow") groundShadow.out(m, c, "research"); // 근거 검사 그림자 (세기만 한다)
  // 다이얼이 소리(8 이상)면 카드와 함께 한 문장 (11/2 리허설: 참여도 9인데 "지난달 전환율 2.3%"가 카드로만). 차례가 아니면 들고 있다가 다음 긴 침묵에
  const ch = chan(m, "research");
  c.state = "shown"; // 먼저 카드로 — 이 후보가 '준비 중'으로 남으면 meetyBusy가 자기 자신을 바쁘다고 본다
  c.t.delivered = Date.now();
  if (ch === "voice" && !meetyBusy(m) && latestRealId(m) - u.id <= 2) {
    c.sentences = [lines[0]];
    c.queued = true;
    emit(m, { type: "queued", actionId: c.actionId, kind: c.kind, preview: c.sentences[0], why: "기록에서 찾아봤어요", evidence: c.evidence.slice(0, 1) });
    return markReady(m, c);
  }
  if (ch === "voice") {
    const held = { u, query: question, line: lines[0], evidence, at: Date.now(), web: false };
    if (GROUND.mode === "shadow") carryGround.held(c, held); // 근거 검사 그림자: 나중에 말할 때 같은 근거와 찾기 결과로 보게 (세지 않는 칸)
    m.webHeld.push(held);
  }
}

// ── 조용한 멤버 (quiet_member, brain-design §2-2 #4) — 코드만 ───────────
// 참여자 목록에 있는 사람이 다른 사람들 말 QUIET_AFTER마디 동안 한 마디도 안 했으면(회의 QUIET_MIN마디 넘은 뒤), 그 사람에게만 사설로.
// 화자를 모르는 받아쓰기(speaker 없음)에선 안 한다. 같은 사람에게 10분에 한 번.
export const QUIET = { after: 24, minUtts: 30, againMs: 600_000 };
// 역할 판단에 쓰는 화자: 등록한 이름, 없으면 임시 화자("화자 N", 음성 서버가 등록 안 한 목소리를 회의 안에서 묶은 이름 — 실시간 5c81729·e5f2332)
export const isTempSpeaker = (s: string) => /^화자 \d+$/.test(s);
export const who = (x: Utt): string | undefined => x.speaker || x.tempSpeaker || undefined;
export function checkQuiet(m: Meeting, u: Utt) {
  if (!m.roles.quiet_member || chan(m, "quiet_member") === "off" || u.echo || m.participants.length < 3) return void (TRAIL.on && HC(m, "quiet_member", !m.roles.quiet_member || chan(m, "quiet_member") === "off" ? "role_off" : u.echo ? "echo_input" : "too_few", u));
  const real = m.utts.filter((x) => !x.echo && !isBackchannel(x.text));
  if (real.length < QUIET.minUtts || !real.some((x) => who(x))) return void (TRAIL.on && HC(m, "quiet_member", real.length < QUIET.minUtts ? "too_early" : "unknown_speaker", u));
  // 임시 화자도 사람으로 센다. 두 마디 넘게 말한 묶음만(잡음 한 마디로 생긴 묶음은 뺀다).
  // 임시 화자가 있으면 이름으로 한 번도 안 잡힌 참석자는 그 임시 화자 중 하나일 수 있어 안 본다 (안 그러면 참석자 모두에게 사설이 나간다 — 실시간 확인)
  const temps = [...new Set(real.flatMap((x) => { const w = who(x); return w && isTempSpeaker(w) ? [w] : []; }))].filter((t) => real.filter((x) => who(x) === t).length >= 2);
  const people = temps.length ? [...m.participants.filter((p) => real.some((x) => who(x) === p)), ...temps] : m.participants;
  const speaking = who(u);
  let held: HoldCode | undefined; // 사건 기록: 이번 마디에 아무에게도 안 보냈을 때의 까닭 (once가 no_trigger보다 앞)
  let sent = false;
  for (const p of people) {
    if (p === speaking) continue;
    const lastIdx = real.map((x) => who(x)).lastIndexOf(p);
    const since = real.length - 1 - lastIdx; // 그 사람 마지막 말 뒤(없으면 회의 처음부터) 다른 사람 말 수
    if (since < QUIET.after) {
      if (TRAIL.on) held ??= "no_trigger";
      continue;
    }
    const at = m.quietNotified.get(p) ?? 0;
    if (Date.now() - at < QUIET.againMs) {
      if (TRAIL.on) held = "once";
      continue;
    }
    if (TRAIL.on) sent = true;
    m.quietNotified.set(p, Date.now());
    // 임시 화자는 누구 폰인지 모르니 호스트에게: 목소리로만 구분한 분이 한동안 말이 없다고
    const temp = isTempSpeaker(p);
    const line = temp ? `${p}(목소리로만 구분한 분)이 한동안 말이 없어요. 의견을 물어봐 주세요.` : `${p}님, 지금 얘기에 덧붙일 생각이 있으면 편하게 말하거나 미티에게 적어 주세요.`;
    const c = newCandidate(m, u, "quiet_member", { sentences: [line], verified: true });
    c.state = "shown";
    c.t.delivered = Date.now();
    emit(m, { type: "private", actionId: c.actionId, to: temp ? (m.host ?? "host") : p, kind: "quiet_member", text: c.sentences[0], evidence: [] });
    if (GROUND.mode === "shadow") groundShadow.out(m, c, "quiet", undefined, `private:${temp ? (m.host ?? "host") : p}`); // 근거 검사 그림자 (세기만 한다). 기록 범위는 이 사설의 받는 사람
    if (TRAIL.on) fire(m, Date.now(), "quiet_member", "private", { actionId: c.actionId, uttId: u.id, ...(temp ? { toHost: true } : {}) }, `private:${temp ? (m.host ?? "host") : p}`);
  }
  // 볼 사람이 없었으면(말한 사람 하나뿐) 계기가 안 선 것
  if (TRAIL.on && !sent) HC(m, "quiet_member", held ?? "no_trigger", u);
}

// ── 갈등 구조 제안 (structure, brain-design §2-2 #3) ────────────────────
// 최근 8마디에 맞서는 말 꼴(근데·아니·그래도…)이 두 사람 이상에게서 3번 넘게, 같은 논점(글 겹침)이면 모델이 두 입장을 한 줄씩 정리 →
// "두 입장을 한 줄씩 정리해 볼까요?" + 비교 카드(show compare). 판정은 안 한다. 격한 말이 보이면 참는다. 3분에 한 번.
export const STRUCTURE = { window: 8, minDisagree: 3, minOverlap: 0.15, againMs: 180_000 };
export function checkStructure(m: Meeting, u: Utt) {
  // 사건 기록: 발화마다 이 검사가 멈춘 첫 자리의 코드를 적는다 (같은 코드는 마디마다 쌓지 않는다). canThink는 다시 부르지 않고 앞 조건을 지운 나머지로 고른다
  if (!m.roles.structure || chan(m, "structure") === "off" || u.echo || m.ended || !canThink(m)) return void (TRAIL.on && HC(m, "structure", m.ended ? "ended" : !m.roles.structure || chan(m, "structure") === "off" ? "role_off" : u.echo ? "echo_input" : "paused", u));
  if (Date.now() - m.lastStructureAt < STRUCTURE.againMs) return void (TRAIL.on && HC(m, "structure", "cooldown", u));
  const recent = m.utts.filter((x) => !x.echo && !isBackchannel(x.text)).slice(-STRUCTURE.window);
  if (recent.some((x) => isHeated(x.text))) return void (TRAIL.on && HC(m, "structure", "heated", u));
  const dis = recent.filter((x) => isDisagreement(x.text));
  const speakers = new Set(recent.map((x) => who(x) ?? "?"));
  if (dis.length < STRUCTURE.minDisagree || speakers.size < 2) return void (TRAIL.on && HC(m, "structure", dis.length >= STRUCTURE.minDisagree ? "single_side" : "no_trigger", u));
  // 같은 논점인지: 맞서는 말끼리 글이 겹치는지
  const pairs = dis.slice(1).map((x, i) => overlap(x.text, dis[i].text));
  if (Math.max(0, ...pairs) < STRUCTURE.minOverlap) return void (TRAIL.on && HC(m, "structure", "no_trigger", u));
  m.lastStructureAt = Date.now();
  void track(m, structure(m, u, recent)).catch((e) => fail(m, "structure", e));
}
export async function structure(m: Meeting, u: Utt, recent: Utt[]): Promise<void> {
  const r = await ask(m, "verify", { route: "structure", system: [STRUCTURE_SYSTEM], user: `## 최근 발화\n${recent.map(uttLine).join("\n")}`, maxTokens: 300, meety: "structure" });
  record(m, r.stat);
  if (m.ended || /^\s*NONE\b/i.test(r.text)) return void (TRAIL.on && H(m, "structure", m.ended ? "ended" : "model_none", u));
  let out: z.infer<typeof StructureOut>;
  try {
    out = StructureOut.parse(JSON.parse(r.text.slice(r.text.indexOf("{"), r.text.lastIndexOf("}") + 1)));
  } catch {
    return void (TRAIL.on && H(m, "structure", "judge_failed", u, { by: "parse" }));
  }
  if (!out.a || !out.b) return void (TRAIL.on && H(m, "structure", "single_side", u));
  // 소수 의견 익명 재발화 (meety-plan 4절): 두 안에 묻힌 다른 의견을 누가 했는지 빼고 한 번 더 꺼낸다
  const minority = out.minority.trim();
  const sentences = ["두 입장을 한 줄씩 정리해 볼까요?", ...(minority ? [`그리고 "${minority.replace(/["“”]/g, "")}"라는 의견도 나왔었어요.`] : [])];
  const c = newCandidate(m, u, "structure", { sentences, evidence: recent.slice(-3).map((x) => ({ label: `지금 회의 — ${who(x) ?? "누군가"}`, quote: x.text })), verified: true, staleAfter: 3 });
  c.why = minority ? "같은 얘기가 맞서며 되풀이되고 있어요 · 묻힌 다른 의견도 누가 했는지 빼고 다시 꺼내요" : "같은 얘기가 맞서며 되풀이되고 있어요";
  const a = out.a_label || "A";
  const b = out.b_label || "B";
  emit(m, { type: "show", actionId: c.actionId, canvas: { kind: "compare", title: out.topic || "두 입장", aLabel: a, bLabel: b, rows: [{ label: "입장", a: out.a, b: out.b }, ...(minority ? [{ label: "다른 의견", a: minority, b: "" }] : [])] }, ttlMs: 120_000 });
  if (TRAIL.on) fire(m, Date.now(), "structure", "card", { actionId: c.actionId, uttId: u.id });
  // 기준표(채점판): 기준이 둘 넘게 나왔으면 안 × 기준 표로. 판정(pick)은 안 한다 — 화면이 모르는 꼴이면 무시한다
  const known = (v: string) => !!v && v.trim() !== "?";
  const crit = out.criteria.filter((x) => x.name && (known(x.a) || known(x.b))).slice(0, 4); // 두 칸 다 모르는 기준은 뺀다 (말에 안 나온 기준)
  if (crit.length >= 2) emit(m, { type: "show", actionId: `${c.actionId}-table`, canvas: { kind: "table", title: `${out.topic || "두 안"} 기준표`, columns: crit.map((x) => x.name), rows: [{ label: `${a} 안`, cells: crit.map((x) => x.a || "?") }, { label: `${b} 안`, cells: crit.map((x) => x.b || "?") }] }, ttlMs: 120_000 });
  if (GROUND.mode === "shadow") groundShadow.out(m, c, "structure", [out.topic, out.a, out.b, minority, ...(crit.length >= 2 ? crit.flatMap((x) => [x.name, x.a, x.b]) : [])].filter(Boolean)); // 근거 검사 그림자: 카드에 나간 글 (세기만 한다)
  c.queued = !quiet(m) && chan(m, "structure") === "voice";
  if (c.queued) emit(m, { type: "queued", actionId: c.actionId, kind: c.kind, preview: c.sentences[0], why: c.why, evidence: c.evidence.slice(0, 1) });
  markReady(m, c);
}

// ── 제안·추천 (suggest, brain-design §2-2 #7) ───────────────────────────
// 아이디어를 찾는 말("…아이디어 뭐 없을까?") 뒤에 막힌 말("음… 글쎄요")이 오거나, 1.5초 + suggestWaitMs 동안 아무도 말이 없으면,
// 기록·자료에 근거해 1~2개를 두 번째 응답자로 거든다. 다이얼 5~7은 카드, 8부터 소리. 근거 없으면 안 낸다. 2분에 한 번.
export const SUGGEST_AGAIN_MS = 120_000;
// 팀이 직접 물었을 때("좋은 생각 있어요?" 뒤 막힘)는 2분 쉼 대신 이만큼만 (11/14 새 팀: 앞 제안 쉼에 걸려 물음에 답을 안 함)
export const SUGGEST_ASKED_AGAIN_MS = 15_000;
export function checkSuggest(m: Meeting, u: Utt) {
  const p = m.suggestPending;
  if (p && u.id > p.uttId && !u.echo) {
    m.suggestPending = undefined;
    // 다른 사람이 아이디어를 냈으면(막힌 말이 아니면) 미티는 빠진다
    if (isStall(u.text)) startSuggest(m, u, p.text);
    else if (TRAIL.on) H(m, "suggest", "flowing", { id: p.uttId }, { by: u.id });
  }
  if (!m.roles.suggest || chan(m, "suggest") === "off" || u.echo || hasWakeWord(u.text) || !isIdeaSeeking(u.text)) {
    // 사건 기록: 아이디어를 찾는 꼴인데 안 보는 까닭은 사건마다, 찾는 꼴이 아닌 말(계기가 안 섬)은 같은 코드를 되풀이해 쌓지 않게
    if (TRAIL.on) {
      if (isIdeaSeeking(u.text)) H(m, "suggest", !m.roles.suggest || chan(m, "suggest") === "off" ? "role_off" : u.echo ? "echo_input" : "addressed", u);
      else HC(m, "suggest", !m.roles.suggest || chan(m, "suggest") === "off" ? "role_off" : u.echo ? "echo_input" : hasWakeWord(u.text) ? "addressed" : "no_trigger", u);
    }
    return;
  }
  // 바로 앞 말이 물음이면 같이 ("홍보는 어떻게 하죠?" "좋은 생각 있어요?")
  const prev = m.utts.filter((x) => x.id < u.id && !x.echo).at(-1);
  m.suggestPending = { uttId: u.id, text: prev && u.id - prev.id <= 1 && /[?？]\s*$/.test(prev.text) ? `${prev.text} ${u.text}` : u.text };
}
// asked: 팀이 직접 아이디어를 물은 말. 그러면 쉼이 짧고, 근거가 없어도 그 물음에 맞는 아이디어를 내고, 쿨다운·소리 예산에 안 걸린다(speakFront)
export function startSuggest(m: Meeting, u: Utt, asked?: string) {
  // 물었을 때는 실제로 낸 제안만 센다 — 바로 앞 말("홍보는 어떻게 하죠?")에 watch 후보로 돌린 제안이 아무것도 안 내고 쉼만 걸어 물음을 막았다 (11/14 대본 다시 흘림)
  if (m.ended || !canThink(m) || (asked ? Date.now() - m.lastSuggestShownAt < SUGGEST_ASKED_AGAIN_MS : Date.now() - m.lastSuggestAt < SUGGEST_AGAIN_MS)) return void (TRAIL.on && H(m, "suggest", m.ended ? "ended" : thinkPaused(m) ? "paused" : "cooldown", u, asked ? { asked: true } : undefined));
  m.lastSuggestAt = Date.now();
  void track(m, suggest(m, u, asked)).catch((e) => fail(m, "suggest", e));
}
export const SUGGEST_ASKED_NOTE =
  "(위 물음에 답하는 아이디어를 낸다 — 물은 주제 그대로. 다른 주제(가격·예산 등)로 돌리지 말고, 물어본 걸 되짚는 말('물으셨으니', '막힌 것 같으니') 없이 바로 아이디어부터. 기록·자료에 근거가 있으면 쓰고, 없으면 일반 아이디어도 된다(근거 줄은 비운다). 날짜·숫자·사람 이름은 기록·자료나 회의에 나온 것만.)";
export async function suggest(m: Meeting, u: Utt, asked?: string): Promise<void> {
  const roll = rolling(m, u.id);
  const user = asked ? `${roll.text}\n\n## 팀이 직접 물은 것\n${asked}\n\n${SUGGEST_ASKED_NOTE}` : `${roll.text}\n\n팀이 아이디어를 찾다가 막혔다. 거들 것 1~2개.`;
  const r = await ask(m, "speak", { route: "suggest", system: [SUGGEST_SYSTEM, m.ctx.text, ...allFactsBlock(m)], user, maxTokens: 400, meety: "suggest" });
  record(m, r.stat);
  if (m.ended) return void (TRAIL.on && H(m, "suggest", "ended", u));
  const { lines, ids } = parseLines(r.text);
  if (!lines.length || /^NONE\b/i.test(lines[0])) return void (TRAIL.on && H(m, "suggest", "model_none", u));
  const nodeIds = ids.filter((id) => m.ctx.nodes.has(id));
  const factIds = ids.filter((id) => m.ctx.facts.has(id));
  const evidence = evidenceFor(m.ctx, nodeIds, factIds);
  if (!evidence.length && !asked) return void (TRAIL.on && H(m, "suggest", "no_source", u));
  // 그 사이 누가 아이디어를 냈으면 안 낸다
  if (m.utts.some((x) => x.id > u.id && !x.echo && !isStall(x.text))) return void (TRAIL.on && H(m, "suggest", "flowing", u));
  const sentences = lines.map((l) => stripOpener(l).replace(/^(?:팀이\s*)?(?:직접\s*)?(?:물으셨으니|물어보셨으니|막힌\s*것\s*같으니)[,\s]*/, "")).filter((x) => x && !META_SENTENCE.test(x)).slice(0, 2);
  if (!sentences.length) return void (TRAIL.on && H(m, "suggest", "model_none", u));
  const c = newCandidate(m, u, "suggest", { sentences, evidence, nodeIds, factIds, verified: true, staleAfter: 1 });
  c.why = asked ? "물어보셔서 하나 거들게요" : "아이디어를 찾고 있어서 하나 거들게요";
  c.asked = !!asked;
  m.lastSuggestShownAt = Date.now();
  const sources = [...new Set(evidence.map((e) => e.label))].slice(0, 2);
  emit(m, { type: "show", actionId: c.actionId, canvas: { kind: "text", title: "미티의 제안", lines: [...sentences, ...sources.map((x) => `근거: ${x}`)] }, ttlMs: 90_000 });
  if (TRAIL.on) fire(m, Date.now(), "suggest", "card", { actionId: c.actionId, uttId: u.id });
  if (GROUND.mode === "shadow") groundShadow.out(m, c, "suggest"); // 근거 검사 그림자 (세기만 한다)
  if (chan(m, "suggest") !== "voice") {
    c.state = "shown";
    c.t.delivered = Date.now();
    return;
  }
  c.queued = !quiet(m);
  if (c.queued) emit(m, { type: "queued", actionId: c.actionId, kind: c.kind, preview: c.sentences[0], why: c.why, evidence: c.evidence.slice(0, 1) });
  markReady(m, c);
}

// ── 역할 빈칸 (owner_gap, brain-design §2-2 #2) — 코드만 ─────────────
// 담당이 필요한 안건(기대 산출물에 "담당")의 합의 카드가 났는데 카드·근거 말에 담당이 없으면 후보를 만들고,
// 이어진 말에 사람 이름·"제가 할게요"가 나오면 조용히 거둔다. 담당 없이 다음 말로 넘어가면 "누가 맡을까요?" 한 번.
export const OWNER_GAP_STALE = 3;
export function needsOwner(m: Meeting, card: Card): boolean {
  const text = `${card.title} ${card.to}`;
  if (/담당/.test(card.title)) return true;
  return m.agenda.some((a) => a.expected.some((e) => /담당/.test(e)) && overlap(a.title, text) >= 0.5);
}
export function namesOwner(m: Meeting, text: string): boolean {
  return isAssignment(text) || m.participants.some((p) => p.length >= 2 && text.includes(p));
}
// 최근 몇 마디 안에 역할 빈칸 질문(준비 중·말함·손듦)이 이미 있나 — 합의 카드 뒤 질문과 watch 역할 후보가 같은 일을 겹쳐 묻지 않게 (11/10 11차: 시나리오 A 리허설 담당을 세 번)
export function recentOwnerGap(m: Meeting, uttId: number): boolean {
  return m.cands.some((c) => c.kind === "owner_gap" && c.state !== "dropped" && c.state !== "cancelled" && uttId - c.uttId <= OWNER_GAP_STALE);
}
export function watchOwnerGap(m: Meeting, card: Card, u: Utt) {
  if (!m.roles.owner_gap || !needsOwner(m, card) || recentOwnerGap(m, u.id)) return void (TRAIL.on && H(m, "owner_gap", !m.roles.owner_gap ? "role_off" : !needsOwner(m, card) ? "not_action" : "asked_once", u, { cardId: card.cardId }));
  if (namesOwner(m, `${card.title} ${card.to} ${card.evidence.map((e) => e.quote ?? "").join(" ")}`)) return void (TRAIL.on && H(m, "owner_gap", "owner_named", u, { cardId: card.cardId }));
  const topic = card.title.split(/[:：]/)[0].trim() || card.title;
  const c = newCandidate(m, u, "owner_gap", { sentences: [`방금 정한 ${topic} 건은 누가 맡을까요?`], evidence: [{ label: `오늘 정함 — ${card.title}`, quote: card.to }], verified: true, staleAfter: OWNER_GAP_STALE });
  c.why = "정한 일에 담당이 아직 없어요";
  checkOwnerGaps(m);
}
// 새 발화마다: 담당이 나오면 거두고, 담당 없이 한 마디 넘어가면 준비 완료
export function checkOwnerGaps(m: Meeting) {
  if (OWNER_CHECK.mode !== "off" && hasOwnerWaits(m)) settleOwnerWaits(m);
  for (const c of m.cands) {
    if (c.kind !== "owner_gap" || c.state !== "preparing") continue;
    const after = m.utts.filter((x) => x.id > c.uttId && !x.echo && !isBackchannel(x.text));
    if (after.some((x) => namesOwner(m, x.text))) {
      c.state = "dropped";
      c.note = "담당이 나옴";
      if (TRAIL.on) H(m, "owner_gap", "owner_named", { id: c.uttId }, { actionId: c.actionId });
      continue;
    }
    if (!after.length) continue;
    c.queued = !quiet(m) && chan(m, c.kind) === "voice";
    if (c.queued) emit(m, { type: "queued", actionId: c.actionId, kind: c.kind, preview: c.sentences[0], why: c.why, evidence: c.evidence });
    markReady(m, c);
  }
}

// ── 역할 빈칸 담당 확인 (MEETY_OWNER_CHECK, owner-check.ts) ─────────────────
// watch 역할 후보 길에서만 쓴다. 판정 코드를 사건 기록의 까닭 코드로 옮긴다 (닫힌 목록 trail.ts ROLE_CODES.owner_gap 안에서)
const OWNER_HOLD: Record<OwnerCode, HoldCode> = { owner_named: "owner_named", recorded: "owner_named", claimed: "claimed", together: "not_action", deferred: "deferred", not_agreed: "not_action", proposal: "stale_turns", agreed: "not_action" };
const OWNER_NOTE: Record<OwnerCode, string> = {
  owner_named: "담당이 최근 말에 나옴",
  recorded: "기록에 담당이 있음",
  claimed: "누가 스스로 맡음",
  together: "다 같이 하는 일",
  deferred: "담당을 뒤로 미룸",
  not_agreed: "정한 일이 아님",
  proposal: "동의가 안 나옴",
  agreed: "정함",
};
// 회의 상태에서 판정 입력을 뜬다 (읽기만 한다). 볼 줄은 ownerLook이 맞장구를 빼고 세어 고르므로 넉넉히 넘긴다.
// 기록의 담당은 그 기록 제목(또는 내용)이 watch 글과 겹칠 때만 센다 (watch가 이웃 기록이나 위 기록을 같이 대는 일이 있다)
const OWNER_VIEW_LINES = 12;
function ownerView(m: Meeting, u: Utt, task: string, ids: readonly string[]): OwnerView {
  const lines = m.utts.filter((x) => x.id <= u.id && !x.echo).slice(-OWNER_VIEW_LINES).map((x) => ({ id: x.id, text: x.text }));
  const recordOwners = recordOwnersFor(task, ids.map((i) => m.ctx.nodes.get(i)));
  return { lines, task, participants: m.participants, cards: m.cards.map((c) => ({ text: `${c.title} ${c.to}`, quotes: c.evidence.map((e) => e.quote ?? "") })), recordOwners };
}
// 그림자 판정을 사건 기록에 남긴다 (MEETY_TRAIL=on일 때만. kind "owner_check", 코드와 발화 번호만. 판정 사건이 아니라 완결성에 안 센다)
function ownerShadowTrail(m: Meeting, uttId: number, act: string, code: OwnerCode, at?: number) {
  if (TRAIL.on) append(m, Date.now(), { meetingId: m.id, kind: "owner_check", body: { role: "owner_gap", uttId, act, code, ...(at !== undefined ? { at } : {}) } });
}
// 제안 꼴이라 동의를 기다리던 후보: 새 말마다 담당이 나오면 참고, 동의나 정하는 말이 나오면 그 줄에서 후보를 만든다 (그림자면 세기만)
function settleOwnerWaits(m: Meeting) {
  const list = ownerWaits(m);
  for (const w of [...list]) {
    const r = ownerWaitStep(m.utts.filter((x) => x.id > w.uttId && !x.echo).map((x) => ({ id: x.id, text: x.text })), m.participants, w.text);
    if (r.act === "wait") continue;
    list.splice(list.indexOf(w), 1);
    countWait(m, w.uttId, r);
    if (w.shadow) {
      ownerShadowTrail(m, w.uttId, r.act === "release" ? "release" : "wait_hold", r.code, r.at);
      continue;
    }
    const at = r.at !== undefined ? m.utts.find((x) => x.id === r.at) : undefined;
    const code = r.act === "hold" ? (r.code === "not_agreed" ? "proposal" : r.code) : "agreed";
    if (r.act === "hold" || !at || m.ended || !m.roles.owner_gap || chan(m, "owner_gap") === "off" || recentOwnerGap(m, at.id)) {
      const why = r.act === "hold" ? OWNER_HOLD[code] : recentOwnerGap(m, at?.id ?? w.uttId) ? "asked_once" : m.ended ? "ended" : "role_off";
      m.roleLog.push({ uttId: w.uttId, kind: "owner_gap", text: w.text, ids: w.ids, note: `담당 확인: ${r.act === "hold" ? OWNER_NOTE[code] : "풀었지만 안 냄"}` });
      if (TRAIL.on) H(m, "owner_gap", why, { id: w.uttId }, { via: "watch_role", by: "owner_check" });
      continue;
    }
    const u = m.utts.find((x) => x.id === w.uttId);
    const nodeIds = w.ids.filter((i) => m.ctx.nodes.has(i));
    const factIds = w.ids.filter((i) => m.ctx.facts.has(i));
    const quotes = [...(u ? [u] : []), at].map((x) => ({ label: `지금 회의 — ${who(x) ?? "누군가"}`, quote: x.text }));
    const c = newCandidate(m, at, "owner_gap", { sentences: [ownerGapLine(w.text)], evidence: [...quotes, ...evidenceFor(m.ctx, nodeIds, factIds).slice(0, 2)], nodeIds, factIds, verified: true, staleAfter: OWNER_GAP_STALE });
    c.why = "할 일에 맡을 사람·날짜가 없어요";
    m.roleLog.push({ uttId: at.id, kind: "owner_gap", text: w.text, ids: w.ids, note: "넘김: 역할 빈칸 (동의 뒤)" });
  }
}
// 회의가 끝날 때 아직 동의를 기다리던 후보 (finish.ts가 부른다. off면 부르지 않는다): 그림자면 세기만, on이면 사건 기록에 "ended"로 남긴다
export function endOwnerWaits(m: Meeting) {
  if (OWNER_CHECK.mode === "off" || !hasOwnerWaits(m)) return;
  const list = ownerWaits(m);
  for (const w of list.splice(0)) {
    countWaitEnded(m, w.uttId);
    if (w.shadow) {
      ownerShadowTrail(m, w.uttId, "wait_ended", "proposal");
      continue;
    }
    m.roleLog.push({ uttId: w.uttId, kind: "owner_gap", text: w.text, ids: w.ids, note: "담당 확인: 동의를 기다리다 회의가 끝남" });
    if (TRAIL.on) H(m, "owner_gap", "ended", { id: w.uttId }, { via: "watch_role", by: "owner_check" });
  }
}

// ── watch 역할 후보 → 역할별 길 (11/10 11차) ─────────────────────────────
// 말 규칙(물음 꼴·맞서는 말·막힘)은 대본 말투만 잡는다(멘토링 71분에서 리서치·제안·갈등 구조 규칙 0번). watch가 같이 낸 후보를 지금 있는 길로 넘긴다.
// 규칙 길은 그대로(빠른 길). 같은 역할·같은 글(겹침 0.6)은 한 번만. 각 길의 쿨다운·채널·역할 끄기는 그 길이 지킨다
// 모델이 낸 후보 위에 얹는 거름 (12차): 멘토 설명(참을 자리) 중에 나온 리서치·피드백 후보가 카드가 되던 것.
// 리서치는 이번 말이나 바로 앞 말에 빈 데를 드러내는 꼴(없다·모르다·안 보이다·약하다·물음)이, 피드백은 권고·정하는 꼴이 있어야 넘긴다.
// 통합 멘토링 15분(모두 참을 자리) 후보 8개 중 7개를 막고, c3 "돈을 벌 거리가 안 보이는 거죠"·"얼마 돈을 벌지?"는 지난다 (기록으로 셈)
export const ROLE_GAP_SHAPE = /없(다|어|는|네|죠|고|잖)|모르|안\s*(보|나|서|돼)|약하|약해|애매|판단이\s*안|[?？]|뭐였|언제였|얼마/;
export const ROLE_REC_SHAPE = /(하는|하시는|가는|두는|넣는|빼는)\s*게\s*(좋|낫)|좋지\s*않을까|좋을\s*것\s*같|해야|하자|하죠|합시다|걸로|기로/;
// 역할 빈칸 물음 한 줄. watch가 적은 글이 메모 말투("…담당자가 정해지지 않음", "…담당자가 없다")면 그 꼬리를 떼고 묻는다 (11/14 새 팀 대본)
const OWNER_MEMO_TAIL = /[,，]?\s*(?:누가\s*(?:맡을지|할지|담당할지|맡을\s*사람(?:이|은)?)\s*(?:는|가|도)?\s*|(?:의\s*)?(?:맡을\s*사람|담당(?:자)?)(?:이|가|는|도)?\s*)(?:아직\s*)?(?:정해지지\s*않(?:음|았(?:어요|다|음|고)?|은\s*상태)|안\s*정해(?:짐|졌(?:어요|다|음)?)|없(?:음|다|어요|고|는\s*상태)|미정)\s*[.。]?\s*$/;
export function ownerGapLine(text: string): string {
  let t = text.trim().replace(/[.。,，\s]+$/, "").replace(/^방금\s*나온\s*/, "").replace(OWNER_MEMO_TAIL, "").replace(/[,，:：—–\-\s]+$/, "").replace(/\s*\(([^()]*)\)/g, " $1").trim();
  // 줄표 뒤 담당 이야기("… — 담당자 정하기")는 떼고, "…해야 함"은 "…해야 하는데"로 잇는다
  t = t.replace(/\s*[—–]\s*[^—–]*(?:담당|맡을|누가)[^—–]*$/, "").replace(/야\s*함$/, "야 하는데").trim();
  // 그래도 명사형으로 맺는 메모 꼬리("— 담당자와 정할 날짜가 아직 없음")면 그 앞 마디까지만 (줄표·쉼표·"는데" 뒤를 뗀다)
  if (/(없음|미정|않음|안\s*됨|정해짐|[음함됨짐])$/.test(t)) {
    const cut = Math.max(t.lastIndexOf("—"), t.lastIndexOf("–"), t.lastIndexOf(" - "), t.lastIndexOf(","), t.lastIndexOf("，"));
    const nde = t.search(/는데\s[^\s]/);
    if (cut > 0) t = t.slice(0, cut).trim();
    else if (nde > 0) t = t.slice(0, nde + 2).trim();
  }
  if (/누가[^?]*(맡을까요|할까요|하실래요)\??$/.test(t)) return t.endsWith("?") ? t : `${t}?`;
  // 절로 끝나면("…해야 하는데") 그대로 잇고, 이름꼴이면("메뉴판 만들기") "방금 나온"을 붙인다
  return /(는데|지만|고|요|다|죠|니까)$/.test(t) ? `${t}, 누가 언제 맡을까요?` : `방금 나온 ${t}, 누가 언제 맡을까요?`;
}
// 사건 기록용: watch 역할 후보 길이 받는 역할인지 (ROLE_KINDS와 같은 판정, 기록 쪽 타입으로)
const isRoleCandidateKind = (kind: string): kind is (typeof ROLE_KINDS)[number] => (ROLE_KINDS as readonly string[]).includes(kind) && isTrailRole(kind);
export const ROLE_REPEAT_UTTS = 8; // 같은 역할·같은 근거 id는 이 마디 안에서 한 번 (라우팅 안 C: c3에서 같은 리서치 후보를 7줄 잇달아 냄)
export function onRoleCandidates(m: Meeting, u: Utt, roles: { kind: string; text: string; ids?: string[] }[]) {
  // 사건 기록: watch가 낸 역할 후보를 이 길이 안 받는 자리 (역할 후보 길 꺼짐, 미티 말이 되돌아옴, 회의 끝). 두 개 넘는 후보는 cap.
  // 이 길이 받는 다섯 역할(ROLE_KINDS)만 적는다
  if (!TIMING.watchRoles || u.echo || m.ended) {
    if (TRAIL.on) for (const r of roles) if (isRoleCandidateKind(r.kind)) H(m, r.kind, !TIMING.watchRoles ? "no_trigger" : u.echo ? "echo_input" : "ended", u, { via: "watch_role", ...(!TIMING.watchRoles ? { by: "watch_roles_off" } : {}) });
    return;
  }
  if (TRAIL.on) for (const r of roles.slice(2)) if (isRoleCandidateKind(r.kind)) H(m, r.kind, "cap", u, { via: "watch_role" });
  for (const r of roles.slice(0, 2)) {
    const kind = r.kind as keyof Meeting["roles"];
    const ids = (r.ids ?? []).filter((i) => m.ctx.nodes.has(i) || m.ctx.facts.has(i));
    // code: 사건 기록의 까닭 코드 (참은 줄만)
    const log = (note: string, code?: HoldCode) => {
      m.roleLog.push({ uttId: u.id, kind: r.kind, text: r.text, ids, note });
      if (TRAIL.on && code) H(m, kind, code, u, { via: "watch_role" });
    };
    if (!r.text || !(ROLE_KINDS as readonly string[]).includes(r.kind)) {
      if (TRAIL.on && !r.text && isRoleCandidateKind(r.kind)) H(m, r.kind, "model_none", u, { via: "watch_role" });
      continue;
    }
    if (!m.roles[kind] || chan(m, r.kind as never) === "off") { log("역할 꺼짐", "role_off"); continue; }
    const sent = m.roleLog.filter((x) => x.kind === r.kind && x.note.startsWith("넘김"));
    if (sent.some((x) => overlap(x.text, r.text) >= 0.6 || (ids.length && u.id - x.uttId <= ROLE_REPEAT_UTTS && ids.some((i) => x.ids?.includes(i))))) { log("같은 후보 — 안 함", "dup"); continue; }
    if ((r.kind === "research" || r.kind === "feedback") && !ids.length && (r.ids ?? []).length) { log("근거 id가 기록·자료에 없음", "no_source"); continue; }
    const near = `${u.text} ${m.utts.filter((x) => x.id < u.id && !x.echo).at(-1)?.text ?? ""}`;
    if (r.kind === "research" && !ROLE_GAP_SHAPE.test(near)) { log("빈 데를 드러내는 말이 아님", "no_trigger"); continue; }
    if (r.kind === "feedback" && !ROLE_REC_SHAPE.test(near)) { log("권고·정하는 말이 아님", "no_trigger"); continue; }
    if (r.kind === "owner_gap") {
      if (namesOwner(m, `${r.text} ${u.text}`)) { log("담당이 이미 나옴", "owner_named"); continue; }
      if (recentOwnerGap(m, u.id)) { log("역할 빈칸을 방금 물음 — 안 함", "asked_once"); continue; }
      // 담당 확인 (MEETY_OWNER_CHECK): 정한 일인지, 최근 말·기록에 담당이 없는지. off면 이 칸만 보고 지나간다
      if (OWNER_CHECK.mode !== "off") {
        const acts = ownerActs(OWNER_CHECK.mode);
        const v = ownerCheck(ownerView(m, u, r.text, ids), { agreement: OWNER_CHECK.mode !== "owner" });
        countVerdict(m, u.id, v);
        if (!acts) ownerShadowTrail(m, u.id, v.act, v.code, v.at);
        if (v.act === "wait") ownerWaits(m).push({ uttId: u.id, text: r.text, ids, shadow: !acts });
        if (acts && v.act === "wait") { log("담당 확인: 동의를 기다림"); continue; }
        if (acts && v.act === "hold") { log(`담당 확인: ${OWNER_NOTE[v.code]}`, OWNER_HOLD[v.code]); continue; }
      }
      const nodeIds = ids.filter((i) => m.ctx.nodes.has(i));
      const factIds = ids.filter((i) => m.ctx.facts.has(i));
      const c = newCandidate(m, u, "owner_gap", { sentences: [ownerGapLine(r.text)], evidence: [{ label: `지금 회의 — ${who(u) ?? "누군가"}`, quote: u.text }, ...evidenceFor(m.ctx, nodeIds, factIds).slice(0, 2)], nodeIds, factIds, verified: true, staleAfter: OWNER_GAP_STALE });
      c.why = "할 일에 맡을 사람·날짜가 없어요";
      checkOwnerGaps(m);
      log("넘김: 역할 빈칸");
    } else if (r.kind === "research") {
      // 팀 바깥 사실을 묻는 말("요즘 대학 축제 부스 하루 매출이 보통 얼마쯤 되지?")이면 찾을 것을 자료로 묶지 않는다 — 자료로 묶으면
      // "자료엔 없어요"로 끝나 카드도 웹 찾기도 안 나왔다 (11/14 새 팀 bench 5판 중 리서치 0번, 11/13 beta-ready 판은 웹에서 찾아 말함)
      if (isWebAsk(u.text) && !isRecordQuestion(u.text)) startResearch(m, { uttId: u.id, question: u.text });
      else startResearch(m, { uttId: u.id, question: r.text, find: { text: r.text, ids } });
      log("넘김: 리서치");
    } else if (r.kind === "feedback") {
      // 역할 후보가 댄 근거 id(걸리는 기록·자료)를 먼저, 글 겹침으로 찾은 것을 뒤에
      const named = ids.map((i) => ({ id: i, line: m.ctx.nodes.get(i) ? `${m.ctx.nodes.get(i)!.title} — ${m.ctx.nodes.get(i)!.body}` : (m.ctx.facts.get(i)?.text ?? "") })).filter((x) => x.line);
      // watch가 id를 안 댔으면 예전처럼 겹침 비율로만 찾는다: watch 글만으로 드문 낱말이 걸려 피드백 모델 호출이 새로 열리지 않게 (12/10 c03 검토)
      const targets = [...named, ...feedbackTargets(m, r.text, false, u.id, [], named.length > 0).filter((t) => !ids.includes(t.id))].slice(0, 4);
      if (!targets.length) { log("걸리는 기록 없음", "no_source"); continue; }
      void track(m, feedback(m, { cardId: `role_${u.id}`, title: r.text, to: r.text, evidence: [{ label: `지금 회의 — ${u.speaker ?? "누군가"}`, quote: u.text }] }, u, targets)).catch((e) => fail(m, "feedback", e));
      log("넘김: 피드백");
    } else if (r.kind === "structure") {
      if (Date.now() - m.lastStructureAt < STRUCTURE.againMs || !canThink(m)) { log("갈등 구조 쉼", TRAIL.on ? (Date.now() - m.lastStructureAt < STRUCTURE.againMs ? "cooldown" : "paused") : undefined); continue; }
      m.lastStructureAt = Date.now();
      const recent = m.utts.filter((x) => !x.echo && !isBackchannel(x.text)).slice(-STRUCTURE.window);
      void track(m, structure(m, u, recent)).catch((e) => fail(m, "structure", e));
      log("넘김: 갈등 구조");
    } else if (r.kind === "suggest") {
      startSuggest(m, u);
      log("넘김: 제안");
    }
  }
}
