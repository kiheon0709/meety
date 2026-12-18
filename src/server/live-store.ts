// 회의 중 두뇌(src/lib/live/)가 부르는 저장소 경계. MEETY_STORE=sqlite(기본)|postgres (store.ts).
// 두뇌는 회의 시작(맥락 읽기)과 회의 끝(회의 저장, 실시간 기록, 정리 시작, 한 줄 요약)에만 저장소를 본다.
// 설계: docs/plan/backend-service-migration.md 1~3단계
import { and, eq, inArray } from "drizzle-orm";
import { getDb as getSqlite } from "../lib/db";
import { getCommits, getHead } from "../lib/head";
import { createSessionFromUtterances, getSession, getSourcesByIds, getSpace, processSession, saveLiveRecord } from "../lib/service";
import { speakersOf } from "../lib/transcript";
import type { LiveRecord } from "../lib/types";
import { setTeamDocs } from "../lib/live/docs";
import { setTeamLookups } from "../lib/live/team-lookup";
import { loadContextData, loadTeamDocs, type ContextData } from "./brain-data";
import { getDb, schema } from "./db";
import { HttpError } from "./http";
import { processMeeting } from "./post-meeting";
import { storeKind } from "./store";
import { COLORS, genId } from "./teams";
import { chargeLiveTime, teamTime } from "./team-time";

const { meetings, sources, members } = schema;

export type { ContextData };

// ───────── 회의 시작: 두뇌가 읽는 것 ─────────

// buildContext는 동기라, Postgres 판은 회의를 열기 전에 미리 읽어 둔다 (preloadContext)
const preloaded = new Map<string, ContextData>();

function sqliteContextData(teamId: string): ContextData {
  return {
    getSpace: () => getSpace(teamId),
    getHead: () => getHead(teamId),
    getCommits: () => getCommits(teamId),
    getSession: (id) => getSession(id),
    getSourcesByIds: (ids) => getSourcesByIds(ids),
  };
}

// 자료(docs, doc_facts)도 이때 읽어 두뇌 자료 칸(src/lib/live/docs.ts)에 넣는다 (allowedDocIds, buildContext가 쓴다)
export async function preloadContext(teamId: string): Promise<void> {
  if (storeKind() !== "postgres") return;
  const [data, teamDocs, lookups] = await Promise.all([loadContextData(teamId), loadTeamDocs(teamId), import("./notion").then((n) => n.teamLookups(teamId)).catch(() => [])]);
  setTeamDocs(teamId, teamDocs);
  setTeamLookups(teamId, lookups); // 회의 중 노션에서 바로 찾기 (src/lib/live/brain/lookup.ts)
  preloaded.set(teamId, data);
}

// 미리 읽은 것은 한 번 쓰고 버린다 (다음 회의는 새로 읽게)
export function contextData(teamId: string): ContextData {
  if (storeKind() === "sqlite") return sqliteContextData(teamId);
  const d = preloaded.get(teamId);
  if (!d) throw new Error("회의 맥락을 먼저 읽어야 해요 (prepareLiveStart)");
  preloaded.delete(teamId);
  return d;
}

// 회의 행 잡기: 새 화면에서 잡아 둔 회의(meetingId, planned)면 live로 바꿔 이어받고, 없으면 새로 만든다.
// 같은 요청이 Next와 실시간 작업자에서 두 번 와도 되게 이미 live면 그대로 둔다. 권한(팀 멤버)은 부르는 쪽이 먼저 본다
export async function claimLiveMeeting(b: { spaceId: string; title: string; participants?: string[]; meetingId?: string }): Promise<string> {
  const now = new Date();
  return getDb().transaction(async (tx) => {
    if (b.meetingId) {
      const [row] = await tx
        .select({ id: meetings.id, status: meetings.status })
        .from(meetings)
        .where(and(eq(meetings.id, b.meetingId), eq(meetings.teamId, b.spaceId)))
        .for("update");
      if (!row) throw new HttpError("not_found", "회의를 찾지 못했어요");
      if (row.status !== "planned" && row.status !== "live") throw new HttpError("conflict", "이미 끝났거나 취소된 회의예요");
      if (row.status === "planned")
        await tx
          .update(meetings)
          .set({ status: "live", title: b.title, startedAt: now, heldAt: now, ...(b.participants?.length ? { participants: b.participants } : {}) })
          .where(eq(meetings.id, row.id));
      return row.id;
    }
    const id = genId("mt");
    await tx.insert(meetings).values({ id, teamId: b.spaceId, title: b.title, kind: "live", status: "live", startedAt: now, heldAt: now, participants: b.participants ?? [] });
    return id;
  });
}

// /api/live/start와 실시간 작업자(/internal/start)가 startMeeting 바로 앞에 부른다.
// sqlite: 아무것도 안 함 (meetingId는 버린다). postgres: 회의 행을 잡고 b.meetingId에 넣은 뒤, preload면 맥락을 읽어 둔다
// secondsLeft: 베타 팀 시간 한도가 있으면 그 팀의 남은 초 (두뇌가 이만큼 지나면 회의를 끝낸다). 밖에서 온 값은 버리고 여기서만 정한다
export async function prepareLiveStart(b: { spaceId: string; title: string; participants?: string[]; meetingId?: string; secondsLeft?: number }, opts: { preload?: boolean } = {}): Promise<void> {
  delete b.secondsLeft;
  if (storeKind() !== "postgres") {
    delete b.meetingId;
    return;
  }
  b.meetingId = await claimLiveMeeting(b);
  const tt = await teamTime(b.spaceId);
  if (tt) b.secondsLeft = tt.leftSeconds;
  if (opts.preload !== false) await preloadContext(b.spaceId);
}

// ───────── 회의 끝: 두뇌가 쓰는 것 ─────────

export interface EndedMeeting {
  teamId: string;
  meetingId: string; // 두뇌 회의 id. Postgres는 회의 행 id와 같다
  title: string;
  heldAt: string; // YYYY-MM-DD (한국 날짜)
  transcript: string;
  utterances: { idx: number; speaker: string; text: string; speakerTemp?: boolean }[]; // speakerTemp: 등록 안 한 목소리의 임시 화자 "화자 N" (실시간 e5f2332)
}

export interface LiveStore {
  // 회의와 발화를 저장하고 정리할 회의 id를 돌려준다
  createMeeting(m: EndedMeeting): Promise<{ id: string }>;
  saveLiveRecord(id: string, rec: LiveRecord): Promise<void>;
  // 회의 뒤 정리 (주제, 변화 뽑기, 검수, 저장, 브리핑). 끝날 때까지 기다린다
  process(id: string): Promise<unknown>;
  getTopics(id: string): Promise<{ topics?: string[]; one_line?: string } | null>;
  setTopics(id: string, t: { topics?: string[]; one_line?: string }): Promise<void>;
  // 발화 없이 끝난 회의 (Postgres는 live로 남지 않게 닫는다)
  endEmpty(teamId: string, meetingId: string): Promise<void>;
}

const sqliteStore: LiveStore = {
  async createMeeting(m) {
    return createSessionFromUtterances(m.teamId, m.title, m.heldAt, m.transcript, m.utterances);
  },
  async saveLiveRecord(id, rec) {
    saveLiveRecord(id, rec);
  },
  process: (id) => processSession(id),
  async getTopics(id) {
    const row = getSqlite().prepare(`SELECT topics_json FROM sessions WHERE id = ?`).get(id) as { topics_json: string | null } | undefined;
    return row?.topics_json ? (JSON.parse(row.topics_json) as { topics?: string[]; one_line?: string }) : null;
  },
  async setTopics(id, t) {
    getSqlite().prepare(`UPDATE sessions SET topics_json = ? WHERE id = ?`).run(JSON.stringify(t), id);
  },
  async endEmpty() {},
};

const pgStore: LiveStore = {
  async createMeeting(m) {
    const speakers = speakersOf(m.utterances);
    const now = new Date();
    await getDb().transaction(async (tx) => {
      const [row] = await tx
        .select({ id: meetings.id, status: meetings.status, startedAt: meetings.startedAt })
        .from(meetings)
        .where(and(eq(meetings.id, m.meetingId), eq(meetings.teamId, m.teamId)))
        .for("update");
      const ended = { transcript: m.transcript, participants: speakers, status: "processing", stage: "queued", stageDetail: null, error: null, endedAt: now };
      if (row?.status === "live") await chargeLiveTime(tx, m.teamId, row.startedAt, now); // 베타 팀 시간 (한 번만: live일 때)
      if (row) await tx.update(meetings).set(ended).where(eq(meetings.id, row.id));
      else await tx.insert(meetings).values({ id: m.meetingId, teamId: m.teamId, title: m.title, kind: "live", heldAt: now, startedAt: now, ...ended });
      if (m.utterances.length)
        await tx
          .insert(sources)
          .values(m.utterances.map((u) => ({ teamId: m.teamId, meetingId: m.meetingId, kind: "utterance", idx: u.idx, speaker: u.speaker, speakerLabel: u.speakerTemp ? u.speaker : null, text: u.text, createdAt: now })));
      // 녹취의 화자 이름으로 멤버를 자동 등록 (옛 ensureMembersFromSpeakers와 같게, 계정 없는 멤버)
      const names = speakers.filter((s) => s && s !== "?");
      if (names.length) {
        const have = await tx.select({ name: members.name }).from(members).where(and(eq(members.teamId, m.teamId), inArray(members.name, names)));
        const all = await tx.select({ id: members.id }).from(members).where(eq(members.teamId, m.teamId));
        const missing = names.filter((n) => !have.some((h) => h.name === n));
        if (missing.length) await tx.insert(members).values(missing.map((name, i) => ({ id: genId("m"), teamId: m.teamId, name, role: "member", color: COLORS[(all.length + i) % COLORS.length] })));
      }
    });
    return { id: m.meetingId };
  },
  async saveLiveRecord(id, rec) {
    await getDb()
      .update(meetings)
      .set({ liveRecord: rec as unknown as Record<string, unknown> })
      .where(eq(meetings.id, id));
  },
  process: (id) => processMeeting(id),
  async getTopics(id) {
    const [row] = await getDb().select({ topics: meetings.topics }).from(meetings).where(eq(meetings.id, id));
    return row?.topics ?? null;
  },
  async setTopics(id, t) {
    await getDb()
      .update(meetings)
      .set({ topics: { topics: t.topics ?? [], one_line: t.one_line ?? "" } })
      .where(eq(meetings.id, id));
  },
  async endEmpty(teamId, meetingId) {
    const now = new Date();
    const rows = await getDb()
      .update(meetings)
      .set({ status: "done", endedAt: now, stage: "done", stageDetail: "말이 없었어요" })
      .where(and(eq(meetings.id, meetingId), eq(meetings.teamId, teamId), eq(meetings.status, "live")))
      .returning({ startedAt: meetings.startedAt });
    if (rows[0]) await chargeLiveTime(getDb(), teamId, rows[0].startedAt, now); // 말이 없었어도 연 시간은 센다
  },
};

export function liveStore(): LiveStore {
  return storeKind() === "postgres" ? pgStore : sqliteStore;
}
