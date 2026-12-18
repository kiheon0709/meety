// 미티 두뇌: runtime (11/10 meeting.ts에서 나눔, 동작은 그대로 — docs/plan/brain-structure.md)
import type { z } from "zod";
import type { ModelRole } from "../contract";
import { type ActionKind, type MeetingInfo, type RoleKind } from "../contract";
import { call, classifyError, MEETY_TAGS, type CallInput, type CallResult, type CallStat, type FailKind, type MeetyTag } from "../llm";
import { TIMING } from "./state";
import type { Health, HealthState, Meeting, OutEvent, StatusEvent } from "./state";
import { scrubEvent } from "./speak";
import { sleep } from "./answer";
import { openMeeting } from "./proactive";
import { OPENING, openingRuled, startOpeningRule, startOpeningShadow } from "../opening";
import { budgetState } from "./turns";
import { errForLog } from "../../../server/log";
import { TRAIL, hold, type TrailRole } from "../trail";

// ── 이벤트 ───────────────────────────────────────────────
// 그림자 모드 역할의 행동(할 말 알림·말·손들기·카드·사설·거둠)은 내보내지 않고 shadowLog에만 남긴다
export const ACTION_EVENTS = new Set(["queued", "prepare", "speak", "hand_raise", "show", "private", "cancel"]);
export function shadowKind(m: Meeting, ev: OutEvent): ActionKind | undefined {
  if (!m.shadow.size || !ACTION_EVENTS.has(ev.type) || !("actionId" in ev) || ev.actionId === "templates") return;
  const kind = "kind" in ev ? ev.kind : m.cands.find((c) => c.actionId === ev.actionId)?.kind;
  return kind && m.shadow.has(kind as RoleKind) ? kind : undefined;
}

export function emit(m: Meeting, ev: OutEvent) {
  ev = scrubEvent(m, ev);
  const sk = shadowKind(m, ev);
  if (sk) {
    const c = "actionId" in ev ? m.cands.find((x) => x.actionId === ev.actionId) : undefined;
    const text = ev.type === "speak" ? ev.text : ev.type === "hand_raise" || ev.type === "queued" ? ev.preview : ev.type === "private" ? ev.text : ev.type === "cancel" ? (ev.note ?? ev.reason) : ev.type === "prepare" ? ev.sentences.join(" ") : "";
    m.shadowLog.push({ at: Date.now(), uttId: c?.uttId, kind: sk, would: ev.type, text });
    return;
  }
  m.events.push({ at: Date.now(), ev });
  for (const s of m.subs) s(ev);
}

export function subscribe(m: Meeting, fn: (ev: OutEvent) => void): () => void {
  m.subs.add(fn);
  // 화면이 처음 붙으면 미티가 회의를 연다 (상태 메모로 첫 말)
  if (TIMING.agent && !m.openingScheduled) {
    m.openingScheduled = true;
    // MEETY_OPENING=rule|rule_voice: 여는 말을 낼지는 모델 답과 첫 발화의 경쟁이 아니라 회의 사실로 정한다 (opening.ts). 기본 race는 아래 그대로
    if (openingRuled()) startOpeningRule(m);
    else {
      setTimeout(() => void track(m, openMeeting(m)).catch((e) => fail(m, "plan", e)), TIMING.openingDelayMs);
      if (OPENING.mode === "shadow") startOpeningShadow(m); // 규칙이라면 어땠을지 적기만 한다 (타이머는 busy에 안 들고 동작을 안 바꾼다)
    }
  }
  return () => m.subs.delete(fn);
}

export function record(m: Meeting, stat: CallStat) {
  m.stats.push(stat);
  emit(m, { type: "latency", role: stat.role, ms: stat.ms, firstTokenMs: stat.firstTokenMs });
  if (!m.health.budgetHit && spent(m) >= m.budgetUsd) {
    m.health.budgetHit = true;
    if (m.health.state === "ok" || m.health.state === "degraded") setHealth(m, "budget", "budget", HEALTH_TEXT.budget);
  }
}

// 회의 중 모델 호출 전부를 한 번씩. 앞단 결정(decide)은 m.stats에 안 넣고 m.decideStats에 따로 쌓으니(state.ts) 둘은 겹치지 않는다.
// 비용이나 역할 몫을 셀 때는 m.stats만 보지 말고 이걸 쓴다 (m.stats만 보면 decide 몫이 빠진다)
export function allStats(m: Meeting): CallStat[] {
  return [...m.stats, ...m.decideStats];
}

// 회의 중 모델에 쓴 돈 (decide 포함)
export function spent(m: Meeting): number {
  return allStats(m).reduce((a, s) => a + s.cost, 0);
}

export function track<T>(m: Meeting, p: Promise<T>): Promise<T> {
  m.busy++;
  return p.finally(() => m.busy--);
}

export function fail(m: Meeting, where: string, e: unknown) {
  const msg = `${where}: ${e instanceof Error ? e.message : String(e)}`;
  m.errors.push(msg);
  console.error("[live]", process.env.MEETY_EPHEMERAL === "1" ? `${where}: ${errForLog(e)}` : msg); // 베타 판: 문구에 받아쓴 글이 섞일 수 있어 이름만
  // 사건 기록: 역할 판단이 깨져 참은 자리 (오류 글은 안 넣는다 — 받아쓴 글이 섞일 수 있다)
  const role = TRAIL.on && Object.hasOwn(FAIL_ROLE, where) ? FAIL_ROLE[where] : undefined;
  if (role) hold(m, Date.now(), role, "judge_failed", { at: where });
}
// fail의 where → 사건 기록의 역할. 역할 판단이 아닌 것(대답, 체크리스트, 저장, 요약, 웹, 노션)은 안 적는다.
// 리서치의 웹·노션 찾기 실패는 web.ts, lookup.ts가 발화 번호를 붙여 리서치 judge_failed로 따로 적는다 (부름 길의 실패는 안 적는다).
// 여기서 남는 판정에는 발화 번호가 없어 완결성(trail.ts completeness)에서는 unattributed로만 센다
export const FAIL_ROLE: Record<string, TrailRole> = { watch: "shared", verify: "conflict", prepare: "conflict", second: "conflict", feedback: "feedback", research: "research", structure: "structure", suggest: "suggest", plan: "suggest" };

// ── 장애 버티기 ─────────────────────────────────────────────
export const HEALTH_TEXT: Record<FailKind | "budget", string> = {
  no_key: "모델 키가 없어서 판단을 못 해요. 기록은 계속해요.",
  auth: "모델 키가 맞지 않아서 판단을 못 해요. 기록은 계속해요.",
  rate_limit: "모델 사용량 제한에 걸려서 잠깐 쉬어요. 기록은 계속해요.",
  overloaded: "모델 서버가 바빠서 잠깐 쉬어요. 기록은 계속해요.",
  timeout: "모델 응답이 늦어서 잠깐 쉬어요. 기록은 계속해요.",
  network: "인터넷 연결이 불안해서 잠깐 쉬어요. 기록은 계속해요.",
  bad_output: "모델 답을 못 읽어서 다시 해 볼게요.",
  other: "판단 중 문제가 생겨서 잠깐 쉬어요. 기록은 계속해요.",
  budget: "이번 회의 비용 상한에 닿아서, 저를 부르거나 확정된 것과 많이 겹치는 말만 볼게요.",
};

export function setHealth(m: Meeting, state: HealthState, reason: Health["reason"], message: string, untilMs?: number) {
  const changed = m.health.state !== state || m.health.reason !== reason;
  m.health.state = state;
  m.health.reason = reason;
  if (changed) emit(m, { type: "status", state, ...(reason ? { reason } : {}), ...(untilMs ? { untilMs } : {}), message });
}

export function statusOf(m: Meeting): StatusEvent {
  return { type: "status", state: m.health.state, ...(m.health.reason ? { reason: m.health.reason } : {}), message: m.health.state === "ok" ? "정상" : HEALTH_TEXT[m.health.reason ?? "other"] };
}

// 지금 모델로 판단해도 되는지 (쉬는 중이면 끝났는지 보고 다시 시작)
export function canThink(m: Meeting): boolean {
  if (m.health.state === "down") return false;
  if (m.health.state === "paused") {
    if (Date.now() < m.health.pausedUntil) return false;
    setHealth(m, m.health.budgetHit ? "budget" : "degraded", m.health.budgetHit ? "budget" : m.health.reason, "다시 판단해 볼게요.");
  }
  return true;
}

// canThink가 거짓을 낼 상태인지 보기만 한다 (사건 기록의 까닭 코드를 고를 때). canThink는 쉼이 끝났으면 건강을 바꾸고 status를 내보내므로
// 까닭 코드를 고르느라 canThink를 다시 부르면 옛 길이 안 부르던 자리에서 상태가 바뀐다 (출력 같음이 깨짐)
export function thinkPaused(m: Meeting): boolean {
  return m.health.state === "down" || (m.health.state === "paused" && Date.now() < m.health.pausedUntil);
}

// 회의 안의 모든 모델 호출은 여기를 지난다: 실패를 세고, 연속 실패·속도 제한이면 잠깐 쉬고, 키·인증 문제면 이번 회의는 판단을 끈다.
// sideline: 상태 메모·먼저 꺼내기처럼 없어도 회의가 도는 호출 — 실패해도 건강(쉬기)에 안 센다 (RF: 메모가 잘려 세 번 실패하면 watch까지 쉼)
// meety: 이 호출이 미티의 어느 일 몫인지. 두뇌의 호출은 꼭 단다 (타입으로 강제). 기록에만 남고 보내는 글은 안 바뀐다 (llm.ts call)
export async function ask<T extends z.ZodType>(m: Meeting, role: ModelRole, input: CallInput<T> & { meety: MeetyTag }, sideline = false): Promise<CallResult<z.infer<T>>> {
  if (m.health.state === "down") throw new Error(`판단 꺼짐 (${m.health.reason})`);
  if (sideline) return callNet(role, input);
  try {
    const r = await callNet(role, input);
    if (m.health.fails > 0 || m.health.state === "degraded") {
      m.health.fails = 0;
      setHealth(m, m.health.budgetHit ? "budget" : "ok", m.health.budgetHit ? "budget" : undefined, m.health.budgetHit ? HEALTH_TEXT.budget : "다시 정상이에요.");
    }
    return r;
  } catch (e) {
    const { kind, retryAfterMs } = classifyError(e);
    m.health.fails++;
    if (kind === "no_key" || kind === "auth") setHealth(m, "down", kind, HEALTH_TEXT[kind]);
    else if (kind === "rate_limit" || m.health.fails >= TIMING.failsToPause) {
      const wait = Math.min(TIMING.pauseMaxMs, retryAfterMs ?? TIMING.pauseMs * 2 ** Math.max(0, m.health.fails - TIMING.failsToPause));
      m.health.pausedUntil = Date.now() + wait;
      setHealth(m, "paused", kind, HEALTH_TEXT[kind], wait);
    } else if (kind !== "bad_output") setHealth(m, "degraded", kind, HEALTH_TEXT[kind]);
    throw e;
  }
}

export async function callNet<T extends z.ZodType>(role: ModelRole, input: CallInput<T>): Promise<CallResult<z.infer<T>>> {
  try {
    return await call(role, input);
  } catch (e) {
    if (classifyError(e).kind !== "network") throw e;
    await sleep(TIMING.netRetryMs);
    return call(role, input);
  }
}

// sessionId·status는 계약 확장 (sessionId: 회의가 끝나 정리로 넘어간 뒤, status: 지금 판단 상태)
export function info(m: Meeting): MeetingInfo & { sessionId?: string; status: StatusEvent; budgetUsd: number } {
  return {
    meetingId: m.id,
    spaceId: m.spaceId,
    title: m.title,
    agenda: m.agenda,
    intensity: m.intensity,
    docIds: m.docIds,
    participants: m.participants,
    ended: m.ended,
    budgetUsd: m.budgetUsd,
    ...(m.mode ? { mode: m.mode } : {}),
    ...(m.host ? { host: m.host } : {}),
    participation: m.participation,
    roles: m.roles,
    ...(m.budget ? { budget: { voicePer10Min: m.budget.voicePer10Min, maxSentences: m.budget.maxSentences } } : {}),
    ...(m.shadow.size ? { shadow: [...m.shadow] } : {}),
    ...(m.sessionId ? { sessionId: m.sessionId } : {}),
    status: statusOf(m),
  };
}

// 디버그용 상태 (화면은 쓰지 않는다)
export function snapshot(m: Meeting) {
  const byRole: Record<string, { n: number; avgMs: number; avgFirstMs: number; maxMs: number; hedged: number; cost: number; cacheRead: number; input: number }> = {};
  for (const s of [...m.stats, ...m.decideStats.map((x) => ({ ...x, role: "decide" }))]) {
    const r = (byRole[s.role] ??= { n: 0, avgMs: 0, avgFirstMs: 0, maxMs: 0, hedged: 0, cost: 0, cacheRead: 0, input: 0 });
    r.maxMs = Math.max(r.maxMs, s.ms);
    if (s.hedged) r.hedged++;
    r.avgMs = (r.avgMs * r.n + s.ms) / (r.n + 1);
    r.avgFirstMs = (r.avgFirstMs * r.n + (s.firstTokenMs ?? s.ms)) / (r.n + 1);
    r.n++;
    r.cost += s.cost;
    r.cacheRead += s.cacheRead;
    r.input += s.input;
  }
  // 미티 역할 몫: 호출에 단 표시(CallStat.meety)로 묶는다. decide도 한 번씩 든다(shared). 역할 일곱은 호출이 없어도 0으로 늘 있다.
  // 표시 없는 것(이어받기 전 작업자 합계)은 unattributed. 역할 빈칸과 조용한 멤버는 따로 부르는 모델이 없어 0이다 (몫은 shared의 watch 안)
  const byMeety: Record<string, { n: number; cost: number }> = Object.fromEntries([...MEETY_TAGS, "unattributed"].map((k) => [k, { n: 0, cost: 0 }]));
  for (const s of allStats(m)) {
    const r = (byMeety[s.meety ?? "unattributed"] ??= { n: 0, cost: 0 });
    r.n++;
    r.cost += s.cost;
  }
  return {
    id: m.id,
    intensity: m.intensity,
    busy: m.busy,
    ended: m.ended,
    sessionId: m.sessionId ?? null,
    utts: m.utts.length,
    templates: m.templates.size,
    templateStats: m.templateStats ?? null,
    participation: m.participation,
    profile: m.profile,
    cands: m.cands.map(({ actionId, kind, uttId, state, said, against, nodeIds, factIds, sentences, note, t }) => ({ actionId, kind, uttId, state, said, against, nodeIds, factIds, sentences, note, t })),
    shadowLog: m.shadowLog,
    budget: budgetState(m),
    roles: m.roles,
    cards: m.cards,
    byRole,
    byMeety,
    cost: spent(m),
    tokenLog: m.tokenLog,
    watchLog: m.watchLog,
    decideLog: m.decideLog,
    decideStats: m.decideStats,
    echoLog: m.echoLog,
    webLog: m.webLog,
    oneLineFix: m.oneLineFix,
    partialLog: m.partialLog,
    solo: m.solo,
    soloLog: m.soloLog,
    planLog: m.planLog,
    state: m.state,
    health: m.health,
    stats: m.stats,
    errors: m.errors,
    summary: m.summary,
  };
}
