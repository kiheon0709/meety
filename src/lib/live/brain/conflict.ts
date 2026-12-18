// 미티 두뇌: conflict (11/10 meeting.ts에서 나눔, 동작은 그대로 — docs/plan/brain-structure.md)
import crypto from "node:crypto";
import { type ActionKind } from "../contract";
import { evidenceFor, isConfirmed, uttLine, type Utt } from "../context";
import { parseLines, parseVerify, SPEAK_SYSTEM, VERIFY_SYSTEM, type WatchResult } from "../prompts";
import { isEndPhrase, isAcceptance, needsCheck, overlap, splitSentences, stripOpener } from "../rules";
import { voiceOut } from "./state";
import type { Candidate, Meeting } from "./state";
import { ask, emit, fail, record, track } from "./runtime";
import { rolling } from "./memory";
import { inReopenTalk } from "./watch";
import { cancel, conflictSpeech, quiet } from "./speak";
import { tryDeliver } from "./turns";
import { TRAIL, hold, type HoldCode } from "../trail";
import { leanRoute } from "../../ai/lean"; // MEETY_LEAN=conflict_speak일 때만 대사가 싼 모델 하네스 줄로 (lean-models.md 4절)

// 사건 기록: 어긋남 짚기의 참음 (TRAIL.on일 때만 부른다)
const conflictHold = (m: Meeting, code: HoldCode, u: { id: number }, extra?: Record<string, unknown>) => hold(m, Date.now(), "conflict", code, { uttId: u.id, ...extra });

// watch가 근거 id에 이 발화와 전혀 상관없는 결정을 섞는 일이 있다 → 말이 하나도 안 겹치는 id는 뺀다 (겹치는 게 하나라도 있을 때만)
// 어긋남의 근거로 쓸 id: 합의되지 않은 결정(제안·거절된 것)은 뺀다. 남은 게 확정된 것(합의된 결정·날짜가 잡힌 할 일·자료 사실)을
// 하나도 못 짚으면 없음. (E2E day2 10/30: 앞 회의에서 "제안"으로만 남은 "리허설 일요일"을 watch가 짚음 → queued 뒤 verify가 "확정 아님"으로 거둠)
export function confirmedIds(m: Meeting, ids: string[]): string[] {
  const kept = ids.filter((id) => {
    const n = m.ctx.nodes.get(id);
    return n ? n.type !== "decision" || n.status === "agreed" : m.ctx.facts.has(id);
  });
  return kept.some((id) => {
    const n = m.ctx.nodes.get(id);
    return n ? isConfirmed(n) : m.ctx.facts.has(id);
  })
    ? kept
    : [];
}

// "왜" 카드 한 줄: 무엇과 어긋나 보이는지 (소리 전에 화면에 뜬다)
export function conflictWhy(m: Meeting, nodeIds: string[]): string {
  const n = nodeIds.map((id) => m.ctx.nodes.get(id)).find((x) => x && isConfirmed(x));
  if (!n) return "기획 문서와 달라 보여요";
  return n.type === "action" ? "잡아 둔 일정과 달라 보여요" : "지난 회의에서 정한 것과 달라 보여요";
}

export function lineOf(m: Meeting, id: string): string {
  const n = m.ctx.nodes.get(id);
  if (n) return `${n.title} ${n.body}`;
  return m.ctx.facts.get(id)?.text ?? "";
}

// 미리 만든 말은 근거 가운데 이번 말과 가장 많이 겹치는 것의 것으로 (watch가 같은 절의 다른 사실을 앞에 적는 일이 있었다:
// "젯슨 AGX 박스" 말에 "이름은 미티" 말을 꺼냄 — P2 채점 10/30)
export function bestTemplate(m: Meeting, text: string, ids: string[]): string | undefined {
  const withTpl = ids.filter((x) => m.templates.has(x));
  return withTpl.reduce<string | undefined>((best, id) => (best === undefined || overlap(text, lineOf(m, id)) > overlap(text, lineOf(m, best)) ? id : best), undefined);
}

export function pruneIds(m: Meeting, text: string, ids: string[]): string[] {
  const scored = ids.map((id) => ({ id, s: overlap(text, lineOf(m, id)) }));
  const best = Math.max(0, ...scored.map((x) => x.s));
  if (best === 0) return ids;
  // 가장 많이 겹치는 근거의 3분의 1도 안 겹치면 우연히 글자 두어 개가 같은 것 ("디스코드"의 "코드" 등)
  return scored.filter((x) => x.s >= best / 3).map((x) => x.id);
}

export function newCandidate(m: Meeting, u: Utt, kind: ActionKind, fields: Partial<Candidate>): Candidate {
  const c: Candidate = {
    actionId: crypto.randomUUID(),
    kind,
    uttId: u.id,
    state: "preparing",
    said: "",
    against: "",
    nodeIds: [],
    factIds: [],
    sentences: [],
    evidence: [],
    verified: false,
    hold: false,
    queued: false,
    t: { final: u.receivedAt },
    ...fields,
  };
  m.cands.push(c);
  return c;
}

// preId: watch가 "found":true를 냈을 때 먼저 보낸 queued의 actionId (같은 걸로 이어 간다)
// verified: 두 번째로 보기처럼 이미 verify 모델이 맞다고 한 것 (다시 확인하지 않는다)
export const ID_FIX_MIN = 0.1;
// 동의·마무리 말("오케이, 오늘은 여기까지")에 근거와 겹치는 글이 하나도 없으면 그 말이 아니라 앞 말을 다시 짚는 것
// (다이얼 2 N1: 손든 "녹음 병행" 어긋남을 마무리 말에서 다른 근거 id로 또 손듦)
export function echoesEarlier(m: Meeting, u: Utt, ids: string[]): boolean {
  return (isAcceptance(u.text) || isEndPhrase(u.text)) && ids.every((id) => overlap(u.text, lineOf(m, id)) === 0);
}

export function onConflict(m: Meeting, u: Utt, conflict: WatchResult["conflict"], preId?: string, verified = false, handOnly = false) {
  if (!m.roles.conflict) return void (TRAIL.on && conflictHold(m, "role_off", u));
  // 같은 결정을 또 짚지 않는다(이미 말했거나 손든 것은 근거에서 뺀다). 남은 근거가 없으면 안 한다.
  // (watch가 이미 짚은 결정을 같이 적는 일이 잦다 — 그걸로 새 어긋남까지 버리면 안 된다)
  let kept = pruneIds(m, u.text, confirmedIds(m, [...conflict.node_ids, ...conflict.fact_ids]).filter((id) => !m.flagged.has(id)));
  if (echoesEarlier(m, u, kept)) return void (TRAIL.on && conflictHold(m, "dup", u, { why: "echoes_earlier" }));
  // watch가 적은 근거가 이번 말과 글자 하나 안 겹치면 id를 잘못 적었을 수 있다 → 확정된 것 가운데 가장 많이 겹치는 것으로 바꾼다
  // (P2: "젯슨 AGX 박스" 말에 자료의 맨 끝 사실 #52를 적음. 맞는 건 #46 "Jetson AGX 박스는 쓰지 않기로", 겹침 0.14)
  if (kept.length && kept.every((id) => overlap(u.text, lineOf(m, id)) === 0)) {
    const alt = [...[...m.ctx.nodes.values()].filter(isConfirmed).map((n) => n.id), ...m.ctx.facts.keys()]
      .filter((id) => !m.flagged.has(id))
      .map((id) => ({ id, s: overlap(u.text, lineOf(m, id)) }))
      .filter((x) => x.s >= ID_FIX_MIN)
      .sort((a, b) => b.s - a.s)
      .slice(0, 2)
      .map((x) => x.id);
    if (alt.length) kept = alt;
  }
  const nodeIds = kept.filter((id) => m.ctx.nodes.has(id));
  const factIds = kept.filter((id) => m.ctx.facts.has(id));
  const ids = [...nodeIds, ...factIds];
  // 근거가 하나도 안 남음: 확정된 것이 없으면(합의 전 제안·거절된 안뿐) proposal_only, 확정된 것이 이미 짚은 것뿐이면 dup
  if (!ids.length) return void (TRAIL.on && conflictHold(m, confirmedIds(m, [...conflict.node_ids, ...conflict.fact_ids]).length ? "dup" : "proposal_only", u));
  // 같은 근거로 준비 중이거나, 방금(30초 안) 말했거나 손든 게 있으면 또 안 만든다 (묶음과 부름이 겹칠 때 둘 다 나오던 것)
  const recent = (c: Candidate) => (c.state === "raised" || c.state === "spoken") && !!c.t.delivered && Date.now() - c.t.delivered < 30_000;
  const busyWith = m.cands.some((c) => (c.state === "preparing" || c.state === "ready" || c.state === "delivering" || recent(c)) && [...c.nodeIds, ...c.factIds].some((x) => ids.includes(x)));
  if (busyWith) return void (TRAIL.on && conflictHold(m, "dup", u, { why: "busy_with" }));
  // 1:1에서 이 말에 이미 대답했으면(대답이 어긋남도 짚음) 또 안 만든다
  if (m.solo && m.cands.some((c) => c.uttId === u.id && c.kind === "answer")) return void (TRAIL.on && conflictHold(m, "post_answer", u));
  // 같은 발화로 partial에서 이어 쓴 어긋남이 이미 있으면 final watch가 근거 id를 달리 적어도 또 안 만든다 (AV: 같은 말에 손들기 두 번)
  if (m.cands.some((c) => c.viaPartial && c.uttId === u.id && c.state !== "dropped")) return void (TRAIL.on && conflictHold(m, "dup", u, { why: "via_partial" }));

  // 묶음에서 나온 건 이미 몇 마디 지난 말이라 "주제 넘어감"으로 거두지 않고 확인 뒤 손든다
  const c = newCandidate(m, u, "conflict", { said: conflict.said, against: conflict.against, nodeIds, factIds, handOnly, ...(handOnly ? { staleAfter: 99 } : {}), ...(preId ? { actionId: preId, queued: true } : {}) });
  c.t.detect = Date.now();
  c.evidence = evidenceFor(m.ctx, nodeIds, factIds);
  const tplId = bestTemplate(m, u.text, ids);
  if (!quiet(m) && !preId && !handOnly) {
    c.queued = true;
    emit(m, { type: "queued", actionId: c.actionId, kind: c.kind, preview: tplId ? m.templates.get(tplId)! : (c.evidence[0]?.label ?? "확정된 것과 다른 말이 나왔어요"), why: conflictWhy(m, nodeIds), evidence: c.evidence.slice(0, 1) });
  }
  if (tplId) {
    // 빠른 길: 미리 만든 말로 바로 준비. 근거 확인은 뒤에서 하고, 아니라고 하면 말하기 전이면 거둔다
    c.sentences = [m.templates.get(tplId)!];
    c.t.template = true;
    // 이 말이나 바로 앞 몇 마디가 질문·다시 열자는 논의면, 그 논의 속 찬성·반대 말일 수 있다 → 확인을 기다린다
    // 안 끝난 말·무언가를 부정하는 말도 watch가 헷갈리기 쉬워서 확인을 기다린다.
    // 고른 근거가 이번 말과 글자 하나 안 겹치면 watch가 id를 잘못 적었을 수 있다 → 확인이 근거를 고쳐 줄 때까지 기다린다
    // (P2 채점: "젯슨 AGX 박스" 말에 근거로 "이름은 미티" 사실만 적어 그 말을 꺼냄)
    c.hold = inReopenTalk(m, u) || needsCheck(u.text) || overlap(u.text, lineOf(m, tplId)) === 0;
    // 확인 글은 말하기 전에 만든다 (먼저 말해 버리면 "미티가 이미 한 말"에 자기 말이 들어가 "이미 짚음"으로 버려진다)
    if (verified) c.verified = true;
    else void track(m, verifyInBackground(m, c)).catch((e) => fail(m, "verify", e));
    markReady(m, c);
  } else {
    void track(m, prepare(m, c)).catch((e) => {
      drop(m, c, "준비 실패", "judge_failed"); // 사건 기록: 후보의 끝 상태 (fail이 남기는 것에는 발화 번호가 없다)
      fail(m, "prepare", e);
    });
  }
}

export function markReady(m: Meeting, c: Candidate) {
  c.state = "ready";
  c.t.ready = Date.now();
  voiceOut(m, { type: "prepare", actionId: c.actionId, kind: c.kind, sentences: c.kind === "conflict" ? conflictSpeech(m, c.sentences, c.respoken) : c.sentences });
  tryDeliver(m);
}

// code: 사건 기록의 까닭 코드 (주면 그 후보 역할의 참음으로 적는다)
export function drop(m: Meeting, c: Candidate, note: string, code?: HoldCode) {
  const shown = c.queued;
  c.state = "dropped";
  c.note = note;
  if (shown) emit(m, { type: "cancel", actionId: c.actionId, reason: "stale", note });
  if (TRAIL.on && code && c.kind === "conflict") hold(m, Date.now(), "conflict", code, { actionId: c.actionId, uttId: c.uttId });
}

export function conflictPrompt(m: Meeting, c: Candidate): string {
  const roll = rolling(m, c.uttId);
  const target = m.utts.find((u) => u.id === c.uttId)!;
  return `${roll.text}\n\n## 방금 발화\n${uttLine(target)}\n\n## 미티가 본 어긋남\n발화: ${c.said || target.text}\n확정된 것: ${c.against || c.evidence.map((e) => e.label).join(" / ")}\n근거 id: ${[...c.nodeIds, ...c.factIds].join(", ")}`;
}

export async function runVerify(m: Meeting, c: Candidate, after: string): Promise<ReturnType<typeof parseVerify>> {
  const t0 = Date.now();
  const r = await ask(m, "verify", { system: [VERIFY_SYSTEM, m.ctx.text], user: `${conflictPrompt(m, c)}\n\n## 그 뒤 대화\n${after}\n\n정말 끼어들어도 되는지 확인해라.`, maxTokens: 800, meety: "conflict" });
  record(m, r.stat);
  c.t.verifyMs = Date.now() - t0;
  return parseVerify(r.text);
}

export function refineIds(m: Meeting, c: Candidate, ids: string[]) {
  const nodeIds = ids.filter((id) => m.ctx.nodes.has(id));
  const factIds = ids.filter((id) => m.ctx.facts.has(id));
  if (!nodeIds.length && !factIds.length) return;
  c.nodeIds = nodeIds;
  c.factIds = factIds;
  c.evidence = evidenceFor(m.ctx, nodeIds, factIds);
}

export async function verifyInBackground(m: Meeting, c: Candidate): Promise<void> {
  const vr = await runVerify(m, c, "(아직 없음)");
  c.t.verifyOk = vr.ok;
  if (!vr.ok) {
    if (c.state === "ready" || c.state === "preparing") return drop(m, c, `확인에서 버림: ${vr.reason}`, "check_fail");
    if (c.state === "raised") return cancel(m, c, "stale", `확인에서 버림: ${vr.reason}`, "check_fail");
    c.t.lateNo = true;
    c.note = `말한 뒤 확인에서 아니라고 함: ${vr.reason}`;
    return;
  }
  if (c.state === "ready") {
    refineIds(m, c, vr.ids);
    // 확인이 근거를 좁혔는데 미리 고른 말이 빠진 근거 것이면, 아직 말하기 전이니 맞는 말로 바꾼다
    const ids = [...c.nodeIds, ...c.factIds];
    const tpl = c.t.template && bestTemplate(m, m.utts.find((u) => u.id === c.uttId)?.text ?? "", ids);
    if (tpl && m.templates.get(tpl) !== c.sentences[0]) {
      c.sentences = [m.templates.get(tpl)!];
      voiceOut(m, { type: "prepare", actionId: c.actionId, kind: c.kind, sentences: conflictSpeech(m, c.sentences) });
    }
  }
  c.verified = true;
  tryDeliver(m);
}

// 느린 길: 대사와 근거 확인을 같이 돌린다 (지연은 둘 중 긴 쪽)
export async function prepare(m: Meeting, c: Candidate): Promise<void> {
  const base = conflictPrompt(m, c);
  const [sp, vr] = await Promise.all([
    ask(m, "speak", { system: [SPEAK_SYSTEM, m.ctx.text], user: `${base}\n\n끼어들 말을 1~2문장으로.`, maxTokens: 800, ...leanRoute("conflict_speak"), meety: "conflict" }).then((r) => {
      record(m, r.stat);
      return r;
    }),
    runVerify(m, c, "(아직 없음)"),
  ]);
  c.t.verifyOk = vr.ok;
  if (c.state !== "preparing") return; // 그 사이 취소됨
  if (!vr.ok) return drop(m, c, `확인에서 버림: ${vr.reason}`, "check_fail");
  refineIds(m, c, vr.ids);
  c.sentences = parseLines(sp.text)
    .lines.map(stripOpener)
    .filter(Boolean)
    .flatMap(splitSentences)
    .slice(0, 1); // 둘째 문장은 되묻는 말(conflictSpeech)
  if (!c.sentences.length || !c.evidence.length) return drop(m, c, "대사나 근거가 비었음", "model_none");
  c.verified = true;
  markReady(m, c);
}
