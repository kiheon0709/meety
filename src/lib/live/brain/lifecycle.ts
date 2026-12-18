// 미티 두뇌: lifecycle (11/10 meeting.ts에서 나눔, 동작은 그대로 — docs/plan/brain-structure.md)
import crypto from "node:crypto";
import { type StartMeetingReq } from "../contract";
import { dialFrom, profileOf, resolveBudget, resolveRoles } from "../roles";
import { buildContext } from "../context";
import { allowedDocIds } from "../docs";
import { llmReady } from "../llm";
import { TIMING, meetings } from "./state";
import type { Meeting } from "./state";
import { fail, setHealth, track } from "./runtime";
import { prepareTemplates } from "./templates";
import { watchTimeLimit } from "./time-limit";

// ── 시작 ─────────────────────────────────────────────────
// budgetUsd: 회의 비용 상한 (계약 확장 StartMeetingReq.budgetUsd, 없으면 환경변수 LIVE_MEETING_BUDGET_USD)
// secondsLeft: 팀의 남은 베타 시간 (prepareLiveStart가 넣는다, 없으면 한도 없음)
export function startMeeting(req: StartMeetingReq & { budgetUsd?: number; secondsLeft?: number }): Meeting {
  const participants = (req.participants ?? []).map((p) => p.trim()).filter(Boolean);
  // 참여도: participation > mode > intensity 순으로 초깃값. 다이얼을 줬으면 말 차례 강도도 다이얼이 정한다
  const dial = dialFrom(req);
  const profile = profileOf(dial.participation);
  // 자료는 그 스페이스에 묶인 것만 (S9 V9)
  const docIds = allowedDocIds(req.spaceId, req.docIds ?? []);
  const ctx = buildContext({ spaceId: req.spaceId, title: req.title, agenda: req.agenda, participants, docIds, venue: req.venue });
  const m: Meeting = {
    id: req.meetingId ?? crypto.randomUUID(), // Postgres 저장소면 회의 행 id (prepareLiveStart가 넣음)
    controlToken: crypto.randomUUID(),
    spaceId: req.spaceId,
    title: req.title,
    agenda: req.agenda,
    participants,
    docIds,
    venue: req.venue,
    intensity: dial.explicit ? profile.intensity : req.intensity,
    budgetUsd: typeof req.budgetUsd === "number" && req.budgetUsd > 0 ? req.budgetUsd : TIMING.budgetUsd,
    mode: req.mode,
    host: req.host?.trim() || participants[0],
    participation: profile.participation,
    profile,
    rolesOverride: req.roles,
    roles: resolveRoles(profile, req.roles),
    shadow: new Set(req.shadow ?? []),
    shadowLog: [],
    budget: resolveBudget(req.budget),
    voiceLedger: [],
    lastCardAt: 0,
    quietNotified: new Map(),
    drafts: new Map(),
    partialLog: [],
    lateLog: [],
    lastStructureAt: 0,
    lastSuggestAt: 0,
    lastSuggestShownAt: 0,
    batch: [],
    ctx,
    health: { state: "ok", fails: 0, pausedUntil: 0, budgetHit: false, skipped: 0 },
    templates: new Map(),
    templatesReady: Promise.resolve(),
    utts: [],
    summary: "",
    summarizedUpTo: 0,
    lastSummaryT: 0,
    summarizing: false,
    cands: [],
    flagged: new Set(),
    lastConflictAt: 0,
    conflictsSpoken: 0,
    cards: [],
    spoken: [],
    events: [],
    subs: new Set(),
    lastGap: null,
    lastSpeechAt: 0,
    meetyActedAtUtt: -10,
    solo: (req.participants ?? []).length === 1 && req.mode !== "presentation",
    speakersSeen: new Set(),
    soloLog: [],
    answerQ: [],
    answering: false,
    preAnswers: new Map(),
    callDrafts: new Map(),
    firstPartialAt: new Map(),
    lastPartial: new Map(),
    lastPartialAt: 0,
    lastAnsweredUtt: 0,
    lastAnswerAt: 0,
    streamingFor: 0,
    fillerUtt: 0,
    answered: new Set(),
    awaitCall: undefined,
    lastFillerAt: 0,
    lastFillerText: "",
    quietAsked: false,
    stateText: "",
    stateAtReal: 0,
    stateBusy: false,
    planBusy: false,
    planAtReal: 0,
    planDue: "",
    lastProactiveAt: 0,
    debateAt: 0,
    proposed: [],
    found: [],
    planLog: [],
    openingScheduled: false,
    lastBackchannelAt: 0,
    thoughts: [],


    openingIds: new Set(),
    chain: Promise.resolve(),
    busy: 0,
    checklistRunning: false,
    ended: false,
    stats: [],
    tokenLog: [],
    watchLog: [],
    decideLog: [],
    agreeLog: [],
    roleLog: [],
    decideStats: [],
    echoLog: [],
    webCalls: 0,
    webJobs: [],
    webHeld: [],
    webLog: [],
    startedAt: Date.now(),
    errors: [],
  };
  meetings.set(m.id, m);
  watchTimeLimit(m, req.secondsLeft); // 베타 팀 시간 한도 (없으면 아무것도 안 함)
  if (!llmReady()) {
    setHealth(m, "down", "no_key", "모델 키가 없어서 이번 회의는 기록만 해요. 설정 명령·호출어·회의 끝은 돼요.");
    return m;
  }
  m.templatesReady = track(m, prepareTemplates(m)).catch((e) => fail(m, "templates", e));
  return m;
}
