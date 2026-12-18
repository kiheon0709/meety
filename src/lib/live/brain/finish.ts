// 미티 두뇌: finish (11/10 meeting.ts에서 나눔, 동작은 그대로 — docs/plan/brain-structure.md)
import { liveStore } from "../../../server/live-store";
import { liveRecordFrom } from "../record";
import { type AgentEvent, type ChecklistItem, type EndMeetingRes, type Evidence } from "../contract";
import { uttLine, type Utt } from "../context";
import { call } from "../llm";
import { ONE_LINE_FIX_SYSTEM, CHECKLIST_SYSTEM, ChecklistOut } from "../prompts";
import { TIMING } from "./state";
import type { Meeting } from "./state";
import { ask, emit, fail, record, track } from "./runtime";
import { flushBatch } from "./watch";
import { TRAIL, hold, isTrailRole } from "../trail";
import { OWNER_CHECK } from "./owner-check";
import { endOwnerWaits } from "./team-roles";

// ── 체크리스트 (회의 중에도, 끝에도) ─────────────────────────
// 손든 항목은 넣지 않는다 (화면이 따로 보여준다)
export function scheduleChecklist(m: Meeting, delayMs = TIMING.checklistDelayMs) {
  if (!m.agenda.some((a) => a.expected.length) || m.ended) return;
  clearTimeout(m.checklistTimer);
  m.checklistTimer = setTimeout(() => {
    if (m.checklistRunning || m.ended) return;
    m.checklistRunning = true;
    void track(m, buildChecklist(m))
      .then((items) => {
        if (!m.ended) emit(m, { type: "checklist", items, final: false });
      })
      .catch((e) => fail(m, "checklist", e))
      .finally(() => (m.checklistRunning = false));
  }, delayMs);
}

export async function buildChecklist(m: Meeting): Promise<ChecklistItem[]> {
  const pairs = m.agenda.flatMap((a) => a.expected.map((e) => ({ agenda: a.title, expected: e })));
  if (!pairs.length) return [];
  const transcript = m.utts
    .filter((u) => !u.echo)
    .map(uttLine)
    .join("\n");
  const { out, stat } = await ask(m, "summarize", {
    system: [CHECKLIST_SYSTEM],
    user: `## 안건 × 나와야 할 것\n${pairs.map((p, i) => `${i + 1}. ${p.agenda} — ${p.expected}`).join("\n")}\n\n## 녹취\n${transcript}`,
    schema: ChecklistOut,
    strict: true,
    maxTokens: 2000,
    meety: "checklist",
  });
  record(m, stat);
  return pairs.map((p, i) => {
    // 번호로 먼저 찾고(모델이 문구를 조금 바꿔 적는 일이 있다), 없으면 문구로
    const hit = out.items.find((x) => x.n === i + 1) ?? out.items.find((x) => x.agenda === p.agenda && x.expected === p.expected);
    const ev: Evidence[] = (hit?.utt_ids ?? [])
      .map((id) => m.utts.find((u) => u.id === id))
      .filter((u): u is Utt => !!u)
      .map((u) => ({ label: `지금 회의 — ${u.speaker ?? "누군가"}`, quote: u.text }));
    return { agenda: p.agenda, expected: p.expected, status: hit?.status ?? "open", note: hit?.note || undefined, evidence: ev };
  });
}

// ── 회의 끝 ───────────────────────────────────────────────
export function endMeeting(m: Meeting): Promise<EndMeetingRes> {
  if (!m.ending) {
    flushBatch(m); // 모아 둔 말도 합의 카드·체크리스트에 들어가게 (묶음은 회의가 끝나도 끝까지 본다)
    m.ended = true;
    clearTimeout(m.checklistTimer);
    m.ending = finish(m);
  }
  return m.ending;
}

export async function finish(m: Meeting): Promise<EndMeetingRes> {
  await m.chain;
  for (let i = 0; i < 100 && m.busy > 0; i++) await new Promise((r) => setTimeout(r, 100));
  // 역할 빈칸 담당 확인(MEETY_OWNER_CHECK): 동의를 기다리던 watch 후보는 회의 끝으로 남긴다 (off면 이 칸만 보고 지나간다)
  if (OWNER_CHECK.mode !== "off") endOwnerWaits(m);
  // 사건 기록: 회의가 끝날 때 아직 내보내지 못한 후보는 끝 상태를 "끝남"으로 남긴다 (후보마다 끝 상태 하나)
  if (TRAIL.on) for (const c of m.cands) if ((c.state === "preparing" || c.state === "ready" || c.state === "delivering") && isTrailRole(c.kind)) hold(m, Date.now(), c.kind, "ended", { actionId: c.actionId, uttId: c.uttId });
  // 사건 기록: 다음 말이나 쉼을 기다리던 리서치 물음과 아이디어 찾기도 회의가 끝나 안 본 채로 남는다 (그 물음 발화의 판정)
  if (TRAIL.on && m.researchPending) hold(m, Date.now(), "research", "ended", { uttId: m.researchPending.uttId, at: "pending" });
  if (TRAIL.on && m.suggestPending) hold(m, Date.now(), "suggest", "ended", { uttId: m.suggestPending.uttId, at: "pending" });

  let items: ChecklistItem[] = [];
  try {
    items = await buildChecklist(m);
  } catch (e) {
    fail(m, "checklist", e);
    items = m.agenda.flatMap((a) => a.expected.map((e) => ({ agenda: a.title, expected: e, status: "open" as const, note: "확인하지 못했어요", evidence: [] })));
  }
  m.checklist = items;

  // 녹취 전체를 기존 정리 파이프라인으로. 발화 배열을 그대로 넘긴다 — 글을 다시 줄로 나누지 않으니
  // 한 발화 속 "이름:"이 다른 사람 말이 되지 않는다 (S9 V4). 미티의 말은 넣지 않는다(화자 "미티"가 팀원으로 잡히지 않게).
  try {
    // 등록 안 한 목소리는 임시 화자 "화자 N"으로 적고 speakerTemp를 단다 (회의 뒤 누구 말인지 고치기, 5번 계약 3-3절)
    const utts = m.utts.map((u, i) => {
      const temp = !!u.tempSpeaker && (!u.speaker || u.speaker === u.tempSpeaker);
      return { idx: i + 1, speaker: u.speaker?.trim() || u.tempSpeaker || "?", text: u.text, ...(temp ? { speakerTemp: true } : {}) };
    });
    const store = liveStore(); // MEETY_STORE=sqlite|postgres (src/server/live-store.ts)
    if (utts.length) {
      const transcript = utts.map((u) => `${u.speaker}: ${u.text}`).join("\n");
      const s = await store.createMeeting({ teamId: m.spaceId, meetingId: m.id, title: m.title, heldAt: seoulDate(m.startedAt), transcript, utterances: utts });
      m.sessionId = s.id;
      await store.saveLiveRecord(s.id, liveRecordFrom(m, items)); // 회의 뒤 정리 화면·다음 회의 준비가 읽는다 (S10)
      if (process.env.LIVE_AUTO_PROCESS !== "0") void store.process(s.id).then(() => fixOneLine(m, s.id)).catch((e) => fail(m, "process", e));
    } else await store.endEmpty(m.spaceId, m.id);
  } catch (e) {
    fail(m, "createSession", e);
  }
  // 말로 회의를 끝내면 화면은 /end 응답을 못 받으니, 끝 체크리스트에 정리 회의 번호를 붙인다 (계약 확장)
  emit(m, { type: "checklist", items, final: true, ...(m.sessionId ? { sessionId: m.sessionId } : {}) } as AgentEvent);
  return { sessionId: m.sessionId, items };
}

// 회의 날짜는 한국 시간으로 (11/2 새벽 1시 반 회의가 UTC로 "11. 1."이 됨)
export function seoulDate(ms: number): string {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Seoul" }).format(new Date(ms));
}

// 정리가 끝난 뒤 한 줄 요약이 미티가 기록으로 답한 지난 결정을 "못 정함"으로 썼으면 바로잡는다 (정리 파이프라인은 사람 말만 읽는다).
// 부름 대답 가운데 지난 기록·자료가 근거인 것만 준다 — 웹에서 찾은 건 기록이 아니라 안 준다.
export async function fixOneLine(m: Meeting, sessionId: string): Promise<void> {
  const answers = m.cands.filter((c) => c.kind === "answer" && c.state !== "dropped" && c.evidence.some((e) => e.nodeId || e.docId) && !c.evidence.some((e) => e.label.startsWith("웹 ·")));
  if (!answers.length) return;
  const cur = await liveStore().getTopics(sessionId);
  if (!cur?.one_line) return;
  const qa = answers.map((c) => `- ${uttLine(m.utts.find((u) => u.id === c.uttId) ?? { id: c.uttId, t0: 0, t1: 0, text: "", receivedAt: 0 })} → 미티: ${c.sentences.join(" ")} (근거: ${c.evidence.map((e) => e.label).slice(0, 2).join(" / ")})`).join("\n");
  const transcript = m.utts.filter((u) => !u.echo).map((u) => `${u.speaker ?? "?"}: ${u.text}`).join("\n");
  // Sonnet(verify) — Haiku는 셋에 한 번 틀린 요약을 OK로 넘겼다 (scripts/live-oneline-check.ts)
  const r = await call("verify", { system: [ONE_LINE_FIX_SYSTEM], user: `## 녹취\n${transcript}\n\n## 지금 한 줄 요약\n${cur.one_line}\n\n## 미티가 기록에서 찾아 답한 것\n${qa}`, maxTokens: 300, meety: "summary" });
  record(m, r.stat);
  const line = r.text.trim().split("\n")[0].trim().replace(/^[^:：]{0,15}요약\s*[:：]\s*/, ""); // "고친 한 줄 요약: …" 머리를 뗀다
  if (!line || /^OK\b/i.test(line)) return;
  await liveStore().setTopics(sessionId, { ...cur, one_line: line });
  m.oneLineFix = { from: cur.one_line, to: line };
}
