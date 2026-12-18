// 계기 고정 답 시험의 탐침 (docs/pipeline/target.md 9절 마지막 줄, 11절 M2-fixture).
// 대본을 한 줄씩 지금 두뇌의 진짜 함수에 넣어, 모델 없이 코드만으로 역할의 계기가 서는지 본다.
// - 모델은 부르지 않는다. 가짜 모델(setLlm)을 끼우고, 그 가짜는 어느 줄(route)로 불렸는지만 적고 끝내 답하지 않는다.
//   그래서 "코드가 그 역할의 모델 호출까지 왔다"가 그 역할의 코드 계기가 선 것이고, 그 뒤(모델이 무엇을 쓰는지, 카드가 나가는지)는 이 틀이 보지 않는다.
// - 회의 상태는 이 함수들이 읽는 칸만 채운 가짜 Meeting이다 (tests/live/brain-modules.test.ts와 같은 방식). src는 고치지 않는다.
// - 문(gate)은 끈다: 역할은 일곱 다 켜고, 쿨다운(구조 3분, 제안 2분, 리서치 카드 1분)과 조용한 멤버의 사람마다 10분 한 번은 줄마다 되돌린다.
//   계기만 보려는 것이다. 그래서 같은 사람, 같은 쟁점에 두 번째로 서는 것도 "선다"로 센다.
// - 침묵 길(turns.ts onGap의 타이머)은 타이머를 돌리지 않고, 대본의 "(침묵 N초)"가 그 타이머의 기다림보다 길면 타이머가 하는 일(startResearch, startSuggest)을 그 자리에서 부른다.
// 제품 판단을 여기서 다시 짜지 않는다. 계기가 내보낸 함수로 나뉘어 있지 않거나 모델과 얽힌 역할은 no_code_trigger로 두고 파일과 줄을 적는다.
import type { z } from "zod";
import type { RoleKind } from "../../../src/lib/live/contract";
import type { Utt } from "../../../src/lib/live/context";
import { setLlm, type CallInput, type LlmFn } from "../../../src/lib/live/llm";
import { TIMING, type Meeting } from "../../../src/lib/live/brain/state";
import { checkQuiet, checkResearch, checkStructure, checkSuggest, OBJECTION, onRoleCandidates, startResearch, startSuggest } from "../../../src/lib/live/brain/team-roles";
import { debateLoop } from "../../../src/lib/live/brain/proactive";
import { agreeRecheck, watchSkip } from "../../../src/lib/live/brain/watch";
import { dialFrom, profileOf, ROLE_KINDS } from "../../../src/lib/live/roles";
import { cleanText, isHintEcho, joinWakeSplits } from "../../../src/lib/live/rules";
import { neutralizeLine } from "../../../src/lib/guard/fence";
import type { Scenario } from "../../../src/lib/live/scenario";
import { ROLE_COLS, type RoleCol } from "../../../scripts/live-lib";
import { loadDev, slotsOf, type ScenarioInfo, type Slot } from "./collect";

// ── 역할마다 무엇이 코드이고 무엇이 모델인가 (오늘 코드, 12/8 a1599d37) ──
// trigger: code면 코드만으로 그 역할의 모델 호출(또는 내보냄)까지 간다. none이면 후보를 만드는 데 모델이 꼭 있어야 한다 → 칸의 값은 no_code_trigger, 네 갈래는 "안 쟀다"
export interface RoleInfo {
  trigger: "code" | "none";
  code: string;
  model: string;
}
export const ROLE_INFO: Record<RoleCol, RoleInfo> = {
  conflict: {
    trigger: "none",
    code: "후보를 만드는 코드 계기가 없다. 모델이 보기 전에 거르는 것만 코드다: watchSkip(brain/watch.ts:452, 짧은 말과 맞장구는 watch를 안 부른다). 확정 항목과 겹침 0.35로 다시 보기(brain/watch.ts:394, 544)는 자료가 있어야 서는데 이 틀에는 자료가 없어 안 쟀다",
    model: "watch의 conflict.found(brain/watch.ts:470), 다시 보기의 verify 호출(brain/watch.ts:544). 어긋남을 찾는 일은 모두 모델이다",
  },
  owner_gap: {
    trigger: "none",
    code: "후보를 만드는 코드 계기가 없다. 합의 카드나 watch 역할 후보가 온 뒤에 코드가 거른다: needsOwner와 namesOwner(brain/team-roles.ts:299-306), 담당이 나오면 거둠(brain/team-roles.ts:320-334), watch 후보 거름(brain/team-roles.ts:376-384). 동의 말 다시 보기를 깨우는 agreeRecheck(brain/watch.ts:570)는 코드지만 합의인지는 모델이 정한다",
    model: "합의 카드(watch의 agreement, brain/watch.ts:482-499, agreeCheck brain/watch.ts:582)와 watch 역할 후보 owner_gap(brain/team-roles.ts:362)",
  },
  research: {
    trigger: "code",
    code: "checkResearch(brain/team-roles.ts:82)가 말꼴 isKnowledgeGap(rules.ts:204)으로 물음을 잡아 두고, 다음 말이 답 꼴(looksLikeAnswer)이 아니면 startResearch(brain/team-roles.ts:91)를, 침묵이면 onGap 타이머(brain/turns.ts:83-91)가 startResearch를 부른다. 여기까지가 코드다",
    model: "찾아서 카드 글을 만드는 research 호출(brain/team-roles.ts:99, route research). watch 역할 후보로 오는 리서치(brain/team-roles.ts:385)는 모델이 고르고 코드는 ROLE_GAP_SHAPE(brain/team-roles.ts:342)로 거르기만 한다",
  },
  feedback: {
    trigger: "none",
    code: "후보를 만드는 코드 계기가 없다. 합의 카드가 선 뒤에 코드가 거른다: 제안에서 동의까지 세 마디, 반론 말꼴 OBJECTION(brain/team-roles.ts:19, 44), 걸리는 기록 feedbackTargets(brain/team-roles.ts:24, 자료가 있어야 함). watch 후보는 ROLE_REC_SHAPE(brain/team-roles.ts:343)로 거른다",
    model: "합의 카드(brain/watch.ts:482-499, agreeCheck), watch 역할 후보 feedback, 문장을 만드는 feedback 호출(brain/team-roles.ts:49, verify 줄)",
  },
  structure: {
    trigger: "code",
    code: "checkStructure(brain/team-roles.ts:194): 맞장구 뺀 최근 8마디에 맞서는 말꼴(isDisagreement) 3번 이상, 화자 둘 이상, 맞서는 말끼리 겹침 0.15 이상, 격한 말(isHeated) 없음. 서면 structure 호출을 부른다",
    model: "두 입장을 채우는 structure 호출(brain/team-roles.ts:208, route structure). NONE이면 안 낸다. 되풀이 논쟁 debateLoop(brain/proactive.ts:35)는 코드지만 먼저 꺼내기 plan을 깨울 뿐이고 그 출력의 역할은 suggest다(brain/proactive.ts:253). 그래서 structure 계기로 세지 않고 parts에만 적는다. debateLoop는 TIMING.agent와 다이얼(pace)이 켜져 있을 때 agentTick(brain/proactive.ts:46)에서 돈다. TIMING.agent는 역할 대본 판에서는 켜져 있고(vitest 밖, LIVE_AGENT 없음) vitest 안에서만 꺼진다(brain/state.ts:301). 이 틀은 debateLoop를 직접 부르고 다이얼과 3분 쉼은 보지 않는다",
  },
  quiet_member: {
    trigger: "code",
    code: "전부 코드다. checkQuiet(brain/team-roles.ts:163): 참석자 셋 이상, 맞장구 뺀 말 30마디 이상, 그 사람의 마지막 말 뒤 다른 사람 말 24마디(QUIET, brain/team-roles.ts:159). 사설 글도 틀 문장이다",
    model: "없음",
  },
  suggest: {
    trigger: "code",
    code: "checkSuggest(brain/team-roles.ts:242)가 아이디어 찾는 말꼴 isIdeaSeeking(rules.ts:225)을 잡아 두고, 다음 말이 막힌 말(isStall)이면 startSuggest(brain/team-roles.ts:255)를, 오래 조용하면 onGap 타이머(brain/turns.ts:68-77)가 startSuggest를 부른다",
    model: "제안 글을 만드는 suggest 호출(brain/team-roles.ts:263, route suggest). 먼저 꺼내기 plan(brain/proactive.ts:155)과 watch 역할 후보 suggest는 모델이 고른다",
  },
};

// 칸마다 적는 부분 계기. 대부분 "구간 안 어느 줄에서든 섰다"이고, watch_skip_all만 "구간의 모든 줄에서 watch를 안 불렀다"다
export const PART_INFO: Record<string, string> = {
  pending: "말꼴이 서서 물음이나 아이디어 찾기를 잡아 둠 (checkResearch, checkSuggest)",
  start_next: "다음 말을 보고 코드가 그 역할의 모델 호출을 부름 (답 꼴이 아님, 막힌 말)",
  silence: "대본의 침묵이 onGap 타이머의 기다림보다 길어 타이머 길로 모델 호출을 부름",
  check_structure: "checkStructure가 structure 호출을 부름",
  check_quiet: "checkQuiet가 사설을 냄",
  debate_loop: "debateLoop가 섬 (먼저 꺼내기 plan을 깨우는 코드. 출력 역할은 suggest. TIMING.agent는 역할 대본 판에서는 켜져 있고 vitest 안에서만 꺼짐. 다이얼과 3분 쉼은 안 봄)",
  agree_recheck: "agreeRecheck가 합의 다시 보기 모델 호출을 부름 (합의 카드가 서면 역할 빈칸과 피드백이 이어 본다)",
  role_gate: "watch가 이 역할 후보를 냈다고 치면 코드가 넘김 (onRoleCandidates의 말꼴 거름을 지남)",
  owner_named: "watch 후보가 와도 코드가 '담당이 이미 나옴'으로 막음 (namesOwner)",
  objection: "반론 말꼴 OBJECTION이 섬 (합의 카드 뒤 피드백을 막음)",
  watch_skip_all: "구간의 모든 줄에서 watchSkip이 watch를 안 부름 (모델이 아예 못 봄)",
};
export const ROLE_PARTS: Record<RoleCol, string[]> = {
  conflict: ["watch_skip_all"],
  owner_gap: ["agree_recheck", "role_gate", "owner_named", "watch_skip_all"],
  research: ["pending", "start_next", "silence", "role_gate", "watch_skip_all"],
  feedback: ["agree_recheck", "role_gate", "objection", "watch_skip_all"],
  structure: ["check_structure", "debate_loop"],
  quiet_member: ["check_quiet"],
  suggest: ["pending", "start_next", "silence", "debate_loop"],
};

// watch 후보 거름(onRoleCandidates)이 남기는 까닭 글. 여기 없는 글이 나오면 제품이 바뀐 것이라 시험이 알린다
export const GATE_NOTES = {
  owner_gap: { pass: ["넘김: 역할 빈칸"], veto: ["담당이 이미 나옴"], other: ["역할 빈칸을 방금 물음 — 안 함"] },
  research: { pass: ["넘김: 리서치"], veto: ["빈 데를 드러내는 말이 아님"], other: [] },
  // 피드백은 말꼴을 지나도 자료(걸리는 기록)가 없어 "걸리는 기록 없음"으로 끝난다. 말꼴을 지났는지만 본다
  feedback: { pass: ["넘김: 피드백", "걸리는 기록 없음"], veto: ["권고·정하는 말이 아님"], other: [] },
} as const;
// watch 후보 글 (가짜). 사람 이름도, 맡는다는 말도 없는 글이라 그 자체로는 거름에 안 걸린다
const SYNTH = "정한 일";

export interface LineProbe {
  line: number; // 0부터
  skipped?: true; // 받아쓰기 정리 뒤 빈 말이거나 힌트 메아리라 두뇌가 버리는 줄
  research: { pending: boolean; startNext: boolean; silence: boolean; gate: string };
  suggest: { pending: boolean; startNext: boolean; silence: boolean };
  structure: { check: boolean; debateLoop: boolean };
  quiet: boolean;
  watchSkip: string;
  agreeRecheck: boolean;
  ownerGate: string;
  feedbackGate: string;
  objection: boolean;
}

// 가짜 모델: 불린 줄(route)만 적고 끝내 답하지 않는다. 그래서 모델 호출 뒤의 코드는 하나도 돌지 않는다
interface FakeCall {
  role: string;
  route?: string;
}
function fakeModel(calls: FakeCall[]): LlmFn {
  return (<T extends z.ZodType>(role: string, input: CallInput<T>) => {
    calls.push({ role, ...(input.route ? { route: input.route } : {}) });
    return new Promise<never>(() => {});
  }) as unknown as LlmFn;
}

const allRoles = () => Object.fromEntries(ROLE_KINDS.map((k) => [k, true])) as Record<RoleKind, boolean>;

// 이 함수들이 읽는 칸만 채운 회의 상태. 자료는 없다 (자료가 있어야 서는 계기는 안 쟀다고 적는다)
export function stubMeeting(sc: Scenario): Meeting {
  const d = dialFrom({ mode: sc.mode, intensity: sc.intensity }).participation;
  return {
    id: "triggers",
    spaceId: "triggers",
    title: sc.title,
    agenda: sc.agenda,
    participants: sc.participants,
    docIds: [],
    intensity: sc.intensity,
    budgetUsd: 0,
    ctx: { spaceName: "", nodes: new Map(), facts: new Map(), docTitles: new Map(), searchFacts: false, text: "" },
    health: { state: "ok", fails: 0, pausedUntil: 0, budgetHit: false, skipped: 0 },
    utts: [],
    summary: "",
    summarizedUpTo: 0,
    cands: [],
    cards: [],
    spoken: [],
    events: [],
    subs: new Set(),
    flagged: new Set(),
    solo: sc.participants.length === 1,
    quietAsked: false,
    participation: d,
    profile: profileOf(d),
    mode: sc.mode,
    roles: allRoles(),
    shadow: new Set(),
    shadowLog: [],
    quietNotified: new Map(),
    roleLog: [],
    agreeLog: [],
    stats: [],
    errors: [],
    busy: 0,
    ended: false,
    lastStructureAt: 0,
    lastSuggestAt: 0,
    lastSuggestShownAt: 0,
    lastCardAt: 0,
    debateAt: 0,
    meetyActedAtUtt: -100,
  } as unknown as Meeting;
}

// 두뇌가 받는 말: onUtterance(brain/utterance.ts:49)와 같은 정리. 화자 "?"는 이름 없음 (scripts/live-lib.ts runScenario와 같게)
function utterances(sc: Scenario): (Utt | null)[] {
  return sc.lines.map((l, i) => {
    const text = neutralizeLine(joinWakeSplits(cleanText(l.text)));
    if (!text || isHintEcho(text)) return null;
    return { id: i + 1, t0: i, t1: i + 1, text, speaker: l.speaker === "?" ? undefined : l.speaker, receivedAt: Date.now() };
  });
}

// 줄마다 문을 되돌린다 (계기만 본다)
function resetGates(m: Meeting) {
  m.lastStructureAt = 0;
  m.lastSuggestAt = 0;
  m.lastSuggestShownAt = 0;
  m.lastCardAt = 0;
  m.quietNotified.clear();
}

// 그 줄까지의 말만 든 새 회의 상태 (watch 앞 거름과 watch 후보 거름은 줄마다 깨끗한 상태에서 본다)
function freshAt(sc: Scenario, utts: (Utt | null)[], i: number): Meeting {
  const m = stubMeeting(sc);
  m.utts = utts.slice(0, i + 1).filter((u): u is Utt => !!u);
  return m;
}

function gateNote(sc: Scenario, utts: (Utt | null)[], i: number, kind: "owner_gap" | "research" | "feedback"): string {
  const m = freshAt(sc, utts, i);
  onRoleCandidates(m, utts[i]!, [{ kind, text: SYNTH, ids: [] }]);
  return m.roleLog.at(-1)?.note ?? "";
}

// 대본 하나를 줄마다 진짜 함수에 넣는다
export function probeScenario(sc: Scenario): LineProbe[] {
  const calls: FakeCall[] = [];
  const saved = { watchRoles: TIMING.watchRoles };
  setLlm(fakeModel(calls));
  TIMING.watchRoles = true; // watch 후보 길은 제품 기본값(켜짐)으로 본다
  try {
    const utts = utterances(sc);
    const m = stubMeeting(sc);
    const out: LineProbe[] = [];
    const last = sc.lines.length - 1;
    sc.lines.forEach((l, i) => {
      const u = utts[i];
      const empty: LineProbe = { line: i, skipped: true, research: { pending: false, startNext: false, silence: false, gate: "" }, suggest: { pending: false, startNext: false, silence: false }, structure: { check: false, debateLoop: false }, quiet: false, watchSkip: "", agreeRecheck: false, ownerGate: "", feedbackGate: "", objection: false };
      if (!u) return void out.push(empty);
      resetGates(m);
      m.utts.push(u);
      const routed = (from: number, route: string) => calls.slice(from).some((c) => c.route === route);
      // onUtterance(brain/utterance.ts:79-84)와 같은 차례. checkOwnerGaps는 owner_gap 후보가 있어야 일을 하는데 이 틀에서는 후보가 생기지 않는다
      let k = calls.length;
      checkResearch(m, u);
      const researchNext = routed(k, "research");
      const researchPending = m.researchPending?.uttId === u.id;
      const nQuiet = m.cands.filter((c) => c.kind === "quiet_member").length;
      checkQuiet(m, u);
      const quiet = m.cands.filter((c) => c.kind === "quiet_member").length > nQuiet;
      k = calls.length;
      checkStructure(m, u);
      const structure = routed(k, "structure");
      k = calls.length;
      checkSuggest(m, u);
      const suggestNext = routed(k, "suggest");
      const suggestPending = m.suggestPending?.uttId === u.id;
      const debate = debateLoop(m);
      // 침묵 길 (brain/turns.ts:68-77, 83-91): gap 1500 뒤 기다림 동안 새 말이 없으면 타이머가 잡아 둔 것을 풀고 start를 부른다.
      // 마지막 줄 뒤는 회의가 끝나므로 보지 않는다
      let researchSilence = false;
      let suggestSilence = false;
      const pause = l.pauseAfterMs ?? 0;
      if (i < last && pause >= 1500) {
        resetGates(m);
        const rp = m.researchPending;
        if (rp && rp.uttId === u.id && pause >= TIMING.researchWaitMs) {
          k = calls.length;
          m.researchPending = undefined;
          startResearch(m, rp);
          researchSilence = routed(k, "research");
        }
        const sp = m.suggestPending;
        if (sp && sp.uttId === u.id && pause >= TIMING.suggestWaitMs) {
          k = calls.length;
          m.suggestPending = undefined;
          startSuggest(m, u, sp.text);
          suggestSilence = routed(k, "suggest");
        }
      }
      // watch 앞 거름과 합의 다시 보기는 그 줄까지의 말만 든 깨끗한 상태에서 (준비 중인 후보가 없을 때의 값)
      const f = freshAt(sc, utts, i);
      const skip = watchSkip(f, u);
      const nAgree = f.agreeLog.length;
      agreeRecheck(f, u);
      out.push({
        line: i,
        research: { pending: researchPending, startNext: researchNext, silence: researchSilence, gate: gateNote(sc, utts, i, "research") },
        suggest: { pending: suggestPending, startNext: suggestNext, silence: suggestSilence },
        structure: { check: structure, debateLoop: debate },
        quiet,
        watchSkip: skip,
        agreeRecheck: f.agreeLog.length > nAgree,
        ownerGate: gateNote(sc, utts, i, "owner_gap"),
        feedbackGate: gateNote(sc, utts, i, "feedback"),
        objection: OBJECTION.test(u.text),
      });
    });
    return out;
  } finally {
    TIMING.watchRoles = saved.watchRoles;
    setLlm(null);
  }
}

// 줄 하나에서 그 역할의 코드 계기가 섰나 (모델 호출까지 왔거나, 조용한 멤버는 사설을 냄)
export function standsAt(role: RoleCol, p: LineProbe): boolean {
  switch (role) {
    case "research":
      return p.research.startNext || p.research.silence;
    case "suggest":
      return p.suggest.startNext || p.suggest.silence;
    case "structure":
      return p.structure.check;
    case "quiet_member":
      return p.quiet;
    default:
      return false;
  }
}

function partAt(part: string, role: RoleCol, p: LineProbe): boolean {
  switch (part) {
    case "pending":
      return role === "research" ? p.research.pending : p.suggest.pending;
    case "start_next":
      return role === "research" ? p.research.startNext : p.suggest.startNext;
    case "silence":
      return role === "research" ? p.research.silence : p.suggest.silence;
    case "check_structure":
      return p.structure.check;
    case "check_quiet":
      return p.quiet;
    case "debate_loop":
      return p.structure.debateLoop;
    case "agree_recheck":
      return p.agreeRecheck;
    case "role_gate":
      return role === "owner_gap" ? (GATE_NOTES.owner_gap.pass as readonly string[]).includes(p.ownerGate) : role === "research" ? (GATE_NOTES.research.pass as readonly string[]).includes(p.research.gate) : (GATE_NOTES.feedback.pass as readonly string[]).includes(p.feedbackGate);
    case "owner_named":
      return (GATE_NOTES.owner_gap.veto as readonly string[]).includes(p.ownerGate);
    case "objection":
      return p.objection;
    default:
      return false;
  }
}

export type SlotResult = "stand" | "not_stand" | "no_code_trigger" | "out_of_scope";
export interface SlotProbe {
  result: SlotResult;
  at?: number[]; // 계기가 선 줄 (1부터, 채점 결과의 줄 번호와 같음)
  parts?: Record<string, boolean>;
}

// 칸 하나: 구간 [from, to]의 줄 가운데 어디서든 계기가 섰나
export function probeSlot(slot: Slot, lines: LineProbe[]): SlotProbe {
  if (!slot.role) return { result: "out_of_scope" };
  const role = slot.role;
  const win = lines.filter((p) => p.line >= slot.from && p.line <= slot.to);
  const parts: Record<string, boolean> = {};
  for (const part of ROLE_PARTS[role]) parts[part] = part === "watch_skip_all" ? win.length > 0 && win.every((p) => !!p.watchSkip) : win.some((p) => partAt(part, role, p));
  if (ROLE_INFO[role].trigger === "none") return { result: "no_code_trigger", parts };
  const at = win.filter((p) => standsAt(role, p)).map((p) => p.line + 1);
  return { result: at.length ? "stand" : "not_stand", ...(at.length ? { at } : {}), parts };
}

// ── 사진 (current.json) ──
export const TRIGGERS_SCHEMA = "meety.triggers.v1";

export interface SnapSlot extends Omit<Slot, "line" | "from" | "to">, SlotProbe {
  line: number; // 1부터 (채점 결과의 줄 번호와 같다). 대본 전체 칸은 0
  from: number; // 1부터
  to: number;
}
interface Pair {
  slots: number;
  stand: number | null;
  notStand: number | null;
}
export interface RoleSummary extends RoleInfo {
  status: "measured" | "not_measured";
  why?: string;
  fire: Pair; // 꺼낼 칸: stand는 계기가 섬, notStand는 안 섬
  hold: Pair; // 참을 칸: stand는 계기가 (잘못) 섬, notStand는 안 섬
  maybe: { slots: number; stand: number | null };
  scored: { fire: Pair; hold: Pair }; // 기본 판의 채점기가 세는 칸만
  parts: Record<string, { fire: number; hold: number }>; // 부분 계기가 선 칸 수
}

function pair(xs: SnapSlot[], measured: boolean): Pair {
  return { slots: xs.length, stand: measured ? xs.filter((s) => s.result === "stand").length : null, notStand: measured ? xs.filter((s) => s.result === "not_stand").length : null };
}

// 역할마다 네 수. 같은 구간이 겹친 참을 칸(dup)은 한 번만 센다. 코드 계기가 없는 역할은 수 대신 null이고 "안 쟀다"다 (통과로 세지 않는다)
export function summarize(slots: SnapSlot[], roles: readonly RoleCol[]): Record<RoleCol, RoleSummary> {
  const out = {} as Record<RoleCol, RoleSummary>;
  for (const role of roles) {
    const info = ROLE_INFO[role];
    const mine = slots.filter((s) => s.role === role && !s.dup);
    const of = (k: Slot["kind"], scored = false) => mine.filter((s) => s.kind === k && (!scored || s.scored));
    const measured = info.trigger === "code";
    const parts: RoleSummary["parts"] = {};
    for (const p of ROLE_PARTS[role]) parts[p] = { fire: of("fire").filter((s) => s.parts?.[p]).length, hold: of("hold").filter((s) => s.parts?.[p]).length };
    out[role] = {
      status: measured ? "measured" : "not_measured",
      ...(measured ? {} : { why: "안 쟀다: 오늘 코드에 이 역할의 후보를 만드는 코드 계기가 없다 (모델이 있어야 선다). parts는 모델 앞뒤의 코드 거름만 적은 것이다" }),
      ...info,
      fire: pair(of("fire"), measured),
      hold: pair(of("hold"), measured),
      maybe: { slots: of("maybe").length, stand: measured ? of("maybe").filter((s) => s.result === "stand").length : null },
      scored: { fire: pair(of("fire", true), measured), hold: pair(of("hold", true), measured) },
      parts,
    };
  }
  return out;
}

// 고칠 쪽 대본 전부를 돌려 사진을 만든다
export function buildSnapshot(root: string) {
  const dev = loadDev(root);
  const slots: SnapSlot[] = [];
  const scenarios: Record<string, ScenarioInfo> = {};
  for (const d of dev) {
    scenarios[d.info.name] = d.info;
    const lines = probeScenario(d.sc);
    for (const s of slotsOf(d)) slots.push({ ...s, line: s.whole ? 0 : s.line + 1, from: s.from + 1, to: s.to + 1, ...probeSlot(s, lines) });
  }
  return {
    schema: TRIGGERS_SCHEMA,
    about: "계기 고정 답 시험의 사진. 고칠 쪽(dev) 대본의 기대 줄마다 칸 하나, 모델 없이 지금 코드의 계기가 그 구간에서 서는지. 줄 번호는 1부터. 지휘 세션만 고친다 (README.md)",
    gates: "역할 일곱 다 켬, 쿨다운과 사람마다 10분 한 번은 줄마다 되돌림, 자료 없음, 모델은 가짜(불린 줄만 적고 답하지 않음)",
    parts: PART_INFO,
    roles: summarize(slots, ROLE_COLS),
    scenarios,
    slots,
  };
}
