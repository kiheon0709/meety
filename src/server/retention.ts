// 베타 판 "끝나면 지우기". MEETY_EPHEMERAL=1이면 모든 팀에 적용한다.
// 지우는 것과 때 (시간은 환경변수로 바꾼다)
// - 회의 정리가 끝나면 (MEETY_EPHEMERAL_TRANSCRIPT_MINUTES, 기본 0분): 그 회의의 받아쓰기 원문(sources 발화, meetings.transcript),
//   실시간 이벤트(live_events), 실시간 스냅숏, 정리에 쓴 회의 중 메모(live_record.digest)
// - 회의가 끝나고 MEETY_EPHEMERAL_RESULT_HOURS(기본 24)시간 뒤: 그 회의 행과 정리(요약, 결정, 할 일). 결정 기록(HEAD)은 남은 기록으로 다시 만든다
// - 팀의 마지막 활동(회의 끝, 자료 올림, 목소리 등록) 뒤 MEETY_EPHEMERAL_TEAM_HOURS(기본 24)시간: 팀 데이터 전부 (purgeTeamData)
// 때는 DB의 시각(meetings.ended_at, docs.created_at 등)으로 정하고 주기적으로 훑는다(MEETY_EPHEMERAL_SWEEP_SECONDS, 기본 60).
// 서버가 다시 떠도 다음 훑기에서 지난 것을 지운다. 훑기는 웹 프로세스(src/instrumentation.ts)에서 돈다: 올린 원본 파일과 사실 캐시가 웹 볼륨에 있어서.
// 계정과 팀 이름, 멤버, 사용량(돈 계산, 글 없음)은 남는다.
import fs from "node:fs";
import path from "node:path";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import { forgetFile } from "@/lib/ingest/store";
import { getDb, schema } from "./db";
import { lockTeam, rebuildHead } from "./ledger";
import { log } from "./log";
import { notifyVoice } from "./privacy";
import { retention, type Retention } from "./retention-config";
import { filePath, uploadRoot } from "./storage";

export { retention, type Retention };

const { meetings, sources, liveEvents, commits, nodes, events, comments, briefings, docs, voicePrints, exportsTable, connections } = schema;

// ───────── 회의 하나 ─────────

// 받아쓰기 원문과 실시간 이벤트. 요약, 결정, 할 일, 미티가 한 말은 남긴다
export async function purgeMeetingTranscript(meetingId: string): Promise<void> {
  await getDb().transaction(async (tx) => {
    await tx.delete(sources).where(and(eq(sources.meetingId, meetingId), eq(sources.kind, "utterance")));
    await tx.delete(liveEvents).where(eq(liveEvents.meetingId, meetingId));
    await tx
      .update(meetings)
      .set({ transcript: "", snapshot: null, snapshotSeq: null, liveRecord: sql`case when ${meetings.liveRecord} is null then null else ${meetings.liveRecord} - 'digest' end` })
      .where(eq(meetings.id, meetingId));
  });
}

// 회의 행과 정리. 이 회의로 생긴 기록(커밋)이 빠지니 HEAD를 다시 만들고, 그 기록을 가리키는 소식, 댓글, 브리핑도 지운다
export async function purgeMeetingResult(teamId: string, meetingId: string): Promise<void> {
  await getDb().transaction(async (tx) => {
    await lockTeam(tx, teamId);
    const cs = await tx.select({ id: commits.id }).from(commits).where(and(eq(commits.teamId, teamId), eq(commits.meetingId, meetingId)));
    const commitIds = cs.map((c) => c.id);
    const ns = commitIds.length ? await tx.select({ id: nodes.id }).from(nodes).where(and(eq(nodes.teamId, teamId), inArray(nodes.createdCommitId, commitIds))) : [];
    const nodeIds = ns.map((n) => n.id);
    await tx
      .delete(events)
      .where(
        and(
          eq(events.teamId, teamId),
          or(
            and(eq(events.refType, "session"), eq(events.refId, meetingId)),
            commitIds.length ? and(eq(events.refType, "commit"), inArray(events.refId, commitIds)) : undefined,
            nodeIds.length ? and(eq(events.refType, "node"), inArray(events.refId, nodeIds)) : undefined,
          ),
        ),
      );
    if (nodeIds.length) await tx.delete(comments).where(and(eq(comments.teamId, teamId), inArray(comments.nodeId, nodeIds)));
    // 발화, 커밋(과 투표), 실시간 이벤트, 화자 고치기는 외래 키로 같이 지워진다
    await tx.delete(meetings).where(and(eq(meetings.teamId, teamId), eq(meetings.id, meetingId)));
    await rebuildHead(tx, teamId);
    await tx.delete(briefings).where(eq(briefings.teamId, teamId));
  });
}

// ───────── 팀 전부 ─────────

// 올린 자료(원본 파일, docs, doc_facts, 사실 캐시와 색인), 회의(받아쓰기, 이벤트, 정리), 결정 기록, 댓글, 브리핑, 소식, 내보내기, 목소리 지문.
// Discord 음성 채널 잇기(길드 번호)와 노션 연결(토큰)도 지운다 — 노션에서 가져온 페이지는 docs라 같이 지워진다. 남는 것: 팀, 멤버, 계정, 그 밖의 연동 설정, 사용량. "전부 지우기" 단추와 마지막 활동 뒤 시간 지우기가 같이 쓴다
export async function purgeTeamData(teamId: string): Promise<{ docs: number; meetings: number; files: number }> {
  const db = getDb();
  const ds = await db.select({ id: docs.id, key: docs.storageKey, hash: docs.contentHash }).from(docs).where(eq(docs.teamId, teamId));
  let prints: { teamId: string; memberId: string; name: string }[] = [];
  let nMeetings = 0;
  await db.transaction(async (tx) => {
    await lockTeam(tx, teamId);
    nMeetings = (await tx.delete(meetings).where(eq(meetings.teamId, teamId)).returning({ id: meetings.id })).length;
    await tx.delete(sources).where(eq(sources.teamId, teamId)); // 자료 조각 등 회의에 안 묶인 것
    await tx.delete(commits).where(eq(commits.teamId, teamId)); // 손으로 고친 기록 (회의 없는 커밋)
    await tx.delete(nodes).where(eq(nodes.teamId, teamId));
    await tx.delete(comments).where(eq(comments.teamId, teamId));
    await tx.delete(briefings).where(eq(briefings.teamId, teamId));
    await tx.delete(events).where(eq(events.teamId, teamId)); // 알림은 외래 키로
    await tx.delete(exportsTable).where(eq(exportsTable.teamId, teamId));
    await tx.delete(docs).where(eq(docs.teamId, teamId)); // doc_facts는 외래 키로
    await tx.delete(connections).where(and(eq(connections.teamId, teamId), inArray(connections.connector, ["discord_bot", "notion"]))); // Discord 서버와 팀 잇기 (services/discord), 노션 토큰. 다시 쓰려면 다시 잇는다
    prints = await tx.delete(voicePrints).where(eq(voicePrints.teamId, teamId)).returning({ teamId: voicePrints.teamId, memberId: voicePrints.memberId, name: voicePrints.name });
  });
  const files = removeDocFiles(teamId, ds);
  // 이 프로세스의 두뇌 자료 칸에서도 뺀다 (작업자 프로세스는 다음 회의 시작 때나 12시간 뒤 빠진다)
  (await import("@/lib/live/docs")).dropTeamDocs(teamId);
  (await import("./notion")).forgetFetched(teamId); // 여러 페이지 미리 보기에서 들고 있던 노션 글
  await notifyVoice(prints);
  log("info", "팀 데이터 지움", { teamId, docs: ds.length, meetings: nMeetings, files });
  return { docs: ds.length, meetings: nMeetings, files };
}

// 원본 파일(팀 폴더째)과, 그 파일로 만든 사실 캐시, 색인, 임베딩. 지운 파일 수
export function removeDocFiles(teamId: string, ds: { key: string | null; hash: string | null }[]): number {
  let n = 0;
  // 사실 캐시는 data/ingest(GALPI_INGEST_DIR) 아래
  for (const d of ds) {
    if (!d.key) continue;
    try {
      n += forgetFile(filePath(d.key), d.hash);
    } catch (e) {
      log("warn", "사실 캐시 지우기 실패", { teamId, err: e });
    }
  }
  try {
    const dir = path.join(uploadRoot(), teamId);
    if (path.relative(uploadRoot(), dir).startsWith("..")) throw new Error("저장 위치 밖이에요");
    if (fs.existsSync(dir)) {
      n += fs.readdirSync(dir).length;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  } catch (e) {
    log("warn", "팀 파일 지우기 실패", { teamId, err: e });
  }
  return n;
}

// ───────── 훑기 ─────────

const STALE_LIVE_HOURS = 12;

export interface SweepResult {
  transcripts: number;
  results: number;
  teams: number;
}

export async function sweep(now = new Date(), r: Retention = retention()): Promise<SweepResult> {
  const out: SweepResult = { transcripts: 0, results: 0, teams: 0 };
  if (!r.on) return out;
  const db = getDb();
  const tCut = new Date(now.getTime() - r.transcriptMinutes * 60_000);
  const rCut = new Date(now.getTime() - r.resultHours * 3600_000);
  const teamCut = new Date(now.getTime() - r.teamHours * 3600_000);

  // 1) 정리가 끝난 회의의 받아쓰기 원문
  const ts = await db.execute<{ id: string }>(sql`
    select m.id from meetings m
    where m.status = 'done' and coalesce(m.ended_at, m.created_at) <= ${tCut}
      and (m.transcript <> '' or m.snapshot is not null or (m.live_record ? 'digest')
        or exists (select 1 from sources s where s.meeting_id = m.id and s.kind = 'utterance')
        or exists (select 1 from live_events e where e.meeting_id = m.id))
    limit 200`);
  for (const { id } of ts.rows) {
    await purgeMeetingTranscript(id);
    out.transcripts++;
  }

  // 2) 끝난 지 오래된 회의의 정리
  const rs = await db.execute<{ id: string; team_id: string }>(sql`
    select id, team_id from meetings
    where status in ('done', 'error', 'canceled') and coalesce(ended_at, created_at) <= ${rCut}
    limit 200`);
  for (const m of rs.rows) {
    await purgeMeetingResult(m.team_id, m.id);
    out.results++;
  }

  // 3) 마지막 활동이 오래된 팀의 전부. 회의 중(live, processing)인 팀은 건드리지 않는다.
  //    다만 시작한 지 STALE_LIVE_HOURS가 넘은 live, processing은 끝내기 없이 끊긴 회의로 보고 막지 않는다 (안 그러면 그 팀은 영영 안 지워진다)
  const staleCut = new Date(now.getTime() - STALE_LIVE_HOURS * 3600_000);
  const tms = await db.execute<{ team_id: string }>(sql`
    with act as (
      select team_id, coalesce(ended_at, started_at, created_at) as at from meetings
      union all select team_id, created_at from docs
      union all select team_id, created_at from voice_prints
      union all select team_id, created_at from commits
    )
    select team_id from act
    group by team_id
    having max(at) <= ${teamCut}
      and not exists (select 1 from meetings m where m.team_id = act.team_id and m.status in ('live', 'processing') and coalesce(m.started_at, m.created_at) > ${staleCut})
    limit 50`);
  for (const t of tms.rows) {
    await purgeTeamData(t.team_id);
    out.teams++;
  }
  if (out.transcripts || out.results || out.teams) log("info", "베타 지우기 훑기", { ...out });
  return out;
}

let timer: ReturnType<typeof setInterval> | null = null;
let running = false;

// 웹 프로세스가 뜰 때 한 번 (src/instrumentation.ts). 켜지 않았으면 아무것도 안 한다
export function startSweeper(): void {
  const r = retention();
  if (!r.on || timer) return;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await sweep();
    } catch (e) {
      log("error", "베타 지우기 훑기 실패", { err: e });
    } finally {
      running = false;
    }
  };
  timer = setInterval(tick, r.sweepSeconds * 1000);
  timer.unref?.();
  void tick();
  log("info", "베타 지우기 켜짐", { transcriptMinutes: r.transcriptMinutes, resultHours: r.resultHours, teamHours: r.teamHours, sweepSeconds: r.sweepSeconds });
}
