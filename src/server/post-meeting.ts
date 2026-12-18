// 회의 뒤 정리 (Postgres 판). 단계와 규칙은 SQLite 판 src/lib/service.ts processSession과 같다:
// ① 주제 → ② 변화 뽑기 → ③ 검수 → ④ 저장(HEAD 다시 만들기) → ⑤ 브리핑. 단계는 meetings.stage에 적어 화면이 본다.
// 모델 호출은 src/lib/agent.ts(라우터 call)를 그대로 쓰고, 호출마다 팀 사용량(usage_events)을 남긴다.
// 아직 안 옮긴 것: 디스코드 알림(옛 connections 표). docs/plan/backend-results.md 남은 일
import { and, asc, eq, inArray, isNull, max } from "drizzle-orm";
import { addUsage, extractCommits, extractTopics, generateBriefing, verifyCommits, type Usage } from "../lib/agent";
import { changeBuilder } from "../lib/commit-rules";
import { compactHead } from "../lib/head";
import { digestText, liveHintsOff } from "../lib/live/record";
import { promoteAgreed, splitUtterances } from "../lib/service";
import type { Change, LiveRecord } from "../lib/types";
import { loadHead, seoulDay } from "./brain-data";
import { getDb, schema } from "./db";
import { lockTeam, logEvent, markBriefingStale, rebuildHead, type Tx } from "./ledger";
import { HttpError } from "./http";
import { canReprocess } from "./stuck";
import { errForLog } from "./log";
import { genId } from "./teams";
import { recordUsage, type UsageInput } from "./usage";

const { meetings, sources, comments, members, nodes, commits, briefings } = schema;

export interface ProcessResult {
  commits: number;
  pending: number;
  changes: number;
  skipped: string[];
  usage: Usage;
}

// 같은 팀의 두 회의를 동시에 정리하면 노드 번호가 겹친다. 한 프로세스 안에서 하나씩 (저장은 팀 행 잠금으로 한 번 더 막는다)
declare global {
  var __meetyProcessingTeams: Set<string> | undefined;
}
const processingTeams = (globalThis.__meetyProcessingTeams ??= new Set());

// 모델 한 번 부른 값을 팀 사용량에 남긴다
async function noteUsage(teamId: string, meetingId: string | null, kind: UsageInput["kind"], u: Usage) {
  await recordUsage({ teamId, meetingId, kind, model: u.model, inputTokens: u.input_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens, outputTokens: u.output_tokens, costUsd: u.cost_usd });
}

async function setStage(meetingId: string, stage: string, detail?: string) {
  await getDb()
    .update(meetings)
    .set({ stage, stageDetail: detail ?? null })
    .where(eq(meetings.id, meetingId));
}

const knownNames = (names: string[]) => names.filter((n) => n && n.trim() && n.trim() !== "?");

// 참석자가 한 명이고 사람 화자도 목소리를 등록 안 한 "화자 N" 하나뿐이면 그 참석자 이름. 모델에 주는 글에서만 바꾼다
// (11/14 맥미니 시험: 혼자 한 회의의 한 줄 요약이 "화자 1이 …"). 저장된 녹취의 화자는 그대로 두고 회의 뒤 화자 고치기로 바꾼다
export function soloSpeaker(prepNames: string[], srcs: { speaker: string; speakerLabel: string | null }[]): string | null {
  if (prepNames.length !== 1 || !srcs.length) return null;
  return new Set(srcs.map((s) => s.speaker)).size === 1 && srcs.every((s) => s.speakerLabel && s.speaker === s.speakerLabel) ? prepNames[0] : null;
}

export async function processMeeting(meetingId: string): Promise<ProcessResult> {
  const db = getDb();
  const [session] = await db.select().from(meetings).where(eq(meetings.id, meetingId));
  if (!session) throw new Error("회의 없음");
  if (session.status === "done") throw new Error("이미 처리된 회의");
  const teamId = session.teamId;
  if (processingTeams.has(teamId)) throw new Error("이 팀의 다른 회의를 정리하는 중이에요. 끝나면 다시 해 주세요.");
  processingTeams.add(teamId);
  await db.update(meetings).set({ status: "processing", error: null }).where(eq(meetings.id, meetingId));
  await setStage(meetingId, "queued", "잠시만요");
  const heldAt = seoulDay(session.heldAt);

  try {
    const srcs = await db.select().from(sources).where(eq(sources.meetingId, meetingId)).orderBy(asc(sources.idx));
    const prepNames = knownNames((session.prep as { participants?: string[] } | null)?.participants ?? []);
    const soloName = soloSpeaker(prepNames, srcs);
    const utterances = srcs.map((s) => ({ idx: s.idx, speaker: soloName ?? s.speaker, text: s.text }));
    // 회의 사이에 화면에 남긴 댓글도 발화로 같이 읽는다 (번호는 회의 발화 뒤로 이어서)
    const cms = await db
      .select({ id: comments.id, text: comments.text, sourceId: comments.sourceId, speaker: members.name, nodeTitle: nodes.title })
      .from(comments)
      .innerJoin(members, eq(members.id, comments.memberId))
      .leftJoin(nodes, and(eq(nodes.teamId, comments.teamId), eq(nodes.id, comments.nodeId)))
      .where(and(eq(comments.teamId, teamId), isNull(comments.consumedBy)))
      .orderBy(asc(comments.createdAt));
    const commentsFrom = cms.length ? utterances.length + 1 : undefined;
    const commentUtts = cms.map((c, i) => ({ idx: utterances.length + 1 + i, speaker: c.speaker, text: `(회의 사이에 "${c.nodeTitle ?? ""}"에 남긴 댓글) ${c.text}` }));
    const allUtts = [...utterances, ...commentUtts];

    // ① 주제 파악
    await setStage(meetingId, "topics", `${utterances.length}마디${cms.length ? ` · 댓글 ${cms.length}개` : ""} 읽는 중`);
    const t = await extractTopics(allUtts, prepNames);
    await noteUsage(teamId, meetingId, "post_meeting", t.usage);
    await db.update(meetings).set({ topics: { topics: t.topics, one_line: t.one_line } }).where(eq(meetings.id, meetingId));
    let usage = t.usage;
    // 단계별 비용 (sqlite 판 service.ts와 같게, usage.stages)
    const stages: Record<string, number> = { topics: t.usage.cost_usd, extract: 0, verify: 0, briefing: 0 };
    await db.transaction(async (tx) => {
      await logEvent(tx, {
        teamId,
        kind: "read",
        refType: "session",
        refId: meetingId,
        title: `"${session.title}" ${utterances.length}마디${cms.length ? `와 댓글 ${cms.length}개` : ""}를 읽었어요`,
        detail: t.topics.length ? `주제: ${t.topics.join(", ")}` : null,
      });
      await noteRevisits(tx, teamId, meetingId, session.title, t.topics);
    });

    // ②~④ 조각 단위로: 긴 녹취(150마디 초과)는 나눠서, 앞 조각을 저장하고 HEAD를 다시 만든 뒤 다음 조각이 그 HEAD를 본다
    const chunks = splitUtterances(allUtts, 150);
    // 미티와 한 회의면 회의 중 결과를 길잡이로 Sonnet이 정리한다 (sqlite 판 service.ts와 같게 기본 켬, MEETY_LIVE_HINTS·GALPI_LIVE_HINTS=0이면 끔)
    const liveHints = liveHintsOff() ? undefined : digestText((session.liveRecord as unknown as LiveRecord | null)?.digest) || undefined;
    const idxToId = new Map<number, number>(srcs.map((s) => [s.idx, s.id]));
    for (const [i, c] of cms.entries()) if (c.sourceId) idxToId.set(utterances.length + 1 + i, c.sourceId);
    const skipped: string[] = [];
    const saved: { id: string; message: string; pending: boolean; review_reason: string | null; changes: Change[] }[] = [];
    let pending = 0;
    let changeCount = 0;
    const topicSet = new Set(t.topics.map((x) => x.replace(/\s/g, "")));
    for (const [ci, chunk] of chunks.entries()) {
      const part = chunks.length > 1 ? ` (${ci + 1}/${chunks.length} 조각)` : "";
      const head = await loadHead(teamId);
      const compact = compactHead(head);
      const related = compact.length > 60 ? compact.filter((n) => topicSet.has(n.topic.replace(/\s/g, "")) || n.status === "open" || n.type === "decision") : compact;
      await setStage(meetingId, "extract", `주제 ${t.topics.slice(0, 4).join(", ")}${t.topics.length > 4 ? " …" : ""}, 지난 맥락 ${related.length}개와 견주는 중${part}`);
      const ex = await extractCommits({ head: related, utterances: chunk, sessionTitle: session.title, heldAt, commentsFrom, ...(liveHints ? { liveHints } : {}) });
      await noteUsage(teamId, meetingId, "post_meeting", ex.usage);
      usage = addUsage(usage, ex.usage);
      stages.extract += ex.usage.cost_usd;

      // ③ 검수
      await setStage(meetingId, "verify", `업데이트 후보 ${ex.commits.length}개 검수 중${part}`);
      const v = await verifyCommits({ head: related, utterances: chunk, commits: ex.commits, heldAt });
      await noteUsage(teamId, meetingId, "post_meeting", v.usage);
      usage = addUsage(usage, v.usage);
      stages.verify += v.usage.cost_usd;
      skipped.push(...v.dropped.map((d) => `검수에서 버림: ${d}`));
      promoteAgreed(v.commits, chunk);

      // ④ 저장: 팀 행을 잠그고 노드 번호와 커밋 순번을 정한다
      await setStage(meetingId, "save", `업데이트 ${v.commits.length}개 반영 중${part}`);
      await db.transaction(async (tx) => {
        const team = await lockTeam(tx, teamId);
        const rules = changeBuilder(head, team.nextNodeSeq, idxToId, skipped);
        const [{ m }] = await tx.select({ m: max(commits.seq) }).from(commits).where(eq(commits.teamId, teamId));
        let seq = m ?? 0;
        const deadline = team.reviewHours > 0 ? new Date(Date.now() + team.reviewHours * 3600_000) : null;
        let any = false;
        for (const ac of v.commits) {
          const built = rules.build(ac);
          if (!built) continue;
          seq += 1;
          any = true;
          changeCount += built.changes.length;
          if (built.needsReview) pending += 1;
          const id = genId("c");
          await tx.insert(commits).values({
            id,
            teamId,
            meetingId,
            seq,
            message: ac.message,
            status: built.needsReview ? "pending" : "applied",
            needsReview: built.needsReview,
            reviewReason: built.reason,
            reviewDeadline: built.needsReview ? deadline : null,
            changes: built.changes,
          });
          saved.push({ id, message: ac.message, pending: built.needsReview, review_reason: built.reason, changes: built.changes });
        }
        await tx.update(schema.teams).set({ nextNodeSeq: rules.nodeSeq() }).where(eq(schema.teams.id, teamId));
        if (any) await markBriefingStale(tx, teamId);
        await rebuildHead(tx, teamId);
      });
    }
    await db.transaction(async (tx) => {
      if (cms.length)
        await tx
          .update(comments)
          .set({ consumedBy: meetingId })
          .where(
            inArray(
              comments.id,
              cms.map((c) => c.id),
            ),
          );
      await logSaveEvents(tx, teamId, meetingId, saved, skipped);
    });

    // ⑤ 브리핑 (실패해도 정리는 성공)
    await setStage(meetingId, "briefing", "다음 회의 브리핑 쓰는 중");
    try {
      const bu = await refreshBriefing(teamId);
      usage = addUsage(usage, bu);
      stages.briefing += bu.cost_usd;
    } catch (e) {
      skipped.push(`브리핑 실패: ${e instanceof Error ? e.message : String(e)}`);
    }

    const done = saved.length;
    await db
      .update(meetings)
      .set({ status: "done", usage: { ...usage, skipped, stages }, stage: "done", stageDetail: `업데이트 ${done}개, 한 번 봐 주세요 ${pending}개` })
      .where(eq(meetings.id, meetingId));
    return { commits: done, pending, changes: changeCount, skipped, usage };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await db.update(meetings).set({ status: "error", error: msg, stage: "error", stageDetail: msg }).where(eq(meetings.id, meetingId));
    await db.transaction((tx) => logEvent(tx, { teamId, kind: "error", refType: "session", refId: meetingId, title: `"${session.title}" 정리하다가 멈췄어요`, detail: msg }));
    throw e;
  } finally {
    processingTeams.delete(teamId);
  }
}

// 이번 회의 주제 중 이미 정했거나 바뀐 것과 겹치는 주제를 소식에 남긴다 (모델 호출 없음, 옛 noteRevisits와 같은 규칙)
async function noteRevisits(tx: Tx, teamId: string, meetingId: string, title: string, topics: string[]) {
  if (!topics.length) return;
  const norm = (s: string) => s.replace(/\s/g, "");
  const head = await loadHead(teamId, tx);
  const settled = head.filter((n) => (n.type === "question" && n.status === "resolved") || (n.type === "decision" && n.status === "superseded"));
  if (!settled.length) return;
  const ms = new Map((await tx.select({ id: meetings.id, heldAt: meetings.heldAt }).from(meetings).where(eq(meetings.teamId, teamId))).map((m) => [m.id, seoulDay(m.heldAt)]));
  const cs = new Map((await tx.select({ id: commits.id, meetingId: commits.meetingId }).from(commits).where(eq(commits.teamId, teamId))).map((c) => [c.id, c.meetingId]));
  const hits: string[] = [];
  const seen = new Set<string>();
  for (const tp of topics) {
    const key = norm(tp);
    for (const n of settled) {
      const nt = norm(n.topic);
      if (!nt || seen.has(n.id)) continue;
      if (nt === key || (key.length >= 2 && (nt.includes(key) || key.includes(nt)))) {
        seen.add(n.id);
        const when = ms.get(cs.get(n.updated_commit_id) ?? "");
        hits.push(`${n.type === "question" ? "안건" : "결정"} "${n.title}": ${when ? `${Number(when.slice(5, 7))}월 ${Number(when.slice(8, 10))}일에 ` : ""}${n.type === "question" ? "정리됐어요" : "바뀌었어요"}`);
      }
    }
  }
  if (!hits.length) return;
  await logEvent(tx, { teamId, kind: "read", refType: "session", refId: meetingId, title: `"${title}"에서 전에 정했던 주제가 다시 나왔어요`, detail: hits.slice(0, 5).join("\n") });
}

// 저장 뒤 미티가 한 일을 소식에 남긴다: 반영, 물어봄, 버림, 새 할 일 (옛 logSaveEvents와 같은 규칙)
async function logSaveEvents(tx: Tx, teamId: string, meetingId: string, saved: { id: string; message: string; pending: boolean; review_reason: string | null; changes: Change[] }[], skipped: string[]) {
  const team = await tx.select({ id: members.id, name: members.name }).from(members).where(eq(members.teamId, teamId));
  const everyone = team.map((m) => m.id);
  const applied = saved.filter((c) => !c.pending);
  const asked = saved.filter((c) => c.pending);
  if (applied.length) await logEvent(tx, { teamId, kind: "applied", refType: "session", refId: meetingId, title: `업데이트 ${applied.length}개를 맥락에 반영했어요`, detail: applied.map((c) => c.message).join("\n") });
  for (const c of asked)
    await logEvent(tx, {
      teamId,
      kind: "asked",
      refType: "commit",
      refId: c.id,
      title: `한 번 봐주세요: ${c.message}`,
      detail: c.review_reason ? `${c.review_reason} 반대가 없으면 그대로 확정할게요.` : "같이 정한 걸 바꾸는 변경이라 물어볼게요. 반대가 없으면 그대로 확정할게요.",
      notify: everyone,
    });
  if (!applied.length && !asked.length) await logEvent(tx, { teamId, kind: "applied", refType: "session", refId: meetingId, title: "이 회의로 바뀐 맥락은 없었어요" });
  const dropped = skipped.filter((x) => x.startsWith("검수에서 버림") || x.startsWith("출처 없음"));
  if (dropped.length)
    await logEvent(tx, {
      teamId,
      kind: "dropped",
      refType: "session",
      refId: meetingId,
      title: `${dropped.length}개는 근거가 약하거나 중복이라 버렸어요`,
      detail: dropped.map((d) => d.replace(/^검수에서 버림: |^출처 없음: /, "")).join("\n"),
    });
  for (const c of saved)
    for (const ch of c.changes) {
      if (ch.op !== "add" || ch.node.type !== "action" || !ch.node.owner) continue;
      const owner = team.find((m) => m.name === ch.node.owner);
      await logEvent(tx, { teamId, kind: "todo", refType: "node", refId: ch.node_id, title: `${ch.node.owner} 담당 할 일이 생겼어요: ${ch.node.title}`, detail: ch.node.body || null, notify: owner ? [owner.id] : [] });
    }
}

// 다음 회의 전 브리핑을 새로 쓴다 (옛 refreshBriefing과 같은 입력). 쓴 모델 값을 돌려준다
export async function refreshBriefing(teamId: string): Promise<Usage> {
  const db = getDb();
  const [team] = await db.select({ name: schema.teams.name }).from(schema.teams).where(eq(schema.teams.id, teamId));
  if (!team) throw new Error("팀 없음");
  const head = await loadHead(teamId);
  const cs = await db
    .select({ id: commits.id, meetingId: commits.meetingId, message: commits.message })
    .from(commits)
    .where(and(eq(commits.teamId, teamId), inArray(commits.status, ["applied", "pending"]), eq(commits.reverted, false)))
    .orderBy(asc(commits.seq));
  const last = cs.at(-1)?.meetingId;
  const recent = cs.filter((c) => c.meetingId === last).map((c) => c.message);
  const { content, usage } = await generateBriefing({ head, recentCommitMessages: recent, spaceName: team.name });
  await noteUsage(teamId, null, "briefing", usage);
  const row = { teamId, headCommitId: cs.at(-1)?.id ?? null, content, usage, stale: false, createdAt: new Date() };
  await db.transaction(async (tx) => {
    await tx.insert(briefings).values(row).onConflictDoUpdate({ target: briefings.teamId, set: row });
    await logEvent(tx, { teamId, kind: "briefing", refType: "briefing", refId: teamId, title: "다음 회의 전 브리핑을 새로 썼어요", detail: firstLines(content) });
  });
  return usage;
}

function firstLines(md: string, n = 3): string {
  return md
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => /^[-*]\s+/.test(l))
    .slice(0, n)
    .map((l) => l.replace(/^[-*]\s+/, "").replace(/\*\*/g, ""))
    .join("\n");
}

// ───────── 다시 정리하기 ─────────
// 정리하던 작업자가 다시 뜨면 회의가 processing에 남는다 (정리는 작업자 프로세스 안에서 돈다). 실패(error)도 같은 길로.
// 회의가 끝나고 STUCK_MINUTES가 지나도 processing이면 멈춘 것으로 본다. 반쯤 저장된 이 회의의 기록은 지우고 처음부터 다시 정리한다.
// 정리는 이 프로세스(웹)에서 뒤로 돈다. 화면은 GET .../status로 본다
export async function reprocessMeeting(teamId: string, meetingId: string): Promise<void> {
  const db = getDb();
  await db.transaction(async (tx) => {
    await lockTeam(tx, teamId);
    const [m] = await tx.select().from(meetings).where(and(eq(meetings.teamId, teamId), eq(meetings.id, meetingId))).for("update");
    if (!m) throw new HttpError("not_found", "회의를 찾지 못했어요");
    if (!canReprocess(m)) throw new HttpError("conflict", m.status === "processing" ? "아직 정리하고 있어요. 조금 더 기다려 주세요" : "다시 정리할 수 없는 회의예요");
    await tx.delete(commits).where(and(eq(commits.teamId, teamId), eq(commits.meetingId, meetingId)));
    await rebuildHead(tx, teamId);
    await tx.update(meetings).set({ status: "processing", error: null, stage: "queued", stageDetail: "다시 정리해요", endedAt: new Date() }).where(eq(meetings.id, meetingId));
  });
  void processMeeting(meetingId).catch((e) => console.error("[post-meeting] 다시 정리 실패", meetingId, errForLog(e)));
}
