// 미티 두뇌: watch (11/10 meeting.ts에서 나눔, 동작은 그대로 — docs/plan/brain-structure.md)
import crypto from "node:crypto";
import { type Evidence } from "../contract";
import { evidenceFor, isConfirmed, uttLine, type Utt } from "../context";
import { decide, type DecideModel } from "../../ai/decide";
import { roughTokens } from "../llm";
import { AGREE_SYSTEM, AgreeOut, parseVerify, SECOND_SYSTEM, WATCH_SYSTEM, WatchOut, type WatchResult } from "../prompts";
import { cleanText, hasWakeWord, looksLikeAnswer, isAcceptance, isBackchannel, isLeadingCall, isTentative, isVocative, overlap, parseSettingsCommand } from "../rules";
import { TIMING, voiceOut } from "./state";
import type { Card, Draft, Meeting } from "./state";
import { ask, canThink, emit, fail, record, thinkPaused, track } from "./runtime";
import { latestId, rolling } from "./memory";
import { onRoleCandidates, watchFeedback, watchOwnerGap } from "./team-roles";
import { bestTemplate, confirmedIds, conflictWhy, drop, echoesEarlier, onConflict } from "./conflict";
import { cancel, conflictSpeech, deliver, quiet } from "./speak";
import { callFiller, queueAnswer } from "./answer";
import { scheduleChecklist } from "./finish";
import { TRAIL, hold, holdChanged } from "../trail";

// 사건 기록: watch로만 판정이 서는 역할. 어긋남은 watch 출력에서, 역할 빈칸과 피드백은 watch가 낸 합의 카드에서 선다.
// watch를 건너뛰는 자리의 shared 참음에 roles로 달아 그 판단에서 이 셋이 왜 안 섰는지 남긴다 (나머지 넷은 발화마다 도는 규칙 검사가 따로 적는다)
export const WATCH_ROLES = Object.freeze(["conflict", "owner_gap", "feedback"] as const);

// ── partial 선판단 (다이얼 7 이상, brain-design §2-7) ──────────────────
// 받아쓰기 중간 결과로 watch를 미리 돌려, 확정된 것과 어긋나 보이면 "미리 생각 중"(draft thinking)을 알린다.
// 안정된 앞부분 text.slice(0, stable)만 본다(계약 partial.stable — 최근 partial 2개에서 안 바뀐 글자 수. S2 측정: final과 편집 거리 4.9%,
// 받는 대로 믿으면 31%). stable이 없으면 0으로 친다. 안정 앞부분이 10자 미만·확정 항목과 안 겹치면 건너뛰고,
// 더 길어졌을 때만 다시 본다. 한 마디에 최대 2번, 한 번에 하나만.
// final이 오면 미리 찾은 어긋남을 바로 후보로 이어 쓴다(final 앞부분이 본 글과 같을 때) — final watch를 기다리지 않아 그만큼 빨라진다.
// final watch는 그대로 돌고, 어긋남이 없다고 하면 이어 쓴 후보를 말하기 전에 거둔다.
// 한 마디에 미리 판단 세 번까지 (안정 글자가 늘 때만, 한 번에 하나). 11/10: 두 번째부터는 새로 안정된 부분이 확정 항목과 겹칠 때만 —
// 전에는 늘기만 하면 다시 봐서 군말("그러니까 음")에도 불렀다 (11/9 멘토링 15분: 받아쓴 말 143개에 watch 312번).
// 두 번으로 줄였더니 AV에서 앞쪽 글에 두 번을 다 써서 어긋남(#3)을 미리 못 봤다(final 뒤 0.003초 → 0.34초)
export const PARTIAL_TRIES = 2;
export async function onPartial(m: Meeting, id: number, text: string, stable = 0): Promise<void> {
  if (!TIMING.partialEnabled) return;
  const skip = (reason: string) => void m.partialLog.push({ uttId: id, stable, reason });
  if (m.participation < TIMING.partialDial) return skip("다이얼 낮음");
  if (m.ended) return skip("회의 끝");
  if (!m.roles.conflict) return skip("어긋남 역할 꺼짐");
  if (id <= latestId(m)) return skip("final 먼저 옴");
  if (!canThink(m)) return skip("판단 쉼");
  const d: Draft = m.drafts.get(id) ?? { ids: [], text: "", n: 0, lastAt: 0, judged: 0, inflight: false, thinking: false };
  m.drafts.set(id, d);
  const t = cleanText(text.slice(0, stable));
  if (t.length < 10) return skip("안정 10자 미만");
  if (t.length <= d.judged) return skip("안정 앞부분 안 늘어남");
  if (d.n >= PARTIAL_TRIES) return skip("다 봄");
  if (d.inflight) {
    d.next = { text, stable }; // 앞 판단이 끝나면 바로 이걸 본다 (다음 partial까지 0.8초를 기다리지 않게)
    return skip("앞 판단 중");
  }
  if (Date.now() - d.lastAt < TIMING.partialGapMs) return skip("간격");
  if (isBackchannel(t) || hasWakeWord(t)) return skip("맞장구·부름");
  if (!touchesConfirmed(m, t)) return skip("확정 항목과 안 겹침"); // 어긋남만 미리 본다
  const added = d.last ? tailAfter(d.last.text, t) : null;
  if (added !== null && !touchesConfirmed(m, added)) return skip("새 부분이 확정 항목과 안 겹침");
  // 첫 미리 판단 전에 decide: 볼 게 없음·맞장구면 이 마디는 미리 판단하지 않는다 (final은 final대로 decide·watch).
  // 여기까지 온 말은 모두 확정 항목과 조금(0.05) 겹친다. 많이 겹치는 말(0.3, decide.ts DRIFT_MIN)은 decide 규칙이 모델 없이 drift로 보내 그대로 미리 판단한다
  if (d.n === 0 && !d.decided && TIMING.decide && TIMING.decidePartial && !m.solo) {
    d.inflight = true;
    let r: Awaited<ReturnType<typeof decide>>;
    try {
      r = await runDecide(m, id, t, undefined, true);
    } finally {
      d.inflight = false;
    }
    d.decided = r.decision;
    if (m.drafts.get(id) !== d || id <= latestId(m) || m.ended) return skip("final 먼저 옴(decide 뒤)");
    if (r.decision === "ignore" || r.decision === "backchannel") {
      d.n = PARTIAL_TRIES;
      d.next = undefined;
      return skip(`decide ${r.decision}`);
    }
    // 정하는 사이 더 안정된 글이 왔으면 그걸로 본다
    const next = d.next;
    d.next = undefined;
    if (next) return onPartial(m, id, next.text, next.stable);
  }
  const u: Utt = { id, t0: 0, t1: 0, text: t, receivedAt: Date.now() };
  d.n++;
  d.lastAt = Date.now();
  d.judged = t.length;
  d.inflight = true;
  const roll = rolling(m, id - 1, { splitSummary: true });
  // 글은 예전 꼴 그대로 (낸 카드·준비 중인 말을 넣었더니 AV #3을 미리 못 봤다, 11/10). 그래서 final 판단으로 쓸 때는 그 둘이 필요 없을 때만 (partialAsFinal)
  const user = [roll.text, `## 이번 발화 (아직 말하는 중 — 받아쓰기 중간이라 끝이 바뀔 수 있다)\n${uttLine(u)}`].join("\n\n");
  const call = track(m, ask(m, "watch", { system: [WATCH_SYSTEM, m.ctx.text, ...(roll.summaryBlock ? [roll.summaryBlock] : [])], user, schema: WatchOut, maxTokens: 600, meety: "shared" }));
  d.last = { text: t, res: call.then((r) => (r.out.agreement.found || r.out.resolved.length ? undefined : r.out), () => undefined) };
  let out: WatchResult;
  try {
    const r = await call;
    record(m, r.stat);
    out = r.out;
  } finally {
    d.inflight = false;
  }
  // 판단 중에 더 안정된 글이 왔고 아직 어긋남을 못 찾았으면, 이 결과를 다 반영한 뒤 바로 그 글을 본다.
  // 11/10 AV #3: 첫 판단(19.55초) 중에 온 "…디스코드로"(20.4초)를 버려서 다음 partial(21.23초)에야 봤고, final(22.2초) 뒤에 짚었다
  const next = d.next;
  d.next = undefined;
  if (next && !out.conflict.found) queueMicrotask(() => void onPartial(m, id, next.text, next.stable).catch(() => {}));
  const ids = out.conflict.found ? confirmedIds(m, [...out.conflict.node_ids, ...out.conflict.fact_ids]).filter((x) => !m.flagged.has(x)) : [];
  if (m.ended) return skip("회의 끝(판단 뒤)");
  if (m.drafts.get(id) !== d) return skip("final 판단이 먼저 끝남"); // 이미 final이 정했다
  if (ids.length) {
    d.ids = ids;
    d.text = t;
  }
  if (d.final) {
    // final은 왔고 final watch가 아직 도는 중 — 찾은 게 있으면 바로 이어 쓴다
    if (!ids.length) return skip("final 먼저 옴(판단 뒤), 어긋남 없음");
    skip("final 먼저 옴(판단 뒤)");
    return reuseDraft(m, d);
  }
  if (ids.length) bakeDraft(m, id, d, t);
  if (ids.length && !d.thinking) {
    d.thinking = true;
    skip("draft");
    emit(m, { type: "draft", uttId: id, kind: "conflict", state: "thinking", why: conflictWhy(m, ids.filter((x) => m.ctx.nodes.has(x))) });
  } else if (!ids.length && d.thinking) {
    d.thinking = false;
    d.ids = [];
    skip("거둠");
    emit(m, { type: "draft", uttId: id, kind: "conflict", state: "dropped" });
  } else skip(ids.length ? "draft 그대로" : "어긋남 없음");
}

// partial로 어긋남을 찾은 순간 말할 글을 화면에 미리 굽게 한다 (10/31 S6 A2: urgent 빠른 길은 final에 바로 speak라
// 그 자리에서 합성 — GPU를 3D 화면·받아쓰기와 나눠 쓰면 조각 사이 0.68초, 문장 사이 1.2초 빈다). final 때도 같은 근거·같은 차례면 글자가 같다
export function bakeDraft(m: Meeting, id: number, d: Draft, text: string) {
  const tpl = bestTemplate(m, text, d.ids);
  if (!tpl) return; // 미리 만든 말이 없으면 final 때 만든다
  const sentences = conflictSpeech(m, [m.templates.get(tpl)!]);
  const key = sentences.join(" ");
  if (d.baked === key) return;
  d.baked = key;
  voiceOut(m, { type: "prepare", actionId: `draft-${id}`, kind: "conflict", sentences });
}

// final이 왔을 때(watch 시작): 미리 찾은 어긋남이 있으면 바로 후보로. 판단 중이면 끝날 때 이어 쓰도록 final을 적어 둔다
export function draftOnFinal(m: Meeting, u: Utt, handOnly: boolean) {
  const d = m.drafts.get(u.id);
  if (!d) return;
  d.final = { u, handOnly };
  if (d.ids.length) reuseDraft(m, d);
}

// 띄어쓰기·문장부호를 빼고, final 앞부분이 미리 본 글의 80% 이상 같으면 같은 말로 본다
// (S2: final은 "그 뭐 이제" 같은 군말을 빼는 일이 많아 끝까지 같기를 바라면 놓친다)
export const PREFIX_SAME = 0.8;
export function samePrefix(seen: string, final: string): boolean {
  const norm = (x: string) => [...x.replace(/[\s\p{P}]/gu, "")];
  const a = norm(seen);
  const b = norm(final);
  let k = 0;
  while (k < a.length && k < b.length && a[k] === b[k]) k++;
  return a.length > 0 && k >= a.length * PREFIX_SAME;
}

export function reuseDraft(m: Meeting, d: Draft) {
  if (!d.final || d.usedBy || !d.ids.length) return;
  const { u, handOnly } = d.final;
  const log = (reason: string) => void m.partialLog.push({ uttId: u.id, stable: d.judged, reason });
  if (u.echo || isBackchannel(u.text)) return log("final이 맞장구·echo");
  if (!samePrefix(d.text, u.text)) return log("final 앞부분 다름");
  const before = new Set(m.cands.map((c) => c.actionId));
  onConflict(m, u, { found: true, node_ids: d.ids.filter((x) => m.ctx.nodes.has(x)), fact_ids: d.ids.filter((x) => m.ctx.facts.has(x)), said: "", against: "" }, undefined, false, handOnly);
  const c = m.cands.find((x) => !before.has(x.actionId) && x.uttId === u.id && x.kind === "conflict");
  if (!c) return log("final에 이어 쓸 게 없음(이미 짚음 등)");
  d.usedBy = c.actionId;
  c.viaPartial = true;
  log("final에 이어씀");
}

// final 판단이 끝난 뒤: 그 발화로 어긋남 후보가 안 생겼으면 미리 띄운 draft를 거두고,
// 미리 이어 쓴 후보는 final watch가 어긋남이 없다고 했으면 말하기 전에 거둔다
export function settleDraft(m: Meeting, id: number, finalFound?: boolean) {
  const d = m.drafts.get(id);
  if (!d) return;
  m.drafts.delete(id);
  const used = d.usedBy ? m.cands.find((c) => c.actionId === d.usedBy) : undefined;
  if (used && finalFound === false && (used.state === "preparing" || used.state === "ready")) {
    drop(m, used, "final 판단: 어긋남 아님 (partial로 미리 이어 쓴 것)", "check_fail");
    m.partialLog.push({ uttId: id, stable: d.judged, reason: "final이 아니라고 해서 거둠" });
  }
  if (d.thinking && !m.cands.some((c) => c.uttId === id && c.kind === "conflict" && c.state !== "dropped")) emit(m, { type: "draft", uttId: id, kind: "conflict", state: "dropped" });
}

// ── 묶음 판단 (brain-design §2-7) ───────────────────────────────
export const BATCH_MAX_UTTS = 8;
export function flushBatch(m: Meeting) {
  clearTimeout(m.batchTimer);
  m.batchTimer = undefined;
  if (!m.batch.length) return;
  const utts = m.batch;
  m.batch = [];
  m.busy++;
  m.chain = m.chain
    .then(() => watchBatch(m, utts))
    .catch((e) => fail(m, "watch", e))
    .finally(() => m.busy--);
}

// 모은 말 가운데 확정 항목과 글이 조금이라도 겹치거나(0.05 이상) 동의 말·제안·질문이 나온 줄만 발화마다의 watch로 본다(순서대로).
// 나머지는 판단을 건너뛴다 — 어긋남 줄은 확정 항목과 글이 안 겹칠 수가 거의 없다(대본의 어긋남 줄은 모두 0.06 이상, brain-design §2-7).
// 한 프롬프트로 여러 말을 보게 했더니 어긋남을 많이 놓쳐서(대본 MIR 33~75%) 이렇게 바꿨다. 묶음에서 나온 어긋남은 손들기로.
export const BATCH_GATE_MIN = 0.05;
export function batchGate(m: Meeting, u: Utt): boolean {
  if (isBackchannel(u.text)) return false;
  if (isAcceptance(u.text) || m.pendingCard || isTentative(u.text)) return true;
  return touchesConfirmed(m, u.text);
}
export function touchesConfirmed(m: Meeting, text: string): boolean {
  return confirmedTexts(m).some((x) => overlap(text, x) >= BATCH_GATE_MIN);
}
export function confirmedTexts(m: Meeting): string[] {
  return [...[...m.ctx.nodes.values()].filter(isConfirmed).map((n) => `${n.title} ${n.body}`), ...[...m.ctx.facts.values()].map((f) => f.text)];
}

// ── 앞단 결정 (decide, 2번 라우팅 src/lib/ai/decide.ts) ──────────
// final마다 watch 전에 "볼 게 없음(ignore)·맞장구(backchannel)"를 작은 모델로 갈라 watch를 건너뛴다. 목표: 판단 호출 한 마디 1.1번 이하.
// 부름·설정·echo는 이 앞에서 지금 길로 간다(부름 규칙이 먼저). 동의하는 말·막힌 말은 decide가 watch로 넘긴다(decide.ts 지킴).
// 0.4초 안에 못 정하거나 실패하면 watch. 아래 경우는 decide 없이 바로 watch: partial이 이미 이 말을 봤음(이어 쓰거나 어긋남 후보),
// 미티가 할 말을 준비 중(풀렸는지 봐야 함), 합의 카드를 기다림, 1:1(모든 말에 대답 판단이 같이 돌아 watch가 늦으면 어긋남보다 대답이 먼저 나간다)
export function decideFirst(m: Meeting, u: Utt): boolean {
  if (!TIMING.decide || m.solo) return false;
  const d = m.drafts.get(u.id);
  if (d?.last || d?.ids.length || d?.inflight) return false;
  if (m.pendingCard || m.cands.some((c) => c.state === "preparing" || c.state === "ready")) return false;
  return true;
}
const decideModel = (m: Meeting): DecideModel => async (system, user, deadlineMs) => {
  // 마감이 지나 온 답도 비용은 남긴다
  const r = await ask(m, "watch", { system, user, route: "decide", maxTokens: 8, allowTruncated: true, timeoutMs: deadlineMs + 200, maxRetries: 0, meety: "shared" }, true);
  m.decideStats.push(r.stat); // m.stats에는 안 넣는다 (watch 수에 안 섞이게). 비용과 역할 몫은 runtime.ts allStats가 한 번씩 합친다
  return { text: r.text, stat: { model: r.stat.modelId ?? r.stat.model, firstTokenMs: r.stat.firstTokenMs, ms: r.stat.ms, cost: r.stat.cost } };
};
export async function runDecide(m: Meeting, uttId: number, text: string, speaker: string | undefined, partial = false) {
  const recent = m.utts.filter((x) => x.id < uttId && !x.echo).slice(-3).map((x) => `${x.speaker ?? "?"}: ${x.text}`);
  const r = await decide({ text, speaker, recent, confirmed: confirmedTexts(m), solo: m.solo }, { model: decideModel(m), deadlineMs: TIMING.decideMs });
  m.decideLog.push({ uttId, decision: r.decision, by: r.by, ms: r.ms, ...(partial ? { partial } : {}) });
  return r;
}
// true면 watch를 본다
export async function decideGate(m: Meeting, u: Utt): Promise<boolean> {
  const r = await runDecide(m, u.id, u.text, u.speaker);
  if (r.decision !== "ignore" && r.decision !== "backchannel") return true;
  if (!decideFirst(m, u)) return true; // 정하는 사이 partial 어긋남·준비 중인 말·합의 대기가 생김
  m.watchLog.push({ uttId: u.id, conflict: false, ids: [], second: `decide ${r.decision}` });
  if (TRAIL.on) hold(m, Date.now(), "shared", "no_trigger", { uttId: u.id, by: `decide ${r.decision}`, roles: WATCH_ROLES });
  settleDraft(m, u.id);
  return false;
}

export async function watchBatch(m: Meeting, utts: Utt[]): Promise<void> {
  for (const u of utts) {
    if (!batchGate(m, u)) {
      m.watchLog.push({ uttId: u.id, conflict: false, ids: [], second: "묶음 거름" });
      if (TRAIL.on) hold(m, Date.now(), "shared", "no_trigger", { uttId: u.id, by: "묶음 거름", roles: WATCH_ROLES });
      continue;
    }
    try {
      // 모은 말은 회의가 그 사이 끝나도 끝까지 본다 (채점·실제 모두 마지막 말 바로 뒤에 끝낼 수 있다)
      await watch(m, u, { handled: false, wake: false, handOnly: true, force: true });
    } catch (e) {
      fail(m, "watch", e);
    }
  }
}

// watch 출력의 맨 앞 `"conflict":{"found":…,"node_ids":[…],"fact_ids":[…]` 이 다 오면 바로 읽는다
export const EARLY = /"conflict"\s*:\s*\{\s*"found"\s*:\s*(true|false)\s*,\s*"node_ids"\s*:\s*\[([^\]]*)\]\s*,\s*"fact_ids"\s*:\s*\[([^\]]*)\]/;
export function earlyConflict(soFar: string): { found: boolean; node_ids: string[]; fact_ids: string[] } | null {
  const mt = soFar.match(EARLY);
  if (!mt) return null;
  const list = (s: string) => [...s.matchAll(/"([^"]+)"/g)].map((x) => x[1]);
  return { found: mt[1] === "true", node_ids: list(mt[2]), fact_ids: list(mt[3]) };
}

// 판단 시간 상한(TIMING.judgeCapMs)을 넘긴 말: watch가 앞 판단에 막혔거나(사슬은 한 줄) 그 요청이 API 꼬리에 걸렸다
// (ROLE_LIMITS watch 8초 × 다시 보내기 1번이면 16초+ — S6 A2에서 17.9초 동안 어긋남이 안 나오고 "끼어들지 마" 뒤 제안으로 옴).
// 1) partial로 미리 찾은 어긋남이 있으면 final 앞부분이 달라도 그걸로 바로. 2) 없으면 사슬 밖에서 새 watch를 짧은 상한·다시 보내기 없이.
// 늦게 끝난 원래 watch가 같은 근거를 찾으면 onConflict가 "같은 근거로 준비 중·방금 말함"으로 거른다.
// 규칙(겹침)만으로 내지는 않는다: 시나리오 A에서 어긋난 말의 겹침 0.19가 인사·안건 말(0.16·0.18)과 안 갈린다
export async function judgeLate(m: Meeting, u: Utt): Promise<void> {
  if (m.ended || !m.roles.conflict || !canThink(m) || m.health.budgetHit) return;
  if (m.watchLog.some((x) => x.uttId === u.id)) return; // 제때 끝남
  if (m.cands.some((c) => c.uttId === u.id && c.kind === "conflict" && c.state !== "dropped")) return; // partial·앞부분으로 이미 시작
  if (isBackchannel(u.text) || !touchesConfirmed(m, u.text)) return;
  const log = (note: string) => void m.lateLog.push({ uttId: u.id, note });
  const d = m.drafts.get(u.id);
  if (d?.ids.length && !d.usedBy) {
    const ids = d.ids.filter((x) => !m.flagged.has(x));
    if (ids.length) {
      log("미리 판단 결과로");
      onConflict(m, u, { found: true, node_ids: ids.filter((x) => m.ctx.nodes.has(x)), fact_ids: ids.filter((x) => m.ctx.facts.has(x)), said: "", against: "" });
      const c = m.cands.find((x) => x.uttId === u.id && x.kind === "conflict" && x.state !== "dropped");
      if (c) {
        d.usedBy = c.actionId;
        c.viaPartial = true;
      }
      return;
    }
  }
  log("사슬 밖 새 watch");
  const roll = rolling(m, u.id, { splitSummary: true });
  const r = await ask(m, "watch", {
    system: [WATCH_SYSTEM, m.ctx.text, ...(roll.summaryBlock ? [roll.summaryBlock] : [])],
    user: [roll.text, `## 이번 발화\n${uttLine(u)}`].join("\n\n"),
    schema: WatchOut,
    maxTokens: 600,
    timeoutMs: TIMING.lateWatchMs,
    maxRetries: 0,
    meety: "conflict", // 늦은 판단을 어긋남만 보려고 다시 부른다 (다른 역할 칸은 안 쓴다)
  });
  record(m, r.stat);
  if (m.ended || !r.out.conflict.found) return log(r.out.conflict.found ? "회의 끝" : "새 watch: 어긋남 없음");
  if (m.cands.some((c) => c.uttId === u.id && c.kind === "conflict" && c.state !== "dropped")) return log("새 watch: 그 사이 원래 판단이 냄");
  log("새 watch로 냄");
  onConflict(m, u, r.out.conflict);
}

export type WatchOpts = { handled: boolean; wake: boolean; handOnly?: boolean; force?: boolean };
export type WatchRun = { out?: WatchResult; error?: unknown; preId?: string; reused?: boolean };

// 판단(watch) 요청은 말이 오자마자 보내고, 결과를 회의에 반영하는 것만 말 순서대로 한다 (m.chain).
// 11/10: 전에는 요청까지 사슬에서 차례로 보내서, 말이 빨리 이어지면 뒤 말이 앞 판단(1초쯤)을 기다렸고
// 2초를 넘기면 judgeLate가 같은 말을 한 번 더 물었다 (11/9 멘토링 15분: 143마디에 watch 312번)
export async function watch(m: Meeting, u: Utt, opts: WatchOpts): Promise<void> {
  await finishWatch(m, u, opts, startWatch(m, u, opts));
}

export function startWatch(m: Meeting, u: Utt, opts: WatchOpts): Promise<WatchRun> | null {
  if (m.ended && !opts.force) {
    if (TRAIL.on) hold(m, Date.now(), "shared", "ended", { uttId: u.id, at: "watch", roles: WATCH_ROLES });
    return null;
  }
  // 쉬는 중·꺼짐이면 건너뛴다. 비용 상한이면 부름이나 확정 항목과 많이 겹치는 말만 본다.
  const budgetSkip = m.health.budgetHit && !opts.wake && !secondLookTargets(m, u.text).length;
  if (!canThink(m) || budgetSkip) {
    m.health.skipped++;
    if (TRAIL.on) hold(m, Date.now(), "shared", thinkPaused(m) ? "paused" : "budget", { uttId: u.id, roles: WATCH_ROLES });
    return null;
  }
  if (!opts.handled) draftOnFinal(m, u, !!opts.handOnly);
  const pre = partialAsFinal(m, u, opts);
  if (pre) return pre.then((out) => (out ? { out, reused: true } : callWatch(m, u, opts)));
  return callWatch(m, u, opts);
}

export async function callWatch(m: Meeting, u: Utt, opts: WatchOpts): Promise<WatchRun> {
  const run: WatchRun = {};
  const roll = rolling(m, u.id, { splitSummary: true });
  m.tokenLog.push({ uttId: u.id, fixed: roughTokens(m.ctx.text), summary: roughTokens(m.summary), recent: roll.recentTokens });
  const user = watchUser(m, roll, `## 이번 발화\n${uttLine(u)}`);
  // 근거 id까지 오는 순간(watch 앞부분) 화면에 "할 말이 있어요"(queued)부터 보내고 대사 준비 → 사람이 판단 끝날 때까지 기다려 준다.
  // 근거가 확정된 것(합의된 결정·자료 사실)이 아니면 안 보낸다. 결국 아무것도 안 하게 되면 그 queued를 취소한다.
  let early = false;
  const onText = (soFar: string) => {
    if (early) return;
    const head = earlyConflict(soFar);
    if (!head) return;
    early = true;
    if (!head.found || (m.ended && !opts.force) || u.echo || isBackchannel(u.text)) return;
    const ids = confirmedIds(m, [...head.node_ids, ...head.fact_ids]).filter((id) => !m.flagged.has(id));
    // 같은 근거로 이미 준비 중이면 "할 말 있음"을 또 띄웠다 거두지 않는다 (P3: 바로잡는 말에 queued가 깜빡임)
    const busy = m.cands.some((c) => (c.state === "preparing" || c.state === "ready" || c.state === "delivering") && [...c.nodeIds, ...c.factIds].some((x) => ids.includes(x)));
    if (!quiet(m) && m.roles.conflict && ids.length && !busy && !opts.handOnly && !echoesEarlier(m, u, ids)) {
      run.preId = crypto.randomUUID();
      const nodeIds = ids.filter((id) => m.ctx.nodes.has(id));
      const factIds = ids.filter((id) => m.ctx.facts.has(id));
      const evidence = evidenceFor(m.ctx, nodeIds, factIds).slice(0, 1);
      emit(m, { type: "queued", actionId: run.preId, kind: "conflict", preview: "확정된 것과 다른 말이 나온 것 같아요", why: conflictWhy(m, nodeIds), evidence });
    }
    onConflict(m, u, { ...head, said: "", against: "" }, run.preId, false, opts.handOnly);
  };
  try {
    // 출력 JSON은 짧아서 600이면 넉넉하다 (감시 다이어트, cost-design ②). 요약은 따로 캐시되는 시스템 블록
    const r = await ask(m, "watch", { system: [WATCH_SYSTEM, m.ctx.text, ...(roll.summaryBlock ? [roll.summaryBlock] : [])], user, schema: WatchOut, maxTokens: 600, onText, meety: "shared" });
    record(m, r.stat);
    run.out = r.out;
  } catch (e) {
    run.error = e;
  }
  return run;
}

export async function finishWatch(m: Meeting, u: Utt, opts: WatchOpts, started: Promise<WatchRun | null> | null): Promise<void> {
  if (!started) return;
  const run = await started;
  if (!run) return; // decide가 건너뜀 (watchLog·draft는 decideGate가 정리)
  let finalFound: boolean | undefined;
  try {
    if (run.error !== undefined) {
      // 판단이 깨져도 미티를 부른 사람은 기다리지 않게: 부르는 꼴이면 그 말 그대로를 물음으로 대답한다
      if (opts.wake && !opts.handled && !m.answered.has(u.id) && !u.echo && (isVocative(u.text) || isLeadingCall(u.text)) && !m.ended) queueAnswer(m, { u, mode: "call", question: u.text });
      // 사건 기록: 이 판단의 watch가 깨짐 (fail이 남기는 shared judge_failed에는 발화 번호가 없어 여기서 판단에 붙인다. 오류 글은 안 넣는다)
      if (TRAIL.on) hold(m, Date.now(), "shared", "judge_failed", { uttId: u.id, at: "watch", roles: WATCH_ROLES });
      throw run.error;
    }
    const out = run.out!;
    if (m.ended && !opts.force) return void (TRAIL.on && hold(m, Date.now(), "shared", "ended", { uttId: u.id, at: "watch", roles: WATCH_ROLES }));
    m.watchLog.push({ uttId: u.id, conflict: out.conflict.found, ids: [...out.conflict.node_ids, ...out.conflict.fact_ids], ...(run.reused ? { via: "partial" as const } : {}) });
    finalFound = out.conflict.found;
    applyWatch(m, u, out, opts, run.preId);
    if (!out.conflict.found && !u.echo && !opts.handled) void track(m, secondLook(m, u, opts.handOnly, opts.force)).catch((e) => fail(m, "second", e));
  } finally {
    if (run.preId && !m.cands.some((c) => c.actionId === run.preId)) emit(m, { type: "cancel", actionId: run.preId, reason: "stale", note: "watch 끝: 할 일 없음(이미 짚었거나 같은 근거로 준비 중)" });
    settleDraft(m, u.id, finalFound); // 판단이 깨져도 미리 띄운 draft는 거둔다
  }
}

// 마지막 partial 판단이 본 글과 final이 거의 같으면 그 판단을 final 판단으로 쓴다 (watch를 또 안 부른다).
// 뒤에 붙은 글이 짧고(REUSE_TAIL·REUSE_TAIL_NONE자 이하), 확정 항목과 안 겹치고, 판단을 뒤집을 수 있는 말(동의·제안·부정·날짜·숫자)이 없을 때만.
// 부름·설정 명령은 부름인지 고르는 판단이 필요해서 늘 새로 본다. partial 글엔 낸 카드·준비 중인 말이 없어서,
// 미티가 할 말을 준비 중이거나(풀렸는지 봐야 함) partial 판단이 합의·해결을 찾았으면(카드 중복을 봐야 함) 새로 본다
export const REUSE_TAIL = 8; // partial이 어긋남을 찾았을 때
export const REUSE_TAIL_NONE = 3; // partial이 어긋남 없다고 했을 때
export const FLIPS = /아니|말고|대신|않|못|안\s/;
export function partialAsFinal(m: Meeting, u: Utt, opts: WatchOpts): Promise<WatchResult | undefined> | undefined {
  if (opts.wake || opts.handled || u.echo) return;
  const d = m.drafts.get(u.id);
  if (!d?.last) return;
  if (m.cands.some((c) => c.uttId !== u.id && (c.state === "preparing" || c.state === "ready"))) return; // 이 말로 이어 쓴 어긋남은 빼고
  const tail = tailAfter(d.last.text, u.text);
  const log = (reason: string) => void m.partialLog.push({ uttId: u.id, stable: d.judged, reason });
  if (tail === null) return log("final 판단: partial과 앞부분 다름"), undefined;
  const n = [...tail.replace(/[\s\p{P}]/gu, "")].length;
  if (n > REUSE_TAIL) return log("final 판단: 뒤에 붙은 말이 김"), undefined;
  if (tail && (touchesConfirmed(m, tail) || isAcceptance(tail) || isTentative(tail) || FLIPS.test(tail) || looksLikeAnswer(tail))) return log("final 판단: 뒤에 붙은 말이 판단을 바꿀 수 있음"), undefined;
  return d.last.res.then((out) => {
    // partial이 어긋남 없다고 했으면 말끝("요", "거든요")만 붙었을 때만 — "이번 입구는 아예" 뒤에 "앱으로 하죠"가 붙으면 그게 어긋남이다
    if (out && !out.conflict.found && n > REUSE_TAIL_NONE) return log("final 판단: 뒤에 붙은 말이 김"), undefined;
    if (out) log("final 판단으로 씀");
    return out;
  });
}

// final에서 partial이 본 앞부분(띄어쓰기·문장부호 빼고 같은 글자 수)을 뗀 나머지. 앞부분이 다르면 null
export function tailAfter(seen: string, final: string): string | null {
  if (!samePrefix(seen, final)) return null;
  const n = [...seen.replace(/[\s\p{P}]/gu, "")].length;
  const chars = [...final];
  let i = 0;
  for (let k = 0; i < chars.length && k < n; i++) if (!/[\s\p{P}]/u.test(chars[i])) k++;
  return chars.slice(i).join("").trim();
}

// final watch에 주는 글: 굴러가는 층 + 낸 카드 + 준비 중인 말 + 이번 발화
export function watchUser(m: Meeting, roll: { text: string }, now: string): string {
  const preparing = m.cands.filter((c) => c.state === "preparing" || c.state === "ready");
  return [
    roll.text,
    `## 낸 카드 (이미 합의로 적은 것)\n${m.cards.map((c) => `- ${c.title}`).join("\n") || "(없음)"}`,
    `## 미티가 말하려고 준비 중인 것\n${preparing.map((c) => `- ${c.actionId}: ${c.said} ↔ ${c.against}`).join("\n") || "(없음)"}`,
    now,
  ].join("\n\n");
}

// 판단할 거리가 없는 말은 watch를 안 부른다 (11/10): 맞장구("음", "아 네")와 내용 없는 짧은 조각("근데.", "그래서 그게.").
// 동의 말("네", "좋아요")은 합의 카드 때문에, 확정 항목과 겹치거나 날짜·숫자·제안 꼴인 짧은 말은 어긋남·합의 때문에 본다.
// 미티가 할 말을 준비 중이거나 합의를 기다리는 중이면 짧은 말도 그걸 풀어 주는 말일 수 있어 본다
export const SHORT_CHARS = 5;
export function watchSkip(m: Meeting, u: Utt): string {
  const why = watchSkipWhy(m, u);
  if (TRAIL.on && why) hold(m, Date.now(), "shared", "no_trigger", { uttId: u.id, by: why, roles: WATCH_ROLES });
  return why;
}
function watchSkipWhy(m: Meeting, u: Utt): string {
  if (isAcceptance(u.text)) return "";
  if (isBackchannel(u.text)) return "맞장구 거름";
  if ([...u.text.replace(/[\s\p{P}]/gu, "")].length > SHORT_CHARS) return "";
  if (looksLikeAnswer(u.text) || isTentative(u.text) || m.pendingCard || touchesConfirmed(m, u.text)) return "";
  if (m.cands.some((c) => c.state === "preparing" || c.state === "ready")) return "";
  return "짧은 말 거름";
}

export function applyWatch(m: Meeting, u: Utt, out: WatchResult, opts: WatchOpts, preId?: string) {
  // 강도 하에선 서두를 게 없으니(손만 듦) "해결됨"으로 거두지 않는다
  // 맞장구("음, 일단 들어보자")는 앞의 어긋남을 바로잡은 말이 아니다
  for (const id of m.intensity === "low" || isBackchannel(u.text) ? [] : out.resolved) {
    const c = m.cands.find((x) => x.actionId === id && (x.state === "preparing" || x.state === "ready"));
    if (c) cancel(m, c, "stale", "대화로 해결됨", "self_repair");
  }

  // 맞장구("음, 일단 들어보자")는 무엇과도 어긋날 수 없다 — watch가 앞 말 때문에 짚는 일이 있었다 (D2 채점)
  if (out.conflict.found && !u.echo && !isBackchannel(u.text)) {
    // 앞부분으로 먼저 시작했으면 설명만 채운다
    const started = m.cands.find((c) => c.uttId === u.id && c.kind === "conflict" && !c.said);
    if (started) {
      started.said = out.conflict.said;
      started.against = out.conflict.against;
    } else onConflict(m, u, out.conflict, preId, false, opts.handOnly);
  } else if (TRAIL.on && out.conflict.found) hold(m, Date.now(), "conflict", u.echo ? "echo_input" : "no_trigger", { uttId: u.id, by: u.echo ? "echo" : "backchannel" });
  // 사건 기록: watch가 어긋남 없다고 함 (뒤의 두 번째 보기가 찾으면 그 나섬이 뒤에 따로 남는다). 같은 코드는 마디마다 사건으로 쌓지 않는다
  else if (TRAIL.on) holdChanged(m, Date.now(), "conflict", u.echo ? "echo_input" : "no_trigger", { uttId: u.id, by: "watch" });
  // 사건 기록: 이 판단에서 합의 카드가 새로 났는지 보려고 카드 수만 떠 둔다 (끄면 안 읽는다)
  const cardsBefore = TRAIL.on ? m.cards.length : 0;

  // 합의 카드는 동의가 실제로 나온 줄("네", "좋아", "그렇게 하자"…)에서만 낸다. 제안하는 줄이면 들고 있다가
  // 다음 한두 마디에 동의가 나오면 그때 낸다 (watch가 제안 줄에서 미리 합의로 보는 일이 잦다)
  const pend = m.pendingCard;
  if (pend && u.id - pend.uttId > 2) m.pendingCard = undefined;
  if (out.agreement.found && out.agreement.to && !u.echo) {
    const same = m.cards.some((c) => c.title === out.agreement.title);
    if (!same) {
      const ev: Evidence[] = [...new Set([...out.agreement.utt_ids, u.id])]
        .map((id) => m.utts.find((x) => x.id === id))
        .filter((x): x is Utt => !!x)
        .map((x) => ({ label: `지금 회의 — ${x.speaker ?? "누군가"}`, quote: x.text }));
      const card: Card = { cardId: `card_${crypto.randomUUID().slice(0, 8)}`, title: out.agreement.title, from: out.agreement.from ?? undefined, to: out.agreement.to, evidence: ev };
      if (isAcceptance(u.text)) {
        m.pendingCard = undefined;
        issueCard(m, card, u);
      } else m.pendingCard = { card, uttId: u.id };
    }
  } else if (m.pendingCard && !u.echo && isAcceptance(u.text)) {
    const { card } = m.pendingCard;
    m.pendingCard = undefined;
    card.evidence.push({ label: `지금 회의 — ${u.speaker ?? "누군가"}`, quote: u.text });
    issueCard(m, card, u);
  }

  // 사건 기록: 이 판단에서 합의 카드가 안 났으면 역할 빈칸과 피드백은 계기가 안 선 것이다 (카드가 나면 watchOwnerGap·watchFeedback이 적는다).
  // 같은 이름의 카드가 이미 있으면 dup. watch가 같은 역할 후보를 냈으면 그 길(onRoleCandidates)이 적으니 여기서는 안 적는다
  if (TRAIL.on && m.cards.length === cardsBefore) {
    const code = u.echo ? "echo_input" : out.agreement.found && out.agreement.to && m.cards.some((c) => c.title === out.agreement.title) ? "dup" : "no_trigger";
    if (!out.roles?.some((r) => r.kind === "owner_gap")) holdChanged(m, Date.now(), "owner_gap", code, { uttId: u.id, by: m.pendingCard?.uttId === u.id ? "pending_card" : "watch" });
    if (!out.roles?.some((r) => r.kind === "feedback")) holdChanged(m, Date.now(), "feedback", code, { uttId: u.id, by: m.pendingCard?.uttId === u.id ? "pending_card" : "watch" });
  }
  // 동의 말인데 watch가 합의를 못 냈으면, 바로 앞 제안 줄과 묶어 한 번 더 본다 (11/10 11차: FB1 합의 카드가 다섯 판 중 두 판만)
  if (!out.agreement.found && !m.pendingCard) agreeRecheck(m, u);
  // watch가 같이 낸 역할 후보를 역할별 길로 (말 규칙이 못 잡는 실제 말투)
  if (out.roles?.length) onRoleCandidates(m, u, out.roles);

  // 부름: 호출어가 있고 모델도 미티에게 한 말로 볼 때만 (3인칭 언급은 거른다)
  const called = opts.wake && !m.answered.has(u.id) && (out.call.addressed || isVocative(u.text));
  if (called && !opts.handled) {
    if (out.call.want === "question" && out.call.question) {
      // 이름이 말 끝에 오는 부름("…미티는 어떻게 생각해요?")은 빠른 길이 아니라 여기로 온다 — 받침말 없이 3.2초 조용했다 (11/10 실제 목소리 r1-share)
      callFiller(m, u);
      queueAnswer(m, { u, mode: "call", question: out.call.question }); // 실패하면 대답 줄이 짧게라도 답한다
    } else if (out.call.want === "speak_pending" && !parseSettingsCommand(u.text, "high") && !parseSettingsCommand(u.text, "low")) {
      // "미티야 끼어들지 마"(이미 하라서 바뀔 게 없는 설정 명령)를 손든 걸 말하라는 뜻으로 읽지 않는다
      const raised = m.cands.find((c) => c.state === "raised");
      if (raised) deliver(m, raised, "respond");
    }
  }
}

// watch(빠른 모델)가 "어긋남 없음"이라 했어도, 확정 항목과 말이 많이 겹치면 verify 모델로 한 번 더 본다.
// 실제 받아쓰기 문장에서 watch가 가끔 놓치는 걸(S7 E2E·재생 평가) 줄이려는 것. 겹치는 게 없으면 부르지 않는다.
export const SECOND_LOOK_MIN = 0.35;
export function secondLookTargets(m: Meeting, text: string): { id: string; line: string; score: number }[] {
  const items = [
    ...[...m.ctx.nodes.values()].filter(isConfirmed).map((n) => ({ id: n.id, line: `${n.title} — ${n.body}` })),
    ...[...m.ctx.facts.values()].map((f) => ({ id: f.id, line: f.text })),
  ];
  return items
    .filter((x) => !m.flagged.has(x.id))
    .map((x) => ({ ...x, score: overlap(text, x.line) }))
    .filter((x) => x.score >= SECOND_LOOK_MIN)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);
}

// 질문·다시 열자는 논의 중인지 (이 말과 바로 앞 세 마디)
export function inReopenTalk(m: Meeting, u: Utt): boolean {
  return m.utts.filter((x) => x.id <= u.id && x.id > u.id - 4).some((x) => isTentative(x.text));
}

export async function secondLook(m: Meeting, u: Utt, handOnly = false, force = false): Promise<void> {
  // 결정을 다시 여는 논의 중엔 다시 보지 않는다 (거기서 놓치는 것보다 잘못 끼어드는 게 더 나쁘다)
  if ((m.ended && !force) || inReopenTalk(m, u) || !canThink(m)) return;
  const targets = secondLookTargets(m, u.text);
  if (!targets.length) return;
  const roll = rolling(m, u.id);
  // 자료 전체(m.ctx.text, 약 7천 토큰)는 안 넣는다: 판단할 항목은 user에 이미 있다. 11/10 통합 멘토링 15분: Sonnet verify 3번이 $0.031, 그중 자료 캐시 쓰기 한 번이 $0.021
  const r = await ask(m, "verify", {
    system: [SECOND_SYSTEM],
    user: `${roll.text}\n\n## 이번 발화\n${uttLine(u)}\n\n## 후보 항목\n${targets.map((t) => `- [${t.id}] ${t.line}`).join("\n")}`,
    maxTokens: 400,
    meety: "conflict",
  });
  record(m, r.stat);
  const vr = parseVerify(r.text);
  const log = m.watchLog.find((x) => x.uttId === u.id);
  if (log) log.second = vr.ok ? `OK ${vr.ids.join(",")}` : "NO";
  if (!vr.ok || (m.ended && !force)) return;
  const ids = vr.ids.filter((id) => targets.some((t) => t.id === id));
  if (!ids.length) return;
  onConflict(m, u, { found: true, node_ids: ids.filter((id) => m.ctx.nodes.has(id)), fact_ids: ids.filter((id) => m.ctx.facts.has(id)), said: "", against: "" }, undefined, true, handOnly);
}

// 제안 꼴 (합의 카드 다시 보기의 앞 줄): "~하죠·~하자·~걸로·~기로·~합시다·~할까요·~어때요", 맡기·날짜 정하기
export const PROPOSAL_SHAPE = /(하|가|두|넣|빼|쓰|보내|찍|만들|보여\s*주|해\s*주|줘|맡)(죠|자)(?=[\s.!?,~]|$)|걸로|기로|합시다|할까요|어때요|하면\s*어때|제가\s*(할|맡)/;
export const STRONG_ACCEPT = /좋아|좋습니다|좋네요|그렇게\s*(하|해|가)|그걸로|그러자|찬성|동의(해|합)|오케이|콜|그래(?![서도야])/;
export function agreeRecheck(m: Meeting, u: Utt) {
  // "네"·"응"만으로는 안 본다(맞장구·진행 대답이 많다). 분명한 동의 말만
  if (u.echo || !isAcceptance(u.text) || !STRONG_ACCEPT.test(u.text)) return;
  if (!canThink(m) || m.ended || !m.roles) return;
  const prev = m.utts.filter((x) => x.id < u.id && !x.echo && !isBackchannel(x.text)).slice(-2).reverse();
  const p = prev.find((x) => !isAcceptance(x.text) && (PROPOSAL_SHAPE.test(x.text) || isTentative(x.text)));
  if (!p) return;
  if (m.cards.some((c) => c.evidence.some((e) => e.quote === p.text || e.quote === u.text))) return; // 이미 카드로 냄
  if (m.cands.some((c) => (c.uttId === p.id || c.uttId === u.id) && c.kind === "conflict" && c.state !== "dropped")) return; // 확정된 것과 어긋난 제안은 합의가 아니다
  m.agreeLog.push({ uttId: u.id, proposalId: p.id });
  void track(m, agreeCheck(m, p, u)).catch((e) => fail(m, "watch", e));
}
async function agreeCheck(m: Meeting, p: Utt, u: Utt): Promise<void> {
  const r = await ask(m, "watch", { system: [AGREE_SYSTEM, m.ctx.text], user: `## 제안\n${uttLine(p)}\n\n## 동의\n${uttLine(u)}`, schema: AgreeOut, maxTokens: 200, meety: "shared" }); // 합의 카드: 역할 빈칸과 피드백이 이어 쓴다
  record(m, r.stat);
  const log = m.agreeLog.find((x) => x.uttId === u.id);
  if (log) log.found = r.out.found;
  if (m.ended || !r.out.found || !r.out.title || !r.out.to || m.cards.some((c) => c.title === r.out.title)) return;
  const ev: Evidence[] = [p, u].map((x) => ({ label: `지금 회의 — ${x.speaker ?? "누군가"}`, quote: x.text }));
  issueCard(m, { cardId: `card_${crypto.randomUUID().slice(0, 8)}`, title: r.out.title, from: r.out.from ?? undefined, to: r.out.to, evidence: ev }, u);
}

export function issueCard(m: Meeting, card: Card, u: Utt) {
  if (m.cards.some((c) => c.title === card.title)) return;
  m.cards.push(card);
  emit(m, { type: "change_card", ...card });
  scheduleChecklist(m);
  watchOwnerGap(m, card, u);
  watchFeedback(m, card, u);
}
