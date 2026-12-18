// 미티 두뇌: turns (11/10 meeting.ts에서 나눔, 동작은 그대로 — docs/plan/brain-structure.md)
import { GAP_MS, type Intensity, type RoleKind, type UtteranceReq } from "../contract";
import { INTENSITY_DIAL, profileOf, resolveRoles, usedBudget, voiceAllowed, VOICE_COST } from "../roles";
import { uttLine } from "../context";
import { isBackchannel, isUnfinished, stripOpener } from "../rules";
import { GAP_FRESH_MS, STALE_AFTER, TIMING } from "./state";
import type { Candidate, Meeting } from "./state";
import { emit, fail, track } from "./runtime";
import { latestId, latestReal, latestRealId } from "./memory";
import { flushBatch } from "./watch";
import { startResearch, startSuggest } from "./team-roles";
import { markReady, newCandidate, runVerify } from "./conflict";
import { cancel, chan, deliver, frontReady, quiet, raise } from "./speak";
import { preOnGap } from "./answer";
import { agentGap } from "./proactive";
import { webGapTick } from "./web";
import { TRAIL, isTrailRole, step, wait } from "../trail";
import { FLOOR, floorShadow } from "../floor-shadow";
import { GROUND, carryGround } from "../ground-shadow";

export function budgetState(m: Meeting): { used: number; limit: number; windowMin: number } {
  const windowMin = m.budget?.windowMin ?? 10;
  return { used: usedBudget(m.voiceLedger, Date.now(), windowMin), limit: m.budget?.voicePer10Min ?? Infinity, windowMin };
}

export function emitBudget(m: Meeting) {
  emit(m, { type: "budget", ...budgetState(m) });
}

// 예산이 남았는지 (그림자 모드 역할은 예산을 안 쓴다)
export function canSpend(m: Meeting, c: Candidate): boolean {
  return m.shadow.has(c.kind as RoleKind) || voiceAllowed(c.kind, budgetState(m).used, m.budget);
}

// 말할 만큼 끊겼다고 볼 gap 길이: 강도 기준, 단 마지막 말이 안 끝난 것 같으면 1500
export function neededGap(m: Meeting): number {
  if (quiet(m)) return Infinity;
  const last = latestReal(m);
  return last && isUnfinished(last.text) ? 1500 : GAP_MS[m.intensity === "low" ? "mid" : m.intensity];
}

export function silentEnough(m: Meeting): boolean {
  if (quiet(m)) return false;
  const g = m.lastGap;
  return !!g && g.afterId >= latestRealId(m) && g.ms >= neededGap(m) && Date.now() - g.at < GAP_FRESH_MS && m.lastSpeechAt < g.at;
}

// 대사가 준비됐거나 확인이 끝났을 때: 강도 하면(확인 뒤) 손들기, 아니면 이미 충분히 조용할 때 바로 말하기
// 발언권 문 그림자(MEETY_FLOOR=shadow)는 지금 코드가 정한 것 옆에서 같은 순간을 floor.ts로 견주기만 한다 (floor-shadow.ts)
export function tryDeliver(m: Meeting) {
  const c = frontReady(m);
  if (!c) return;
  if (c.hold && !c.verified) return void verifyWait(m, c, "tryDeliver");
  if (quiet(m) || chan(m, c.kind) === "hand" || c.handOnly) {
    if (FLOOR.mode === "shadow") floorShadow.tryDeliver(m, c, c.verified ? "hand" : "wait");
    if (c.verified) raise(m, c, TRAIL.on && quiet(m) && chan(m, c.kind) !== "hand" ? "muted" : undefined);
    return;
  }
  if (silentEnough(m)) void speakFront(m, "ready");
  else if (FLOOR.mode === "shadow") floorShadow.tryDeliver(m, c, "wait");
}

// 확인이 끝나야 말할 애매한 말(c.hold)이 아직 확인 전이라 안 낸다. 사건 기록에는 판정이 아닌 기다림(wait) verify_pending으로.
// 확인이 끝날 때까지 틱마다 불리니 wait가 후보마다 한 번만 적는다. 그 후보의 끝 판정은 확인 뒤에 따로 남는다
function verifyWait(m: Meeting, c: Candidate, site: "tryDeliver" | "speakFront") {
  if (TRAIL.on && isTrailRole(c.kind)) wait(m, Date.now(), c.kind, "verify_pending", { actionId: c.actionId, uttId: c.uttId, at: site });
  if (FLOOR.mode === "shadow") floorShadow[site](m, c, "wait");
}

// 확장: 화면이 음성 서버 speech_start를 넘겨주면, 그 뒤로는 침묵이 끝난 걸로 본다
export function onSpeechStart(m: Meeting) {
  m.lastSpeechAt = Date.now();
}

// gap은 같은 after_id의 final보다 먼저 올 수 있다 → 기억해 두고, final 뒤 대사가 준비되면 tryDeliver가 "이미 조용했다"로 본다
export function onGap(m: Meeting, afterId: number, ms: number) {
  if (m.ended) return;
  m.lastGap = { afterId, ms, at: Date.now() };
  m.lastSpeechAt = 0;
  preOnGap(m, afterId, ms);
  webGapTick(m, afterId, ms);
  // 제안: 아이디어를 찾는 말 뒤 1.5초 + suggestWaitMs 동안 아무도 말이 없으면 거든다
  const sp = m.suggestPending;
  if (sp && sp.uttId === afterId && ms >= 1500 && afterId === latestId(m)) {
    setTimeout(() => {
      if (m.ended || m.suggestPending !== sp || latestId(m) !== sp.uttId) return;
      m.suggestPending = undefined;
      const u = m.utts.find((x) => x.id === sp.uttId);
      if (u) startSuggest(m, u, sp.text);
    }, TIMING.suggestWaitMs);
  }
  // 묶음 판단: 긴 침묵이면 모은 걸 본다
  // 0.8초 쉼이면 푼다 (11/10 8차): 1.5초를 기다렸더니 통합 A 마지막 두 판에서 다음 말이 0.9초 만에 시작돼 1.5초 gap이 끝내 안 왔고,
  // "그래, 그걸로 하자."(합의 카드)와 "붙여넣기만"(손들기)이 회의 끝에야 판단됐다. 묶음은 그래도 줄마다 batchGate로 거르니 판단 수는 같다
  if (ms >= TIMING.batchGapMs && m.batch.length && afterId >= m.batch[m.batch.length - 1].id) flushBatch(m);
  // 물음 뒤 1.5초 조용하면, 아는 사람이 답할 틈을 1.5초 더 준 뒤(약 3초) 찾아본다. 그 사이 말이 나오면 checkResearch가 처리
  const rp = m.researchPending;
  if (rp && rp.uttId === afterId && ms >= 1500 && afterId === latestId(m)) {
    setTimeout(() => {
      if (m.ended || m.researchPending !== rp || latestId(m) !== rp.uttId) return;
      m.researchPending = undefined;
      startResearch(m, rp);
    }, TIMING.researchWaitMs);
  }
  agentGap(m, afterId, ms);
  // 사건 기록: 준비된 말이 있는데 이 쉼으로는 말하지 않음 (뒤에 새 말이 있거나 쉼이 짧음)
  if (afterId < latestRealId(m)) return void gapWait(m, "speaking");
  if (quiet(m)) return void gapWait(m, "muted");
  if (ms < neededGap(m)) return void gapWait(m, "speaking");
  void speakFront(m, "gap");
}

function gapWait(m: Meeting, code: "speaking" | "muted") {
  if (TRAIL.on) gapHold(m, code);
  if (FLOOR.mode === "shadow") {
    const c = frontReady(m);
    if (c) floorShadow.onGap(m, c);
  }
}

function gapHold(m: Meeting, code: "speaking" | "muted") {
  const c = frontReady(m);
  if (c && isTrailRole(c.kind)) wait(m, Date.now(), c.kind, code, { actionId: c.actionId, uttId: c.uttId, at: "gap" }); // 판정이 아닌 기다림
}

// 쿨다운을 셀 때: 어긋남은 어긋남을 말로 짚은 때부터만, 다른 역할은 지금처럼 마지막으로 스스로 꺼낸 말(제안 빼고)부터.
// 11/10 시나리오 A e2e: 엉뚱한 카드에 담당 묻기(owner_gap)가 먼저 소리로 나가자, 1.7초 뒤 확인을 마친 디스코드 어긋남이 그 쿨다운에 걸려 손들기로 밀렸다
export function cooldownFrom(m: Meeting, c: Candidate): number {
  if (c.kind !== "conflict") return m.lastConflictAt;
  return Math.max(0, ...m.cands.filter((x) => x.kind === "conflict" && x.state === "spoken" && x.t.delivered && !x.cooldownReturned).map((x) => x.t.delivered!));
}

// 대기열 맨 앞 후보를 말한다. 만든 뒤 대화가 더 있었으면 그 대화로 한 번 더 확인한다.
export async function speakFront(m: Meeting, via: "gap" | "ready"): Promise<void> {
  const c = frontReady(m);
  if (!c) return;
  if (c.hold && !c.verified) return verifyWait(m, c, "speakFront");
  // 손들기 채널이거나, 방금 짚었거나, 팀이 켠 상한을 다 썼으면 말하지 않고 (확인 뒤) 손만 든다 — 채널 사다리 소리 → 손들기
  // 사람이 직접 청한 말(c.asked)은 쉼(쿨다운)과 팀 소리 상한에 안 걸린다 — 물었는데 답을 손들기로 미루면 안 된다 (11/14)
  if (chan(m, c.kind) === "hand" || c.handOnly || (!c.asked && (Date.now() - cooldownFrom(m, c) < TIMING.cooldownMs * m.profile.cooldownScale || !canSpend(m, c)))) {
    if (FLOOR.mode === "shadow") floorShadow.speakFront(m, c, c.verified ? "hand" : "wait");
    if (c.verified) raise(m, c, TRAIL.on && chan(m, c.kind) !== "hand" && !c.handOnly ? (Date.now() - cooldownFrom(m, c) < TIMING.cooldownMs * m.profile.cooldownScale ? "cooldown" : "cap") : undefined);
    return;
  }
  const newer = m.utts.filter((u) => u.id > c.uttId && !u.echo && !isBackchannel(u.text));
  // 어긋남이 아닌 역할(담당 묻기·피드백)은 감지기가 이어진 말을 보고 스스로 거둔다 → 다시 확인하지 않는다
  if (!newer.length || c.kind !== "conflict") {
    if (FLOOR.mode === "shadow") floorShadow.speakFront(m, c, "sound");
    return deliver(m, c, via);
  }
  // 다시 확인은 문 밖이다 (그림자는 소리로 가려는 결정으로 센다)
  if (FLOOR.mode === "shadow") floorShadow.speakFront(m, c, "reverify");
  c.state = "delivering";
  try {
    const out = await track(m, runVerify(m, c, newer.map(uttLine).join("\n")));
    if (c.state !== "delivering") return;
    if (!out.ok) {
      if (FLOOR.mode === "shadow") floorShadow.afterVerify(m, c, "drop");
      return cancel(m, c, "stale", `다시 확인에서 버림: ${out.reason}`, "check_fail");
    }
    c.verified = true;
    if (latestRealId(m) !== newer[newer.length - 1].id) {
      c.state = "ready"; // 확인하는 사이 또 누가 말함 → 다음 gap에
      if (TRAIL.on) wait(m, Date.now(), "conflict", "speaking", { actionId: c.actionId, uttId: c.uttId, at: "verify" });
      if (FLOOR.mode === "shadow") floorShadow.afterVerify(m, c, "wait");
      return;
    }
    if (FLOOR.mode === "shadow") floorShadow.afterVerify(m, c, "sound");
    deliver(m, c, via);
  } catch (e) {
    c.state = "ready";
    fail(m, "verify", e);
  }
}

// 미티가 말하다 끊김 (/barge {id, playedMs}). 누가 끊었는지는 같은 id의 utterance.barge로 나중에 온다 (계약 BargeVerdict — 끊는 0.35초엔 목소리 지문이 없다).
//   member·unsure → 끊김 인정 (못 한 문장은 cancel.rest로 자막 이어쓰기)
//   other, 또는 bargeWaitMs 안에 그 id의 말이 안 옴(기침·잡음·빈 받아쓰기) → 재생 2초 미만이었으면 다음 침묵에 남은 문장을 한 번 더 말한다
export const RESPEAK_UNDER_MS = 2000;
export const MS_PER_CHAR = 160; // 미티 말 빠르기 (채점 스크립트와 같은 값)
// 끊긴 말 고르기: 화면이 지금 틀던 actionId를 주면 그것(계약 제안 BargeReq.actionId). 없으면 화면 줄을 흉내 —
// 보낸 차례대로 줄 서서 하나씩 튼다(각 글자 수 × MS_PER_CHAR)고 보고 지금 틀고 있을 말. "가장 최근에 보낸 말"로 고르면
// urgent를 말하던 중 끊겨도 그 뒤에 보낸 ack를 끊은 걸로 쳐서 다시 말하기·playedMs가 엉뚱한 말에 붙었다(S6)
export function cutCandidate(m: Meeting, actionId?: string): Candidate | undefined {
  if (actionId) return m.cands.find((c) => c.actionId === actionId && c.state === "spoken");
  const recent = m.cands.filter((c) => c.state === "spoken" && c.t.delivered && Date.now() - c.t.delivered < 30_000).sort((a, b) => a.t.delivered! - b.t.delivered!);
  let end = 0;
  let playing: Candidate | undefined;
  for (const c of recent) {
    const start = Math.max(c.t.delivered!, end);
    end = start + c.sentences.join("").length * MS_PER_CHAR;
    if (start <= Date.now()) playing = c; // 지금보다 먼저 시작했을 말 가운데 가장 나중 것
  }
  return playing;
}

export function onBarge(m: Meeting, playedMs?: number, bargeId?: number, actionId?: string) {
  m.lastSpeechAt = Date.now(); // 사람이 말을 시작했다 → 다음 gap 전엔 조용하지 않다
  const last = cutCandidate(m, actionId);
  if (!last) return;
  // 재생된 만큼의 문장은 뺀다 (재생 시간을 모르면 전부 남은 걸로)
  let chars = (playedMs ?? 0) / MS_PER_CHAR;
  const rest = last.sentences.filter((x) => (chars -= x.length) < 0);
  const canRespeak = playedMs !== undefined && playedMs < RESPEAK_UNDER_MS && VOICE_COST[last.kind] !== undefined && !last.respoken && rest.length > 0;
  if (FLOOR.mode === "shadow" && isTrailRole(last.kind)) floorShadow.onBarge(m, last, canRespeak ? "wait" : "drop");
  last.state = "cancelled";
  last.note = canRespeak ? "끊김 — 누가 끊었는지 보고 다시 말할지 정함" : "barge_in";
  emit(m, { type: "cancel", actionId: last.actionId, reason: "barge_in", note: last.note, ...(rest.length ? { rest } : {}) });
  // 사건 기록: 이 후보는 deliver에서 소리 나섬으로 이미 끝 상태를 적었다 (후보마다 끝 상태 하나, target.md 6절). 끊김은 판정이 아닌 단계로만
  if (TRAIL.on && isTrailRole(last.kind)) step(m, Date.now(), last.kind, "barge_in", { actionId: last.actionId, uttId: last.uttId, respeak: canRespeak });
  if (!canRespeak) return;
  clearTimeout(m.pendingBarge?.timer);
  const pb: NonNullable<Meeting["pendingBarge"]> = { cand: last, rest, bargeId };
  // 끊은 말이 안 오면(기침·잡음) 남이 끊은 것과 같게 본다
  pb.timer = setTimeout(() => {
    if (m.pendingBarge !== pb || m.ended) return;
    m.pendingBarge = undefined;
    respeak(m, pb.cand, pb.rest, "끊은 말이 안 옴(잡음)");
  }, TIMING.bargeWaitMs);
  m.pendingBarge = pb;
}

// 끊은 말(utterance.barge)이 오면 판정대로
export function settleBarge(m: Meeting, id: number, verdict: UtteranceReq["barge"]) {
  const pb = m.pendingBarge;
  if (!pb) return;
  // /barge가 id 없이 왔으면 끊은 뒤 처음 온 말로 판정한다
  if (pb.bargeId !== undefined && pb.bargeId !== id) return;
  clearTimeout(pb.timer);
  m.pendingBarge = undefined;
  if (verdict === "other") respeak(m, pb.cand, pb.rest, "등록 안 된 목소리가 끊음");
  else pb.cand.note = `끊김 인정 (${verdict ?? "판정 없음"})`;
}

// 남은 문장을 새 후보로 (한 번만). 쓴 예산·쿨다운은 돌려준다. 다음 침묵에 끊고 들어온 말까지 보고 다시 확인한다
export function respeak(m: Meeting, last: Candidate, rest: string[], why: string) {
  const i = m.voiceLedger.findIndex((x) => x.at === last.t.delivered);
  if (i >= 0) m.voiceLedger.splice(i, 1);
  m.lastConflictAt = last.prevConflictAt ?? 0;
  last.cooldownReturned = true;
  const u = m.utts.find((x) => x.id === last.uttId) ?? m.utts[m.utts.length - 1];
  const sentences = rest.map(stripOpener).filter(Boolean);
  if (!u || !sentences.length) return;
  const again = newCandidate(m, u, last.kind, { said: last.said, against: last.against, nodeIds: last.nodeIds, factIds: last.factIds, sentences, evidence: last.evidence, verified: true, respoken: true, staleAfter: (last.staleAfter ?? STALE_AFTER) + 2 });
  again.why = last.why;
  if (GROUND.mode === "shadow") carryGround.copy(last, again); // 근거 검사 그림자: 처음 후보에 실은 근거와 찾기 결과를 다시 말하는 후보로 (세지 않는 칸)
  again.note = why;
  for (const x of [...last.nodeIds, ...last.factIds]) m.flagged.delete(x);
  again.queued = true;
  emit(m, { type: "queued", actionId: again.actionId, kind: again.kind, preview: again.sentences[0] ?? "", why: again.why, evidence: again.evidence.slice(0, 1) });
  markReady(m, again);
}

// 손든 것을 화면에서 수락하면 같은 actionId로 말한다
export function onRespond(m: Meeting, actionId: string, accept: boolean): boolean {
  const c = m.cands.find((x) => x.actionId === actionId && x.state === "raised");
  if (!c) return false;
  if (accept) {
    if (FLOOR.mode === "shadow") floorShadow.onRespond(m, c);
    deliver(m, c, "respond");
  } else cancel(m, c, "dismissed", undefined, "dismissed");
  return true;
}

// 다이얼을 바꾼다: 채널·강도·쿨다운·리듬이 같이 바뀐다. 손들기 채널이 된 준비된 말은 손으로 내린다
export function applyDial(m: Meeting, participation: number, intensity?: Intensity) {
  m.profile = profileOf(participation);
  m.participation = m.profile.participation;
  m.intensity = intensity ?? m.profile.intensity;
  m.roles = resolveRoles(m.profile, m.rolesOverride);
  if (m.profile.rhythm !== "batch") flushBatch(m);
  for (const c of m.cands.filter((x) => x.state === "ready" && VOICE_COST[x.kind] !== undefined && x.verified)) {
    const up = quiet(m) || chan(m, c.kind) === "hand";
    if (FLOOR.mode === "shadow") floorShadow.applyDial(m, c, up ? "hand" : "keep");
    if (up) raise(m, c, TRAIL.on && quiet(m) ? "muted" : undefined);
  }
}

// 말로 하는 설정("끼어들지 마"·"적극적으로")은 강도로 오고, 다이얼도 그 강도의 값으로 옮긴다 (low 2 · mid 5 · high 7)
export function setIntensity(m: Meeting, intensity: Intensity, by: string) {
  m.quietAsked = intensity === "low";
  applyDial(m, INTENSITY_DIAL[intensity], intensity);
  emit(m, { type: "settings", intensity, by, participation: m.participation });
}

// 화면 슬라이더로 다이얼을 바꿈. 올리는 건(더 끼어들게) 강도 올리기처럼 confirmed + 회의 열쇠가 있어야 한다 (S9 V5)
export function onParticipation(m: Meeting, participation: number, confirmed: boolean, opts: { token?: string; by?: string } = {}): { applied: boolean; needConfirm: boolean } {
  const by = opts.by ?? "screen";
  const p = Math.max(0, Math.min(10, Math.round(participation)));
  if (p > m.participation && !(confirmed && opts.token === m.controlToken)) {
    emit(m, { type: "settings", intensity: m.intensity, by, participation: m.participation, pendingConfirm: profileOf(p).intensity });
    return { applied: false, needConfirm: true };
  }
  if (p !== m.participation) {
    applyDial(m, p);
    emit(m, { type: "settings", intensity: m.intensity, by, participation: m.participation });
  }
  return { applied: true, needConfirm: false };
}

// 화면에서 역할별 켜고 끄기 (호스트 화면, POST /settings {roles}). 다이얼이 바뀌어도 지키는 rolesOverride에 더한다.
// 끈 역할의 아직 안 낸 말·든 손은 거둔다. 11/10 역할 점검 전엔 라우트가 roles를 안 읽어서 회의 중 켜고 끄기가 두뇌에 안 닿았다
export function onRoles(m: Meeting, roles: Partial<Record<RoleKind, boolean>>, by = "screen") {
  m.rolesOverride = { ...m.rolesOverride, ...roles };
  m.roles = resolveRoles(m.profile, m.rolesOverride);
  for (const c of m.cands) if (roles[c.kind as RoleKind] === false && (c.state === "preparing" || c.state === "ready" || c.state === "raised")) cancel(m, c, "dismissed", "역할 끔", "role_off");
  emit(m, { type: "settings", intensity: m.intensity, by, participation: m.participation, roles: { ...m.rolesOverride } });
}

// 화면에서 바꿈. 올리는 건 confirmed=true와 화면만 아는 controlToken이 같이 있어야 한다 (S9 V5)
export function onSettings(m: Meeting, intensity: Intensity, confirmed: boolean, opts: { token?: string; by?: string } = {}): { applied: boolean; needConfirm: boolean } {
  const by = opts.by ?? "screen";
  const order: Intensity[] = ["low", "mid", "high"];
  const up = order.indexOf(intensity) > order.indexOf(m.intensity);
  if (up && !(confirmed && opts.token === m.controlToken)) {
    emit(m, { type: "settings", intensity: m.intensity, by, pendingConfirm: intensity });
    return { applied: false, needConfirm: true };
  }
  if (intensity !== m.intensity) setIntensity(m, intensity, by);
  return { applied: true, needConfirm: false };
}
