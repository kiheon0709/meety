// 미티 Postgres 스키마 (Drizzle). 마이그레이션 SQL은 drizzle/ 아래에 drizzle-kit이 만든다.
// 표준 Postgres만 쓴다 (jsonb, timestamptz, bytea, identity). 특정 회사 전용 확장 없음.
// 팀 데이터 표는 전부 team_id를 갖는다. 조회는 늘 team_id 조건과 같이 한다 (src/server/authz.ts).
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  customType,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });

// ───────── Better Auth 표 (칸 이름은 Better Auth가 정한 것, SQL 이름만 snake_case) ─────────

export const users = pgTable("users", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export const authSessions = pgTable(
  "auth_sessions",
  {
    id: text("id").primaryKey(),
    expiresAt: ts("expires_at").notNull(),
    token: text("token").notNull().unique(),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
  },
  (t) => [index("auth_sessions_user").on(t.userId)],
);

export const authAccounts = pgTable(
  "auth_accounts",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: ts("access_token_expires_at"),
    refreshTokenExpiresAt: ts("refresh_token_expires_at"),
    scope: text("scope"),
    password: text("password"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [index("auth_accounts_user").on(t.userId)],
);

export const authVerifications = pgTable(
  "auth_verifications",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: ts("expires_at").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [index("auth_verifications_identifier").on(t.identifier)],
);

// ───────── 팀 ─────────

export const teams = pgTable("teams", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  nextNodeSeq: integer("next_node_seq").notNull().default(1),
  approvalMode: text("approval_mode").notNull().default("any"), // any | deciders | count
  approvalCount: integer("approval_count").notNull().default(1),
  reviewHours: integer("review_hours").notNull().default(48),
  discordWebhook: text("discord_webhook"), // 응답에 내보내지 않는다
  isDemo: boolean("is_demo").notNull().default(false),
  limitMonthlyMinutes: integer("limit_monthly_minutes").notNull().default(600),
  limitMonthlyCostUsd: doublePrecision("limit_monthly_cost_usd").notNull().default(20),
  limitMeetingCostUsd: doublePrecision("limit_meeting_cost_usd").notNull().default(1),
  // 팀이 정한 미티 기본값 {mode, participation(0~10), roles, updatedAt}. null이면 지난 회의 값을 따른다
  // 미티 목소리 (Soniox 한국어 화자, TTS_VOICES). null이면 음성 서버 기본 (SONIOX_TTS_VOICE, 기본 Jiwoo)
  ttsVoice: text("tts_voice"),
  // 지금까지 한 실시간 회의 시간 합 (초). 베타 팀 시간 한도(MEETY_TEAM_MAX_MINUTES)가 이것을 본다. 회의가 끝날 때 더한다 (live-store.ts).
  // 전부 지우기, 끝나면 지우기에도 팀 행과 같이 남는다. 다시 채우기: docs/plan/beta-ready-2026-11-13.md
  liveSecondsUsed: integer("live_seconds_used").notNull().default(0),
  meetyDefaults: jsonb("meety_defaults").$type<{ mode: string; participation: number; roles: Record<string, boolean>; updatedAt: string }>(),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const members = pgTable(
  "members",
  {
    id: text("id").primaryKey(),
    teamId: text("team_id")
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    userId: text("user_id").references(() => users.id, { onDelete: "set null" }), // null이면 계정 없는 멤버
    name: text("name").notNull(),
    role: text("role").notNull().default("member"), // owner | member
    color: text("color").notNull().default("stone"),
    createdAt: ts("created_at").notNull().defaultNow(),
    removedAt: ts("removed_at"), // 팀에서 뺀 때. 줄은 남겨서 지난 기록의 이름이 살고, 목록과 참석자 고르기에서는 안 보인다
  },
  (t) => [index("members_team").on(t.teamId), uniqueIndex("members_team_user").on(t.teamId, t.userId).where(sql`${t.userId} is not null`)],
);

export const invites = pgTable(
  "invites",
  {
    id: text("id").primaryKey(),
    teamId: text("team_id")
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(), // sha256(token) hex. 토큰 자체는 두지 않는다
    role: text("role").notNull().default("member"),
    email: text("email"),
    createdBy: text("created_by").references(() => members.id, { onDelete: "set null" }),
    expiresAt: ts("expires_at").notNull(),
    maxUses: integer("max_uses"),
    uses: integer("uses").notNull().default(0),
    revokedAt: ts("revoked_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("invites_team").on(t.teamId)],
);

// 목소리 지문. 음성 서버는 상태를 갖지 않고, 실시간 작업자가 회의 시작 때 이 표에서 읽어 넘긴다.
// consent_at이 없으면 행을 만들 수 없다 (not null + 저장소 함수가 동의를 받아야만 씀).
export const voicePrints = pgTable(
  "voice_prints",
  {
    teamId: text("team_id")
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    memberId: text("member_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    name: text("name").notNull(), // 등록할 때 이름 (음성 서버가 돌려줄 화자 이름)
    model: text("model").notNull(), // 지문 모델 이름. 모델이 바뀌면 다시 등록
    embedding: bytea("embedding").notNull(),
    seconds: doublePrecision("seconds"),
    consentAt: ts("consent_at").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.teamId, t.memberId] })],
);

// ───────── 회의 ─────────

export const meetings = pgTable(
  "meetings",
  {
    id: text("id").primaryKey(),
    teamId: text("team_id")
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    kind: text("kind").notNull().default("live"), // live | upload | discussion
    status: text("status").notNull().default("planned"), // planned | live | processing | done | error | canceled
    scheduledAt: ts("scheduled_at"),
    heldAt: ts("held_at").notNull().defaultNow(),
    startedAt: ts("started_at"),
    endedAt: ts("ended_at"),
    participants: jsonb("participants").$type<string[]>().notNull().default([]),
    prep: jsonb("prep").$type<Record<string, unknown>>(), // MeetingPrep (api-contract.ts)
    transcript: text("transcript").notNull().default(""),
    stage: text("stage"),
    stageDetail: text("stage_detail"),
    topics: jsonb("topics").$type<{ topics: string[]; one_line: string }>(),
    error: text("error"),
    usage: jsonb("usage").$type<Record<string, unknown>>(), // 회의 뒤 정리 모델 사용량 (옛 usage_json)
    liveRecord: jsonb("live_record").$type<Record<string, unknown>>(), // LiveRecord (옛 live_json)
    createdBy: text("created_by").references(() => members.id, { onDelete: "set null" }),
    // 실시간 (4번 세션 설계 docs/plan/realtime-architecture.md 4절)
    workerId: text("worker_id"),
    leaseUntil: ts("lease_until"),
    snapshot: jsonb("snapshot"),
    snapshotSeq: integer("snapshot_seq"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("meetings_team_held").on(t.teamId, t.heldAt), index("meetings_worker").on(t.workerId)],
);

export const liveEvents = pgTable(
  "live_events",
  {
    meetingId: text("meeting_id")
      .notNull()
      .references(() => meetings.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    at: ts("at").notNull().defaultNow(),
    dir: text("dir").notNull(), // in | out
    type: text("type").notNull(),
    body: jsonb("body").notNull(),
  },
  (t) => [primaryKey({ columns: [t.meetingId, t.seq] })],
);

export const rtWorkers = pgTable("rt_workers", {
  id: text("id").primaryKey(),
  url: text("url").notNull(),
  heartbeatAt: ts("heartbeat_at").notNull().defaultNow(),
  meetings: integer("meetings").notNull().default(0),
  draining: boolean("draining").notNull().default(false),
});

// 실시간 작업자(4번): 회의마다 홉 지연(ms p50/p90/max)과 받아쓰기 멎음. 운영에서 느린 회의를 찾는다.
// 작업자마다 한 줄 (이어받으면 두 줄). hops 예: {"brain":{"n":3,"p50":900,"p90":1400,"max":1500},"reply":{…}}
export const realtimeMeetingStats = pgTable(
  "realtime_meeting_stats",
  {
    meetingId: text("meeting_id")
      .notNull()
      .references(() => meetings.id, { onDelete: "cascade" }),
    workerId: text("worker_id").notNull(),
    teamId: text("team_id"),
    hops: jsonb("hops").notNull(),
    sttSeconds: doublePrecision("stt_seconds").notNull().default(0),
    sttDown: integer("stt_down").notNull().default(0), // 받아쓰기 멎음 알림 수
    sttLimit: integer("stt_limit").notNull().default(0), // 그중 Soniox 계정 한도
    ended: boolean("ended").notNull().default(false),
    at: ts("at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.meetingId, t.workerId] })],
);

// 실시간 입장권 한 번만 쓰기 (작업자 여럿이 같이 본다). 지난 것은 작업자가 심장박동 때 지운다
export const realtimeTicketUses = pgTable("realtime_ticket_uses", {
  nonce: text("nonce").primaryKey(),
  meetingId: text("meeting_id").notNull(),
  expiresAt: ts("expires_at").notNull(),
});

// 근거 조각: 발화(kind utterance, meeting_id 있음)와 자료 조각(doc_chunk, page ..., doc_id 있음).
// 옛 SQLite sources와 같은 id 공간을 지킨다 (commits.changes, nodes.source_ids가 이 id를 가리킨다).
export const sources = pgTable(
  "sources",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedByDefaultAsIdentity(),
    teamId: text("team_id")
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    meetingId: text("meeting_id").references(() => meetings.id, { onDelete: "cascade" }),
    kind: text("kind").notNull().default("utterance"),
    idx: integer("idx").notNull(),
    speaker: text("speaker").notNull().default(""),
    // 등록 안 한 목소리의 임시 화자 "화자 N" (실시간이 speakerTemp로 넘김). 회의 뒤 누구 말인지 고쳐도 처음 이름은 여기 남는다.
    // 아직 안 고쳤으면 speaker = speaker_label
    speakerLabel: text("speaker_label"),
    text: text("text").notNull(),
    docId: text("doc_id"),
    loc: text("loc"),
    externalId: text("external_id"),
    externalUrl: text("external_url"),
    contentHash: text("content_hash"),
    at: ts("at"),
    gone: boolean("gone").notNull().default(false),
    createdAt: ts("created_at"),
  },
  (t) => [index("sources_meeting").on(t.meetingId, t.idx), index("sources_team_doc").on(t.teamId, t.docId)],
);

// ───────── 결정 기록 ─────────

export const commits = pgTable(
  "commits",
  {
    id: text("id").primaryKey(),
    teamId: text("team_id")
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    meetingId: text("meeting_id")
      .notNull()
      .references(() => meetings.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    message: text("message").notNull(),
    status: text("status").notNull().default("applied"), // applied | pending | rejected
    needsReview: boolean("needs_review").notNull().default(false),
    reviewReason: text("review_reason"),
    reviewDeadline: ts("review_deadline"),
    reverted: boolean("reverted").notNull().default(false),
    changes: jsonb("changes").$type<unknown[]>().notNull(),
    authorMemberId: text("author_member_id").references(() => members.id, { onDelete: "set null" }),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("commits_team_seq").on(t.teamId, t.seq), index("commits_meeting").on(t.meetingId)],
);

export const approvals = pgTable(
  "approvals",
  {
    id: text("id").primaryKey(),
    commitId: text("commit_id")
      .notNull()
      .references(() => commits.id, { onDelete: "cascade" }),
    memberId: text("member_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    vote: text("vote").notNull(), // approve | reject
    note: text("note"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("approvals_commit_member").on(t.commitId, t.memberId)],
);

// HEAD 투영. commits를 다시 돌려 만들 수 있다
export const nodes = pgTable(
  "nodes",
  {
    teamId: text("team_id")
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    id: text("id").notNull(),
    type: text("type").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    topic: text("topic").notNull().default(""),
    owner: text("owner"),
    status: text("status").notNull(),
    due: text("due"), // YYYY-MM-DD
    sourceIds: jsonb("source_ids").$type<number[]>().notNull().default([]),
    supersededBy: text("superseded_by"),
    supersedes: text("supersedes"),
    rejectReason: text("reject_reason"),
    createdCommitId: text("created_commit_id").notNull(),
    updatedCommitId: text("updated_commit_id").notNull(),
    sortOrder: integer("sort_order").notNull(),
    reviewPending: boolean("review_pending").notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.teamId, t.id] }), index("nodes_team_sort").on(t.teamId, t.sortOrder)],
);

export const comments = pgTable(
  "comments",
  {
    id: text("id").primaryKey(),
    teamId: text("team_id")
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    nodeId: text("node_id").notNull(),
    memberId: text("member_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    sourceId: bigint("source_id", { mode: "number" }),
    text: text("text").notNull(),
    consumedBy: text("consumed_by"), // 이 댓글을 읽어 간 회의 id
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("comments_node").on(t.teamId, t.nodeId)],
);

export const briefings = pgTable("briefings", {
  teamId: text("team_id")
    .primaryKey()
    .references(() => teams.id, { onDelete: "cascade" }),
  headCommitId: text("head_commit_id"),
  content: text("content").notNull(),
  usage: jsonb("usage"),
  stale: boolean("stale").notNull().default(false),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const events = pgTable(
  "events",
  {
    id: text("id").primaryKey(),
    teamId: text("team_id")
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    actor: text("actor").notNull().default("agent"), // agent 또는 member id
    refType: text("ref_type"),
    refId: text("ref_id"),
    title: text("title").notNull(),
    detail: text("detail"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("events_team").on(t.teamId, t.createdAt)],
);

export const notifications = pgTable(
  "notifications",
  {
    id: text("id").primaryKey(),
    teamId: text("team_id")
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    memberId: text("member_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    eventId: text("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    readAt: ts("read_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("notifications_member").on(t.memberId, t.readAt)],
);

// 회의 뒤 임시 화자 고치기: 이 회의의 "화자 N"이 누구인지, 그때 담당을 바꾼 노드 (다시 고치거나 되돌릴 때 그 노드만)
export const meetingSpeakers = pgTable(
  "meeting_speakers",
  {
    meetingId: text("meeting_id")
      .notNull()
      .references(() => meetings.id, { onDelete: "cascade" }),
    label: text("label").notNull(),
    teamId: text("team_id")
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    memberId: text("member_id").references(() => members.id, { onDelete: "set null" }),
    name: text("name").notNull(), // 고친 이름 (멤버를 지워도 남는다)
    nodeIds: jsonb("node_ids").$type<string[]>().notNull().default([]),
    setBy: text("set_by").references(() => members.id, { onDelete: "set null" }),
    setAt: ts("set_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.meetingId, t.label] })],
);

// ───────── 자료 ─────────

export const docs = pgTable(
  "docs",
  {
    teamId: text("team_id")
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    id: text("id").notNull(),
    kind: text("kind").notNull(), // doc | page | calendar | issues | channel
    connector: text("connector").notNull(), // upload | notion | ...
    externalId: text("external_id"),
    externalUrl: text("external_url"),
    title: text("title").notNull(),
    role: text("role").notNull().default("ref"),
    asOf: text("as_of"),
    version: text("version"),
    fetchedAt: ts("fetched_at").notNull().defaultNow(),
    acl: jsonb("acl"),
    status: text("status").notNull().default("active"), // active | stale | gone(보관)
    ingestStatus: text("ingest_status").notNull().default("ready"), // processing | ready | error
    ingestError: text("ingest_error"),
    contentHash: text("content_hash"),
    bytes: integer("bytes"),
    mime: text("mime"),
    storageKey: text("storage_key"), // 원본 파일 위치 (src/server/storage.ts)
    uploadedBy: text("uploaded_by").references(() => members.id, { onDelete: "set null" }),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.teamId, t.id] }), index("docs_team_hash").on(t.teamId, t.contentHash)],
);

export const docFacts = pgTable(
  "doc_facts",
  {
    teamId: text("team_id").notNull(),
    docId: text("doc_id").notNull(),
    id: text("id").notNull(),
    text: text("text").notNull(),
    kind: text("kind").notNull(), // decision | claim | number | plan
    loc: text("loc").notNull().default(""),
    quote: text("quote").notNull().default(""),
    keys: jsonb("keys").$type<string[]>(),
    sortOrder: integer("sort_order").notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.teamId, t.docId, t.id] }),
    index("doc_facts_doc").on(t.teamId, t.docId, t.sortOrder),
    foreignKey({ columns: [t.teamId, t.docId], foreignColumns: [docs.teamId, docs.id] }).onDelete("cascade"),
  ],
);

// ───────── 연동 ─────────

export const connections = pgTable(
  "connections",
  {
    id: text("id").primaryKey(),
    teamId: text("team_id")
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    connector: text("connector").notNull(),
    installedBy: text("installed_by"),
    scopes: text("scopes").notNull().default(""),
    tokenEnc: text("token_enc"), // AES-256-GCM (src/lib/integrations/crypto.ts). aad에 팀 id가 묶여 있다
    root: jsonb("root").notNull().default({}),
    status: text("status").notNull().default("ok"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("connections_team_connector").on(t.teamId, t.connector)],
);

export const exportsTable = pgTable("exports", {
  id: text("id").primaryKey(),
  teamId: text("team_id")
    .notNull()
    .references(() => teams.id, { onDelete: "cascade" }),
  nodeId: text("node_id").notNull(),
  connector: text("connector").notNull(),
  target: text("target").notNull(),
  externalId: text("external_id"),
  externalUrl: text("external_url"),
  nodeVersion: text("node_version").notNull(),
  idempotencyKey: text("idempotency_key").notNull().unique(),
  status: text("status").notNull(),
  error: text("error"),
  claimedAt: ts("claimed_at"),
  pushedAt: ts("pushed_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
});

// ───────── 사용량 ─────────

export const usageEvents = pgTable(
  "usage_events",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    teamId: text("team_id")
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    meetingId: text("meeting_id").references(() => meetings.id, { onDelete: "set null" }),
    kind: text("kind").notNull(), // live_model | post_meeting | briefing | ask | doc_extract | stt | tts
    role: text("role"), // 회의 중 모델 호출의 쓰임 (watch, speak, verify, summarize, plan …). live_model에서만
    calls: integer("calls").notNull().default(1), // 이 줄이 묶은 호출 수
    meetyRole: text("meety_role"), // 미티 역할 몫 (research, suggest, structure, answer, shared, unattributed). live_model에서만
    model: text("model"),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    seconds: doublePrecision("seconds").notNull().default(0),
    costUsd: doublePrecision("cost_usd").notNull().default(0),
    at: ts("at").notNull().defaultNow(),
  },
  (t) => [index("usage_team_at").on(t.teamId, t.at), index("usage_meeting").on(t.meetingId)],
);
