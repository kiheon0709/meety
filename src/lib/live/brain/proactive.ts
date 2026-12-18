// 미티 두뇌: proactive (11/10 meeting.ts에서 나눔, 동작은 그대로 — docs/plan/brain-structure.md)
import { type ActionKind } from "../contract";
import { evidenceFor, uttLine } from "../context";
import { PLAN_SYSTEM, parseLines } from "../prompts";
import { BACKCHANNEL_KINDS, BACKCHANNEL_SKIP, type BackchannelKind, isBackchannel, isIdeaSeeking, isStall, overlap, splitSentences } from "../rules";
import { TIMING, voiceOut } from "./state";
import type { Meeting, ThinkEvent } from "./state";
import { ask, canThink, emit, fail, record, track } from "./runtime";
import { allFactsBlock, latestId, latestRealId, realCount, stateBlock, updateState } from "./memory";
import { markReady, newCandidate } from "./conflict";
import { chan, sayNow, stripSpokenIds } from "./speak";
import { capSpoken } from "./answer";
import { lookup } from "./web";
import { TRAIL, fire, hold, type HoldCode } from "../trail";
import { GROUND, carryGround, groundShadow } from "../ground-shadow";
import { leanRoute } from "../../ai/lean";
import { keepOpeningLookup, openingRuled, stashOpening } from "../opening";

// 사건 기록: 먼저 꺼내기 판단을 안 부르고 돌아선 자리 (planLog에는 안 적던 자리라 planLog는 그대로 두고 기록에만)
const planHold = (m: Meeting, atId: number, code: HoldCode) => hold(m, Date.now(), "suggest", code, { uttId: atId, via: "plan" });

// ── 능동형 미티: 상태 메모 · 먼저 꺼내기 · 여는 말 · 뒤에서 찾기 · 맞장구 (10/31 기헌 결정) ──
// 역할 7개는 말 신호에 반응만 한다. 여기는 조용할 때·주제가 바뀔 때·몇 마디마다 미티가 스스로 "지금 꺼낼 게 있나"를 본다.
// 다이얼이 빈도·과감함을 정한다: 0~2 안 함, 3~4 드물게(카드로), 5~7 가끔(소리), 8~10 적극(소리, 아이디어도).
// 먼저 꺼내기를 볼 때: 진짜 말 every마디마다(다음 긴 침묵에), 주제가 바뀌면, quietMs 조용하면 — 다이얼이 정한다
export interface Pace {
  quietMs: number;
  every: number;
  voice: boolean;
}
export function pace(m: Meeting): Pace | null {
  const g = dialGate(m);
  if (!g || m.participation <= 2) return null; // 0~2는 안 함, 발표도 안 함(dialGate)
  const p = m.participation;
  return { quietMs: g.quietMs, every: p <= 4 ? 12 : p <= 7 ? 8 : 5, voice: g.voice };
}
// 같은 논쟁 되풀이: 두 사람이 번갈아 네 마디, 우기는 말("…다니까요")이 둘 넘거나 같은 사람 말끼리 겹침 — 침묵을 기다리지 않고 바로 먼저 꺼내기를 본다
// (11/2 S6 상황 3: 사람이 1.5초만 기다리면 긴 침묵이 없어 "두 안을 근거로 정리"를 못 함)
export const DEBATE_TRIGGER = "같은 논쟁이 되풀이됨 — 판정하지 말고 두 안을 기록·자료의 근거(숫자)로 나란히 놓아 보자고 할 때(IDEA)";
export const INSIST = /(다|라)니까(요)?|그러니까|아니\s*(그게|요|라)|그래도/;
export const DEBATE = { againMs: 180_000 };
export function debateLoop(m: Meeting): boolean {
  const r = m.utts.filter((x) => !x.echo && !isBackchannel(x.text)).slice(-4);
  if (r.length < 4) return false;
  const sp = r.map((x) => x.speaker || x.tempSpeaker || "?");
  if (new Set(sp).size !== 2 || sp[0] !== sp[2] || sp[1] !== sp[3]) return false;
  const insist = r.filter((x) => INSIST.test(x.text)).length;
  const same = Math.max(...[[0, 2], [1, 3]].flatMap(([a, b]) => [overlap(r[a].text, r[b].text), overlap(r[b].text, r[a].text)]));
  return insist >= 2 || same >= 0.2;
}

// 발화마다: 메모 갱신 차례면 갱신, 몇 마디 지났으면 다음 긴 침묵에 먼저 꺼내기를 본다
export function agentTick(m: Meeting) {
  if (!TIMING.agent) return;
  if (pace(m) && Date.now() - m.debateAt > DEBATE.againMs && debateLoop(m)) {
    m.debateAt = Date.now();
    void track(m, plan(m, DEBATE_TRIGGER, latestId(m))).catch((e) => fail(m, "plan", e));
  }
  const n = realCount(m);
  if (n - m.stateAtReal >= TIMING.stateEvery) void track(m, updateState(m, `${n}마디째`)).catch((e) => fail(m, "plan", e));
  const pc = pace(m);
  if (pc && n - m.planAtReal >= pc.every && !m.planDue) m.planDue = `${pc.every}마디 지남`;
}

// 긴 침묵(1.5초): 볼 까닭(주제 바뀜·몇 마디)이 있으면 바로, 없으면 다이얼만큼 더 조용할 때 본다
export function agentGap(m: Meeting, afterId: number, ms: number) {
  if (!TIMING.agent || m.ended) return;
  const pc = pace(m);
  if (!pc || ms < 1500 || afterId !== latestId(m)) return;
  // 1:1이거나 소리로 안 내는 다이얼(카드·손들기)이면 볼 까닭이 생긴 뒤 첫 긴 침묵(1.5초)에 바로 본다
  if (m.planDue && (m.solo || !pc.voice)) {
    const why = m.planDue;
    m.planDue = "";
    return void track(m, plan(m, why, afterId)).catch((e) => fail(m, "plan", e));
  }
  // 조용한 틈이 안 와서(사람이 쉬지 않고 이어 말함) 먼저 꺼내기를 2×every마디 동안 못 봤으면, 1.5초 쉼에 보고 꺼낼 게 있으면 생각 카드(think)로 남긴다.
  // 소리·손들기는 안 한다(아래 plan()의 "조용할 때 꺼냄 — 보관"). 남긴 생각은 다음 진짜 조용함에 "아까 떠올려 둔 생각"으로 다시 본다.
  // 11/10 10차: 통합 멘토링 15분(멘토가 거의 쉬지 않고 말함)에서 69cb8dc·9e933f7 뒤로 6초 조용함이 안 와 판단이 7 → 2~3번, 소리 제안 1~4번과 생각 카드 1~2개가 모두 0이 됐다.
  // 측정 세션 기대 자리(그 15분은 모두 참을 자리, 메모는 생각 카드로)대로 소리 제안은 막고 생각 카드는 되살린다
  if (m.planDue && realCount(m) - m.planAtReal >= 2 * pc.every) {
    const why = `${m.planDue} · ${NO_QUIET}`;
    m.planDue = "";
    return void track(m, plan(m, why, afterId)).catch((e) => fail(m, "plan", e));
  }
  // 여럿이 하는 회의에서 소리로 꺼낼 때는 까닭(몇 마디 지남·주제 바뀜)이 있어도 다이얼만큼 조용해질 때 본다 (아래 plan()의 보관 규칙과 같은 까닭).
  // 1.5초 쉼마다 판단만 하고 보관하면 RF 71분에서 판단이 39 → 78번으로 늘어 비용이 $0.61 → $0.94였다 (11/10)
  setTimeout(() => {
    // 사건 기록: 다이얼만큼 조용해지기를 기다리는 사이 회의가 끝났거나 누가 말을 이어서 먼저 꺼내기를 안 봄
    if (m.ended || latestId(m) !== afterId || speakingAfter(m, afterId)) return void (TRAIL.on && planHold(m, afterId, m.ended ? "ended" : "speaking"));
    const quiet = `${Math.round(pc.quietMs / 1000)}초 조용함`;
    const why = m.planDue ? `${m.planDue} · ${quiet}` : quiet;
    m.planDue = "";
    void track(m, plan(m, why, afterId)).catch((e) => fail(m, "plan", e));
  }, Math.max(0, pc.quietMs - 1500));
}
export const QUIET_TRIGGER = /초 조용함$/;
export const NO_QUIET = "조용한 틈이 안 옴";

// id 뒤의 새 말이 partial로 들어오는 중인가. final 전까지 latestId는 그대로라 그것만 보면 말하는 도중이 "N초 조용함"이 된다.
// 11/10 A e2e 1판: 4번 말("디스코드는 이번에 봇까지…") partial이 30.1초부터 왔는데 31.5초에 "6초 조용함" 판단이 돌아
// 디스코드 빈칸 제안을 말했고, 그 말과 근거가 겹쳐 같은 말의 어긋남이 접혔다. 빈 final·미티 말 메아리는 lastPartial을 안 지우니 최근(3초) partial만 센다
export const PARTIAL_FRESH_MS = 3000;
export function speakingAfter(m: Meeting, id: number): boolean {
  return Date.now() - m.lastPartialAt < PARTIAL_FRESH_MS && [...m.lastPartial.keys()].some((k) => k > id);
}

// 미티가 지금 말하거나 말하려는 게 있으면 먼저 꺼내지 않는다
export function meetyBusy(m: Meeting): boolean {
  return m.answering || m.answerQ.length > 0 || m.cands.some((c) => c.state === "preparing" || c.state === "ready" || c.state === "delivering");
}

// ── 먼저 꺼내기: 정해진 때 Sonnet이 고른다 + 속생각 저장소 (docs/research/refs-2026-10-31/04-proactive-agents.md) ──
// 1차(PLAN_SYSTEM 한 번에 고르기)가 RF 71분에서 쓸 만한 말 10개를 냈고, 속생각(Haiku 8기준 점수)은 점수가 3.85~3.90에 몰려
// 거르지 못해 0개·비용 두 배였다 → 고르기는 Sonnet이 정해진 때에, 말 안 한 생각은 저장해 두고 다음에 다시 고를 수 있게.
// 다이얼 d 문(코드): 쿨다운 90 − 6d초(긴급은 무시), 최근 5분 미티 말 비중 < 0.03 + 0.012d(1:1은 0.5), 말할 틈(긴 침묵), 미티가 마지막에 말했으면 사람 말 한 번 듣기.
export interface StoredThought {
  kind: string;
  text: string;
  at: number;
  uttId: number;
}
export const THOUGHT_TTL_MS = 600_000;
export const PLAN_RECENT = 12;
export function dialGate(m: Meeting) {
  const d = m.participation;
  if (!TIMING.agent || d <= 0 || m.mode === "presentation") return null;
  return {
    coolMs: (90 - 6 * d) * 1000 * TIMING.paceScale,
    share: m.solo ? 0.5 : 0.03 + 0.012 * d, // 1:1은 대화라 미티 몫이 크다
    quietMs: (8 - 0.4 * d) * 1000 * TIMING.paceScale,
    voice: m.solo || d >= 5,
  };
}
// 최근 5분 말 가운데 미티 몫 (글자 수). 여는 말은 안 셈, 사람 말은 적어도 400자(1분쯤)로 쳐서 회의 첫머리에 흔들리지 않게
export const SHARE_MIN_HUMAN = 400;
export function meetyShare(m: Meeting): number {
  const since = Date.now() - 300_000;
  const meety = m.spoken.filter((x) => x.at >= since && !m.openingIds.has(x.actionId)).reduce((a, x) => a + x.text.length, 0);
  const human = m.utts.filter((x) => x.receivedAt >= since && !x.echo).reduce((a, x) => a + x.text.length, 0);
  return meety / (meety + Math.max(human, SHARE_MIN_HUMAN));
}
export const THINK_KIND: Record<string, ThinkEvent["kind"]> = { IDEA: "idea", GAP: "gap", TODO: "todo", LOOKUP: "research", ASK: "question" };
export function keepThought(m: Meeting, kind: string, text: string, uttId: number) {
  if (!text || m.thoughts.some((x) => overlap(x.text, text) >= 0.6) || m.proposed.some((x) => overlap(x.text, text) >= 0.5)) return;
  m.thoughts.push({ kind, text, at: Date.now(), uttId });
  emit(m, { type: "think", kind: THINK_KIND[kind] ?? "idea", text });
}

// 지난 먼저 꺼내기 판단 뒤로 새로 생긴 거리: watch 역할 후보, 다른 길에서 보관된 생각(찾아보기 등), 새 합의 카드, 발산 구간의 긴 침묵.
// 여는 말·1:1·되풀이 논쟁은 늘 부른다. 발산 구간: 조용함 까닭이고 최근 여섯 마디에 아이디어 찾기·막힘·물음이 있음 (제안 역할은 후보가 없어도)
export function planMaterial(m: Meeting, trigger: string, opening: boolean): { go: boolean; why: string; roles: Meeting["roleLog"] } {
  const seen = m.planSeen ?? { id: 0, cards: 0, at: 0 };
  const roles = m.roleLog.filter((x) => x.uttId > seen.id).slice(-4);
  if (opening || m.solo || trigger === DEBATE_TRIGGER) return { go: true, why: "늘 봄", roles };
  if (roles.length) return { go: true, why: "역할 후보", roles };
  if (m.cards.length > seen.cards) return { go: true, why: "새 합의", roles };
  if (m.thoughts.some((x) => x.at > seen.at && Date.now() - x.at < THOUGHT_TTL_MS)) return { go: true, why: "보관된 생각", roles };
  const recent = m.utts.filter((x) => !x.echo).slice(-6);
  if (QUIET_TRIGGER.test(trigger) && recent.some((x) => isIdeaSeeking(x.text) || isStall(x.text) || /[?？]\s*$/.test(x.text))) return { go: true, why: "발산 구간 침묵", roles };
  return { go: false, why: "", roles };
}

export async function plan(m: Meeting, trigger: string, atId: number, opening = false): Promise<void> {
  const pc = pace(m);
  // code: 사건 기록의 까닭 코드 (먼저 꺼내기는 제안·추천 역할로 적는다. 꺼내지 않은 줄만)
  const log = (tag: string, text: string | null, note?: string, code?: HoldCode) => {
    m.planLog.push({ uttId: atId, trigger, tag, text, ...(note ? { note } : {}) });
    if (TRAIL.on && code) hold(m, Date.now(), "suggest", code, { uttId: atId, via: "plan", tag });
  };
  const g = dialGate(m);
  // 사건 기록: 다이얼이 먼저 꺼내기를 안 하는 값(0~2, 발표)이 됐으면 role_off, 앞 판단이 아직 돌면 busy. canThink는 다시 부르지 않고 앞 조건을 지운 나머지로 고른다
  if (!pc || !g || m.ended || m.planBusy || !canThink(m)) return void (TRAIL.on && planHold(m, atId, !pc || !g ? "role_off" : m.ended ? "ended" : m.planBusy ? "busy" : "paused"));
  // 쿨다운 안엔 주제가 바뀔 때만 본다(긴급이면 그때 말함) — 판단을 아껴 비용 목표(능동형 끔 대비 +$0.3/시간)
  const cooling = !opening && Date.now() - m.lastProactiveAt < g.coolMs;
  if (!opening && (meetyBusy(m) || (cooling && !trigger.startsWith("주제가 바뀜")))) return void (TRAIL.on && planHold(m, atId, meetyBusy(m) ? "busy" : "cooldown"));
  if (!opening && m.meetyActedAtUtt >= latestId(m)) return void (TRAIL.on && planHold(m, atId, "busy")); // 미티가 마지막에 말했으면 사람 말을 한 번은 듣고
  const last = m.utts[m.utts.length - 1];
  if (!opening && last?.turn !== undefined && last.turn < TIMING.turnMin) return void (TRAIL.on && planHold(m, atId, "speaking")); // 말이 덜 끝났을 수 있음
  // 싼 결정 (12차, 기헌 제안): Sonnet 판단(한 번 $0.007~0.010, 대부분 NONE) 전에 지난 판단 뒤로 새 거리가 있는지 본다. 없으면 안 부른다
  const fresh = planMaterial(m, trigger, opening);
  if (!fresh.go && TIMING.planGate !== "off") {
    if (TIMING.planGate === "on") {
      m.planAtReal = realCount(m);
      m.planSeen = { id: latestId(m), cards: m.cards.length, at: Date.now() };
      return log("GATE", null, "새 거리 없음 — 판단 안 부름", "no_trigger");
    }
    log("GATE", null, "새 거리 없음 (그림자 — 그래도 부름)");
  }
  m.planBusy = true;
  m.planAtReal = realCount(m);
  const startId = latestRealId(m);
  try {
    // 요약 + 최근 12마디만 (굴러가는 층 전체를 넣으면 판단 38번이 $0.36 — 비용 목표 능동형 끔 대비 +$0.3/시간)
    const recentLines = m.utts.filter((x) => x.id <= atId && !x.echo).slice(-PLAN_RECENT).map(uttLine).join("\n");
    const meetySaid = m.spoken.slice(-3).map((x) => `- ${x.text}`).join("\n");
    const roll = { text: `${m.summary ? `## 지금까지 회의 요약\n${m.summary}\n\n` : ""}## 최근 발화\n${recentLines || "(아직 없음)"}${meetySaid ? `\n\n## 미티가 이미 한 말\n${meetySaid}` : ""}` };
    m.thoughts = m.thoughts.filter((x) => Date.now() - x.at < THOUGHT_TTL_MS);
    const done = m.proposed.slice(-8).map((x) => `- ${x.tag}: ${x.text}`).join("\n") || "(없음)";
    const kept = m.thoughts.map((x) => `- ${x.kind}: ${x.text}`).join("\n") || "(없음)";
    const found = m.found.slice(-4).map((x) => `- ${x.query} → ${x.lines.join(" ")}`).join("\n") || "(없음)";
    const roleSeen = fresh.roles.length ? `\n\n## watch가 본 역할 후보 (지난 판단 뒤로 — 맞으면 이걸 말로 만든다)\n${fresh.roles.map((x) => `- ${x.kind}: ${x.text}${x.ids?.length ? ` (근거: ${x.ids.join(", ")})` : ""}`).join("\n")}` : "";
    m.planSeen = { id: latestId(m), cards: m.cards.length, at: Date.now() };
    const r = await ask(m, "speak", {
      system: [PLAN_SYSTEM, m.ctx.text, ...allFactsBlock(m), ...stateBlock(m)],
      user: `${roll.text}${roleSeen}\n\n## 미티가 이미 꺼낸 것\n${done}\n\n## 아까 떠올려 둔 생각 (아직 안 말함)\n${kept}\n\n## 아까 찾아본 것\n${found}\n\n## 지금\n참여도 ${m.participation}/10 · ${m.solo ? "1:1 회의(팀원 한 명)" : "여럿이 하는 회의"} · 까닭: ${trigger}${cooling ? " · 미티가 방금 먼저 꺼냈음(급한 것만)" : ""}`,
      maxTokens: 350,
      ...leanRoute("plan"), // MEETY_LEAN=plan일 때만 싼 모델 하네스 줄 (lean-models.md 4절). 꺼지면 칸이 없다
      meety: "suggest", // 먼저 꺼낸 말은 suggest로 나간다 (찾아보기 LOOKUP만 research, sayProactive). 여는 말 판단도 이 호출이다
    }, true);
    record(m, r.stat);
    const rows = r.text.split("\n").map((x) => x.trim()).filter(Boolean);
    // 보관: 지금은 안 꺼내지만 나중에 쓸 생각 (화면엔 think로)
    for (const row of rows.filter((x) => /^보관\s*[:：]/.test(x)).slice(0, 2)) {
      const mm = row.replace(/^보관\s*[:：]\s*/, "").match(/^(IDEA|GAP|TODO|ASK|LOOKUP)\s*[:：]\s*(.+)$/);
      if (mm) keepThought(m, mm[1], stripSpokenIds(mm[2].trim()), atId);
    }
    const body = rows.filter((x) => !/^보관\s*[:：]/.test(x));
    const urgent = /!/.test(body[0] ?? "");
    const tag = (body[0] ?? "NONE").replace(/[^A-Z]/g, "");
    const { lines, ids } = parseLines(body.slice(1).join("\n"));
    if (!/^(IDEA|GAP|TODO|ASK|LOOKUP)$/.test(tag) || !lines.length) return log("NONE", null, undefined, "model_none");
    if (cooling && !urgent) return keepThought(m, tag, lines.join(" "), atId), log(tag, lines.join(" "), "쿨다운 — 보관", "cooldown");
    // 여럿이 하는 회의에서 소리로 먼저 꺼내는 말은 정말 조용할 때(까닭: N초 조용함)만. 몇 마디 지남·주제 바뀜은 1.5초 쉼에 보는데,
    // 그때는 급한 것(!)만 말하고 나머지는 보관한다 — 다음 긴 침묵에 "아까 떠올려 둔 생각"으로 다시 본다.
    // 11/10: 10/31 RF(실제 멘토링 71분) 제안 9건이 모두 "8마디 지남"·"주제가 바뀜" 뒤 1.5초 쉼에 나와 말 흐름을 끊었다(기대 0).
    // 대본에서 먼저 꺼내기를 기대하는 곳(AG1·AG2)은 모두 5~7초 침묵 뒤다. 되풀이 논쟁·여는 말·찾아보기·1:1은 그대로
    // 조용한 틈이 안 와서 본 판단인데 기록·자료 근거가 붙었으면 소리 없이 카드로 낸다(말을 끊지 않음). 근거 없는 생각은 생각 카드로 보관.
    // 11/10 11차: c3에서 멘토가 "돈 벌거리가 안 보인다"고 할 때 "기록에 수익 모델이 있어요"가 생각 카드로만 남았다(그 자리는 카드·손들기가 맞음)
    const card = !opening && !m.solo && g.voice && !urgent && tag !== "LOOKUP" && trigger.endsWith(NO_QUIET) && ids.some((i) => m.ctx.nodes.has(i) || m.ctx.facts.has(i));
    if (!opening && !m.solo && g.voice && !urgent && !card && tag !== "LOOKUP" && trigger !== DEBATE_TRIGGER && !QUIET_TRIGGER.test(trigger)) return keepThought(m, tag, lines.join(" "), atId), log(tag, lines.join(" "), "조용할 때 꺼냄 — 보관", "speaking");
    if (!opening && !urgent && meetyShare(m) >= g.share) return keepThought(m, tag, lines.join(" "), atId), log(tag, lines.join(" "), `미티 말 비중 넘음 (${(meetyShare(m) * 100).toFixed(0)}%) — 보관`, "cap");
    if (m.ended) return log(tag, lines.join(" "), "회의 끝", "ended");
    // 되풀이되는 논쟁은 생각하는 사이 한 마디 더 나와도 그대로 맞는 말이다 — 사람들이 쉬지 않고 맞서니 그 사이를 기다리면 못 한다
    const debate = trigger === DEBATE_TRIGGER;
    // 카드는 말을 끊지 않으니 누가 말하는 중이어도 내고, 그 사이 한 마디까지는 그대로 맞는 말로 본다
    // 사건 기록: 생각하는 사이 사람 말이 더 들어왔으면 뒤처진 생각(stale_think), 지금 누가 말을 시작한 중이면 speaking
    if (latestRealId(m) > startId + (debate || card ? 1 : 0) || (opening && m.firstPartialAt.size > 0) || (!opening && !debate && !card && speakingAfter(m, latestId(m)))) return log(tag, lines.join(" "), "그 사이 사람이 말함 — 접음", TRAIL.on ? (latestRealId(m) > startId + (debate || card ? 1 : 0) ? "stale_think" : "speaking") : undefined);
    if (!opening && meetyBusy(m)) return log(tag, lines.join(" "), "미티가 다른 말 하는 중 — 접음", "busy");
    const text = lines.map(stripSpokenIds).join(" ");
    if (m.proposed.some((x) => overlap(x.text, text) >= 0.5 || (ids.length > 0 && x.tag === tag && ids.every((i) => x.ids.includes(i))))) return log(tag, text, "이미 꺼낸 것 — 안 함", "dup");
    // 미티가 방금(2분 안) 한 말(어긋남 짚기·대답 포함)과 근거가 겹치거나 말이 많이 겹치면 안 꺼낸다 (A·P: 방금 짚은 어긋남을 되물음)
    const recent = m.cands.filter((c) => c.t.delivered && Date.now() - c.t.delivered < 120_000 && c.state !== "dropped");
    // 근거는 모두 겹칠 때만(새 근거가 없음) — 어긋남이 자료 하나를 짚은 뒤 두 안을 숫자로 나란히 놓는 말은 새 근거가 있다 (11/2 S6 상황 3: 0/3)
    if (recent.some((c) => (ids.length > 0 && ids.every((i) => c.nodeIds.includes(i) || c.factIds.includes(i))) || overlap(c.sentences.join(" "), text) >= 0.35)) return log(tag, text, "방금 한 말과 겹침 — 안 함", "dup");
    // MEETY_OPENING=rule|rule_voice: 여는 판단의 찾아보기는 찾아보기 길로 보내지 않고 생각으로 보관한다 (그 길은 규칙을 거치지 않고 나간다, opening.ts). race와 shadow는 이 줄을 지나간다
    if (tag === "LOOKUP" && opening && openingRuled()) return log(tag, text, "여는 판단의 찾아보기 — 규칙 길이라 보관"), keepOpeningLookup(m, lines[0], atId);
    if (tag === "LOOKUP") {
      log(tag, text, "찾아봄");
      return void (await lookup(m, lines[0], startId, atId));
    }
    log(tag, text, urgent ? "긴급" : undefined);
    m.thoughts = m.thoughts.filter((x) => overlap(x.text, text) < 0.4); // 꺼낸 생각은 저장소에서 뺀다
    sayProactive(m, tag, capSpoken(lines.slice(0, 2).map(stripSpokenIds)), ids, opening, card);
  } finally {
    m.planBusy = false;
    if (m.planSeen) m.planSeen.at = Date.now(); // 이 판단이 보관한 생각은 "새 거리"로 안 센다
  }
}

export const PROACTIVE_WHY: Record<string, string> = {
  IDEA: "아이디어가 하나 떠올라서요",
  GAP: "정하면서 빈 게 있어 보여서요",
  TODO: "해야 할 일이 있어서요",
  ASK: "흐름을 이어 보려고요",
  LOOKUP: "아까 그거 찾아봤어요",
};
export function sayProactive(m: Meeting, tag: string, sentences: string[], ids: string[], opening = false, card = false) {
  const pc = dialGate(m);
  // 사건 기록: 판단 뒤 다이얼이 꺼졌거나(role_off) 말할 문장이 다 걸러짐(model_none)
  if (!pc || !sentences.length) return void (TRAIL.on && hold(m, Date.now(), tag === "LOOKUP" ? "research" : "suggest", !pc ? "role_off" : "model_none", { uttId: m.utts[m.utts.length - 1]?.id ?? 0, via: "plan", tag }));
  // MEETY_OPENING=rule|rule_voice: 여는 말은 모델 답이 온 때가 아니라 규칙이 정한 때에 낸다 (opening.ts). 줄만 맡기고 돌아선다. race와 shadow는 이 줄을 지나간다
  if (opening && openingRuled()) return void stashOpening(m, tag, sentences, ids);
  const kind: ActionKind = tag === "LOOKUP" ? "research" : "suggest"; // 먼저 꺼낸 말은 suggest 하나로(찾아본 건 research) — why가 무엇인지 말한다
  const nodeIds = ids.filter((id) => m.ctx.nodes.has(id));
  const factIds = ids.filter((id) => m.ctx.facts.has(id));
  const evidence = evidenceFor(m.ctx, nodeIds, factIds);
  m.proposed.push({ text: sentences.join(" "), ids, tag });
  if (!opening) m.lastProactiveAt = Date.now(); // 여는 말은 간격에 안 셈 — 첫 막힘에 못 거드는 일(AG2)
  const u = m.utts[m.utts.length - 1] ?? { id: 0, t0: 0, t1: 0, text: "", receivedAt: Date.now() };
  // 1:1·여는 말: 기다릴 사람이 없다 — 바로 말한다(대답 줄이 비어 있을 때만 여기 온다)
  if (m.solo || opening) {
    const before = new Set(m.cands.map((c) => c.actionId));
    sayNow(m, kind, sentences.flatMap(splitSentences), evidence, u);
    if (opening) for (const c of m.cands) if (!before.has(c.actionId)) m.openingIds.add(c.actionId);
    return;
  }
  const c = newCandidate(m, u, kind, { sentences: sentences.flatMap(splitSentences), evidence, nodeIds, factIds, verified: true, staleAfter: 1 });
  c.why = PROACTIVE_WHY[tag];
  if (GROUND.mode === "shadow") carryGround.plan(m, c); // 근거 검사 그림자: 찾아보기(LOOKUP)가 맡긴 찾기 결과와 근거 id (세지 않는 칸)
  // 찾아본 것(LOOKUP → research)은 리서치 역할 채널을 따른다 — 리서치는 카드가 기본(meety-plan 4절, 다이얼 8부터 소리). 11/10 11차: 다이얼 5에서 소리로 나갈 뻔했다
  if (!pc.voice || card || (kind === "research" && chan(m, "research") !== "voice")) {
    c.state = "shown";
    c.t.delivered = Date.now();
    emit(m, { type: "show", actionId: c.actionId, canvas: { kind: "text", title: "미티 생각", lines: sentences }, ttlMs: 90_000 });
    if (TRAIL.on) fire(m, Date.now(), kind as "research" | "suggest", "card", { actionId: c.actionId, uttId: u.id, via: "plan", tag });
    if (GROUND.mode === "shadow") groundShadow.out(m, c, "plan", sentences); // 근거 검사 그림자: 카드에 나간 글 (세기만 한다)
    return;
  }
  c.queued = true;
  emit(m, { type: "queued", actionId: c.actionId, kind: c.kind, preview: c.sentences[0], why: c.why, evidence: c.evidence.slice(0, 1) });
  markReady(m, c);
}

// 회의 열기: 화면이 붙으면 상태 메모를 만들고 첫 말 — 안건이 있으면 안건으로, 없으면 열린 할 일·다가오는 마감으로
export async function openMeeting(m: Meeting): Promise<void> {
  // 누가 말을 시작했으면(partial이 왔으면) 열지 않는다 — final은 말 끝에야 와서 그 전엔 모른다 (S6: 여는 말이 사람 말에 4초 만에 끊김)
  const talking = () => m.utts.length > 0 || m.firstPartialAt.size > 0;
  if (!pace(m) || m.mode === "presentation" || talking() || m.ended) return;
  await updateState(m, "회의 시작 전");
  if (talking()) return;
  await plan(m, OPEN_TRIGGER, 0, true);
}
// 여는 말 판단의 까닭 글. MEETY_OPENING=rule|rule_voice의 규칙 길(opening.ts)도 같은 글로 부른다
export const OPEN_TRIGGER = "회의 시작 — 오늘 할 것을 짚으며 연다(안건이 있으면 안건으로, 없으면 열린 할 일·다가오는 마감으로). \"오늘 X랑 Y 정해야 할 것 같은데, 어디부터 할까요?\"처럼 ASK나 TODO로";

// 맞장구·생각 소리: 사람이 말하는 도중엔 안 낸다(S2 71분 재 보니 쉼 중앙 0.69초, 쉰 뒤 0.8초 안에 다시 말하는 게 63~91% —
// 쉼마다 치면 말을 끊는다). 말이 끝난 뒤 대답 앞의 여는 소리로만: 1:1 부름 대답이 0.3초 안에 안 나오면 받침말 대신 "음…".
export function backchannel(m: Meeting, kind: BackchannelKind, uttId: number) {
  if (Date.now() - m.lastBackchannelAt < TIMING.backchannelAgainMs) return false;
  const ts = BACKCHANNEL_KINDS[kind].filter((t) => !BACKCHANNEL_SKIP.has(t));
  m.lastBackchannelAt = Date.now();
  voiceOut(m, { type: "backchannel", kind, text: ts[Math.floor(Math.random() * ts.length)], uttId });
  return true;
}
