// 회의 중 미티의 두뇌. 회의 상태는 서버 메모리(Map)에 둔다.
// 흐름: 발화(final) → watch(빠른 판단) → 어긋남이면
//   (빠른 길) 회의 시작 때 만들어 둔 "어긋날 때 할 말"을 바로 준비 + verify는 뒤에서
//   (느린 길) 미리 만든 말이 없으면 speak(대사)·verify(근거 확인)를 같이 돌림
// → gap이 강도 기준을 넘었거나 이미 넘어 있으면 바로 speak.
// 11/10: 3,500줄을 src/lib/live/brain/*.ts로 나눴다(동작은 그대로). 이 파일은 예전에 내보내던 이름만 다시 내보낸다 — docs/plan/brain-structure.md
export { TIMING, getMeeting, setVoiceSink, shutdownMeetings } from "./brain/state";
export type { BackchannelEvent, Candidate, Card, Health, HealthState, Meeting, OutEvent, StatusEvent, ThinkEvent, Timing, VoiceEv } from "./brain/state";
export { info, snapshot, statusOf, subscribe } from "./brain/runtime";
export { startMeeting } from "./brain/lifecycle";
export { resetTemplateCache } from "./brain/templates";
export { onUtterance } from "./brain/utterance";
export { BATCH_GATE_MIN, SECOND_LOOK_MIN, applyWatch, earlyConflict, onPartial, tailAfter, watchSkip } from "./brain/watch";
export { QUIET, RESEARCH_CARD_GAP_MS, STRUCTURE, SUGGEST_AGAIN_MS } from "./brain/team-roles";
export { scrubIds, stripSpokenIds } from "./brain/speak";
export { capSpoken, earlyAck, firstPhrase, onPreAnswer } from "./brain/answer";
export { DEBATE, DEBATE_TRIGGER } from "./brain/proactive";
export { WEB, WEB_ACK, WEB_HOLD, WEB_NUDGE, WEB_WAIT, webJobFor } from "./brain/web";
export type { WebJob, WebLog, WebVia } from "./brain/web";
export { onSpeakerNamed } from "./brain/speakers";
export { RESPEAK_UNDER_MS, budgetState, onBarge, onGap, onParticipation, onRespond, onRoles, onSettings, onSpeechStart } from "./brain/turns";
export { buildChecklist, endMeeting, fixOneLine, scheduleChecklist, seoulDate } from "./brain/finish";
export { durableState, restoreMeeting } from "./brain/resume";
export type { DurableState, RestoreEvent } from "./brain/resume";
