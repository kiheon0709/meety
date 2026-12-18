// SQLite(data/ctxgit.db) → Postgres 옮기기. 쓰는 법: npm run db:import-sqlite -- --sqlite <파일> (scripts/migrate-sqlite-to-pg.ts)
// 1. 원본은 읽기 전용으로 열어 임시 복사본을 뜨고, 복사본만 지금 앱의 SQLite 스키마로 올린다 (옛 꼴 고치기). 원본에는 쓰지 않는다.
// 2. 한 거래(transaction) 안에서 Postgres에 넣는다. 중간에 실패하면 아무것도 안 들어간다.
// 3. 넣은 뒤 표마다 건수와 내용(행마다 지문)을 SQLite 원래 값과 맞춰 본다 (verifyImport).
// id는 그대로 둔다 (sp_ → 팀 id, se_ → 회의 id, sources id 숫자). 기록(commits.changes)이 이 id들을 가리키기 때문.
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { eq, inArray, sql } from "drizzle-orm";
import { upgradeSchema } from "@/lib/db";
import { LEGACY_PREFIX } from "./auth";
import { getDb, schema } from "./db";
import { seal } from "@/lib/integrations/crypto";
import { hashToken, webhookAad } from "./teams";

type Row = Record<string, unknown>;
type Tx = Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0];

export interface Skipped {
  table: string;
  id: string;
  reason: string;
}
export interface TableCount {
  table: string;
  sqlite: number;
  imported: number;
  skipped: number;
}
export interface ImportReport {
  copyPath: string;
  teams: string[];
  tables: TableCount[];
  skipped: Skipped[];
  notes: string[];
}

// ───────── 값 바꾸기 ─────────

// "2026-09-22" 같은 날짜만 있는 값은 서울 자정으로 본다
export function toDate(v: unknown): Date | null {
  if (v === null || v === undefined || v === "") return null;
  const s = String(v);
  const d = /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T00:00:00+09:00`) : new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}
const req = (v: unknown, fallback = new Date()): Date => toDate(v) ?? fallback;
function parseJson<T>(v: unknown, fallback: T): T {
  if (typeof v !== "string" || !v) return fallback;
  try {
    return JSON.parse(v) as T;
  } catch {
    return fallback;
  }
}
const bool = (v: unknown) => v === 1 || v === "1" || v === true;
const str = (v: unknown) => (v === null || v === undefined ? null : String(v));

export function meetingKind(r: Row): "live" | "upload" | "discussion" {
  if (r.kind === "discussion") return "discussion";
  return r.live_json ? "live" : "upload";
}
// 옛 상태 → 새 상태. pending(올렸지만 정리 안 함), processing(정리 중에 멈춤)은 이어서 돌릴 곳이 없어 error로 두고 이유를 적는다
export function meetingStatus(r: Row): { status: string; error: string | null } {
  if (r.status === "done") return { status: "done", error: str(r.error) };
  if (r.status === "error") return { status: "error", error: str(r.error) };
  if (r.status === "processing") return { status: "error", error: "옮길 때 정리가 끝나지 않은 회의예요" };
  return { status: "error", error: "정리하지 않은 회의예요" };
}

// ───────── 복사본 ─────────

export async function makeUpgradedCopy(src: string, dir = os.tmpdir()): Promise<string> {
  if (!fs.existsSync(src)) throw new Error(`SQLite 파일이 없어요: ${src}`);
  const dest = path.join(fs.mkdtempSync(path.join(dir, "meety-import-")), "copy.db");
  const ro = new Database(src, { readonly: true, fileMustExist: true });
  try {
    await ro.backup(dest);
  } finally {
    ro.close();
  }
  const db = new Database(dest);
  try {
    upgradeSchema(db);
  } finally {
    db.close();
  }
  return dest;
}

function readAll(db: Database.Database, table: string, order = "rowid"): Row[] {
  const exists = db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(table);
  return exists ? (db.prepare(`SELECT * FROM ${table} ORDER BY ${order}`).all() as Row[]).map((r) => displayRow(table, r)) : [];
}

// ───────── 화면에 나오는 이름 고치기 ─────────
// 옛 이름 "갈피"를 "미티"로 (책갈피는 그대로). 원본 DB는 안 바꾸고 옮기는 길에서만 바꾼다.
// 사람이 한 말(발화 sources.text, 회의 녹취 transcript, 댓글)은 기록이라 그대로 둔다.
export function renameText(s: string): string {
  return s.replace(/(?<!책)갈피/g, "미티");
}
// 팀 이름과 회의 제목은 줄표(—)와 가운뎃점(·) 대신 평범하게: "회의 1 — 주제 정하기" → "회의 1: 주제 정하기"
export function titleText(s: string): string {
  return renameText(s)
    .replace(/\s*—\s*/g, ": ")
    .replace(/\s+·\s+/g, " ");
}
const DISPLAY: Record<string, { title?: string[]; text?: string[] }> = {
  spaces: { title: ["name"] },
  sessions: { title: ["title"], text: ["topics_json", "live_json"] },
  commits: { text: ["message", "review_reason", "changes_json"] },
  nodes: { text: ["title", "body", "topic", "reject_reason"] },
  briefings: { text: ["content"] },
  events: { title: ["title"], text: ["detail"] },
};
// 읽기 한 곳(readAll)에서 고쳐서 옮기기와 맞춰 보기(verifyImport)가 같은 값을 본다
function displayRow(table: string, r: Row): Row {
  const d = DISPLAY[table];
  if (!d) return r;
  const out = { ...r };
  for (const k of d.title ?? []) if (typeof out[k] === "string") out[k] = titleText(out[k] as string);
  for (const k of d.text ?? []) if (typeof out[k] === "string") out[k] = renameText(out[k] as string);
  return out;
}

// ───────── 옮기기 ─────────

export async function importSqlite(src: string, opts: { ingestDir?: string; workDir?: string } = {}): Promise<ImportReport> {
  const copyPath = await makeUpgradedCopy(src, opts.workDir);
  const s = new Database(copyPath, { readonly: true });
  const skipped: Skipped[] = [];
  const notes: string[] = [];
  const counts: TableCount[] = [];
  const count = (table: string, total: number, imported: number) => counts.push({ table, sqlite: total, imported, skipped: total - imported });
  const skip = (table: string, id: unknown, reason: string) => skipped.push({ table, id: String(id), reason });

  const spaces = readAll(s, "spaces");
  const teamIds = new Set(spaces.map((r) => String(r.id)));
  const db = getDb();

  // 같은 id의 팀이 이미 있으면 멈춘다 (두 번 옮기기 막기)
  if (teamIds.size) {
    const exist = await db.select({ id: schema.teams.id }).from(schema.teams).where(inArray(schema.teams.id, [...teamIds]));
    if (exist.length) throw new Error(`이미 옮긴 팀이 있어요: ${exist.map((e) => e.id).join(", ")}`);
  }

  await db.transaction(async (tx) => {
    // users → users + auth_accounts(비밀번호, legacy:)
    const users = readAll(s, "users");
    const userIds = new Set<string>();
    for (const u of users) {
      const email = String(u.email).trim().toLowerCase();
      const [dup] = await tx.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.email, email));
      if (dup) {
        skip("users", u.id, `같은 이메일 계정이 이미 있음 (${dup.id})`);
        continue;
      }
      const at = req(u.created_at);
      await tx.insert(schema.users).values({ id: String(u.id), name: String(u.name), email, emailVerified: false, createdAt: at, updatedAt: at });
      await tx.insert(schema.authAccounts).values({ id: `acc_${u.id}`, accountId: String(u.id), providerId: "credential", userId: String(u.id), password: LEGACY_PREFIX + String(u.password_hash), createdAt: at, updatedAt: at });
      userIds.add(String(u.id));
    }
    count("users", users.length, userIds.size);
    const authSessions = readAll(s, "auth_sessions");
    if (authSessions.length) notes.push(`로그인 세션 ${authSessions.length}개는 옮기지 않았어요 (다시 로그인)`);

    // spaces → teams
    for (const r of spaces)
      await tx.insert(schema.teams).values({
        id: String(r.id),
        name: String(r.name),
        nextNodeSeq: Number(r.next_node_seq ?? 1),
        approvalMode: String(r.approval_mode ?? "any"),
        approvalCount: Number(r.approval_count ?? 1),
        reviewHours: Number(r.review_hours ?? 48),
        discordWebhook: r.discord_webhook ? seal(String(r.discord_webhook), webhookAad(String(r.id))) : null,
        isDemo: bool(r.is_demo),
        createdAt: req(r.created_at),
      });
    count("spaces → teams", spaces.length, spaces.length);

    // members
    const memberIds = new Set<string>();
    const members = readAll(s, "members");
    for (const r of members) {
      if (!teamIds.has(String(r.space_id))) {
        skip("members", r.id, "팀이 없음");
        continue;
      }
      let userId = str(r.user_id);
      if (userId && !userIds.has(userId)) {
        notes.push(`멤버 ${r.id}의 계정(${userId})이 없어 계정 없는 멤버로 옮겼어요`);
        userId = null;
      }
      await tx.insert(schema.members).values({ id: String(r.id), teamId: String(r.space_id), userId, name: String(r.name), role: r.role === "owner" ? "owner" : "member", color: String(r.color ?? "stone"), createdAt: req(r.created_at) });
      memberIds.add(String(r.id));
    }
    count("members", members.length, memberIds.size);

    // invites: 토큰은 해시로. 옛 초대는 기한이 없어 옮긴 때부터 30일
    const invites = readAll(s, "invites");
    let nInv = 0;
    for (const r of invites) {
      if (!teamIds.has(String(r.space_id))) {
        skip("invites", r.token, "팀이 없음");
        continue;
      }
      const by = str(r.created_by);
      await tx.insert(schema.invites).values({
        id: `inv_${hashToken(String(r.token)).slice(0, 12)}`,
        teamId: String(r.space_id),
        tokenHash: hashToken(String(r.token)),
        role: "member",
        createdBy: by && memberIds.has(by) ? by : null,
        expiresAt: new Date(Date.now() + 30 * 24 * 3600_000),
        createdAt: req(r.created_at),
      });
      nInv++;
    }
    count("invites", invites.length, nInv);

    // sessions → meetings
    const meetingIds = new Set<string>();
    const sessions = readAll(s, "sessions");
    for (const r of sessions) {
      if (!teamIds.has(String(r.space_id))) {
        skip("sessions", r.id, "팀이 없음");
        continue;
      }
      const st = meetingStatus(r);
      if (st.status !== String(r.status)) notes.push(`회의 ${r.id} 상태 ${r.status} → ${st.status} (${st.error})`);
      await tx.insert(schema.meetings).values({
        id: String(r.id),
        teamId: String(r.space_id),
        title: String(r.title),
        kind: meetingKind(r),
        status: st.status,
        heldAt: req(r.held_at, req(r.created_at)),
        participants: String(r.participants ?? "")
          .split(",")
          .map((x) => x.trim())
          .filter(Boolean),
        transcript: String(r.transcript ?? ""),
        stage: str(r.stage),
        stageDetail: str(r.stage_detail),
        topics: parseJson(r.topics_json, null),
        error: st.error,
        usage: parseJson(r.usage_json, null),
        liveRecord: parseJson(r.live_json, null),
        createdAt: req(r.created_at),
      });
      meetingIds.add(String(r.id));
    }
    count("sessions → meetings", sessions.length, meetingIds.size);
    const sessionTeam = new Map(sessions.map((r) => [String(r.id), String(r.space_id)]));

    // sources (id 그대로)
    const sources = readAll(s, "sources", "id");
    let nSrc = 0;
    const srcRows: (typeof schema.sources.$inferInsert)[] = [];
    for (const r of sources) {
      const teamId = str(r.space_id) ?? (r.session_id ? sessionTeam.get(String(r.session_id)) : undefined) ?? null;
      if (!teamId || !teamIds.has(teamId)) {
        skip("sources", r.id, "팀을 알 수 없음");
        continue;
      }
      const meetingId = str(r.session_id);
      if (meetingId && !meetingIds.has(meetingId)) {
        skip("sources", r.id, "회의가 없음");
        continue;
      }
      srcRows.push({
        id: Number(r.id),
        teamId,
        meetingId,
        kind: String(r.kind ?? "utterance"),
        idx: Number(r.idx),
        speaker: String(r.speaker ?? ""),
        text: String(r.text),
        docId: str(r.doc_id),
        loc: str(r.loc),
        externalId: str(r.external_id),
        externalUrl: str(r.external_url),
        contentHash: str(r.content_hash),
        at: toDate(r.at),
        gone: bool(r.gone),
        createdAt: toDate(r.created_at),
      });
      nSrc++;
    }
    for (let i = 0; i < srcRows.length; i += 500) await tx.insert(schema.sources).values(srcRows.slice(i, i + 500));
    await tx.execute(sql`select setval(pg_get_serial_sequence('sources', 'id'), greatest((select coalesce(max(id), 0) from sources), 1))`);
    count("sources", sources.length, nSrc);

    // commits
    const commitIds = new Set<string>();
    const commits = readAll(s, "commits", "space_id, seq");
    for (const r of commits) {
      if (!teamIds.has(String(r.space_id)) || !meetingIds.has(String(r.session_id))) {
        skip("commits", r.id, "팀이나 회의가 없음");
        continue;
      }
      const author = str(r.author_member_id);
      await tx.insert(schema.commits).values({
        id: String(r.id),
        teamId: String(r.space_id),
        meetingId: String(r.session_id),
        seq: Number(r.seq),
        message: String(r.message),
        status: String(r.status),
        needsReview: bool(r.needs_review),
        reviewReason: str(r.review_reason),
        reviewDeadline: toDate(r.review_deadline),
        reverted: bool(r.reverted),
        changes: parseJson(r.changes_json, []),
        authorMemberId: author && memberIds.has(author) ? author : null,
        createdAt: req(r.created_at),
      });
      commitIds.add(String(r.id));
    }
    count("commits", commits.length, commitIds.size);

    await copySimple(tx, s, "approvals", skip, count, (r) =>
      commitIds.has(String(r.commit_id)) && memberIds.has(String(r.member_id))
        ? { row: { id: String(r.id), commitId: String(r.commit_id), memberId: String(r.member_id), vote: String(r.vote), note: str(r.note), createdAt: req(r.created_at) }, table: schema.approvals }
        : "기록이나 멤버가 없음",
    );
    await copySimple(tx, s, "nodes", skip, count, (r) =>
      teamIds.has(String(r.space_id))
        ? {
            table: schema.nodes,
            row: {
              teamId: String(r.space_id),
              id: String(r.id),
              type: String(r.type),
              title: String(r.title),
              body: String(r.body ?? ""),
              topic: String(r.topic ?? ""),
              owner: str(r.owner),
              status: String(r.status),
              due: str(r.due),
              sourceIds: parseJson<number[]>(r.source_ids_json, []),
              supersededBy: str(r.superseded_by),
              supersedes: str(r.supersedes),
              rejectReason: str(r.reject_reason),
              createdCommitId: String(r.created_commit_id),
              updatedCommitId: String(r.updated_commit_id),
              sortOrder: Number(r.sort_order),
              reviewPending: bool(r.review_pending),
            },
          }
        : "팀이 없음",
    );
    await copySimple(tx, s, "comments", skip, count, (r) =>
      teamIds.has(String(r.space_id)) && memberIds.has(String(r.member_id))
        ? {
            table: schema.comments,
            row: { id: String(r.id), teamId: String(r.space_id), nodeId: String(r.node_id), memberId: String(r.member_id), sourceId: r.source_id === null ? null : Number(r.source_id), text: String(r.text), consumedBy: str(r.consumed_by), createdAt: req(r.created_at) },
          }
        : "팀이나 멤버가 없음",
    );
    await copySimple(tx, s, "briefings", skip, count, (r) =>
      teamIds.has(String(r.space_id))
        ? { table: schema.briefings, row: { teamId: String(r.space_id), headCommitId: str(r.head_commit_id), content: String(r.content), usage: parseJson(r.usage_json, null), stale: bool(r.stale), createdAt: req(r.created_at) } }
        : "팀이 없음",
    );
    const eventIds = new Set<string>();
    await copySimple(tx, s, "events", skip, count, (r) => {
      if (!teamIds.has(String(r.space_id))) return "팀이 없음";
      eventIds.add(String(r.id));
      return {
        table: schema.events,
        row: { id: String(r.id), teamId: String(r.space_id), kind: String(r.kind), actor: String(r.actor ?? "agent"), refType: str(r.ref_type), refId: str(r.ref_id), title: String(r.title), detail: str(r.detail), createdAt: req(r.created_at) },
      };
    });
    await copySimple(tx, s, "notifications", skip, count, (r) =>
      teamIds.has(String(r.space_id)) && memberIds.has(String(r.member_id)) && eventIds.has(String(r.event_id))
        ? { table: schema.notifications, row: { id: String(r.id), teamId: String(r.space_id), memberId: String(r.member_id), eventId: String(r.event_id), readAt: toDate(r.read_at), createdAt: req(r.created_at) } }
        : "팀, 멤버, 소식 중 없는 것이 있음",
    );
    // 연동 토큰은 암호문 그대로 옮긴다. aad가 팀 id(=옛 스페이스 id)와 연결 id에 묶여 있어 같은 MEETY_TOKEN_KEY면 그대로 풀린다
    await copySimple(tx, s, "connections", skip, count, (r) =>
      teamIds.has(String(r.space_id))
        ? {
            table: schema.connections,
            row: {
              id: String(r.id),
              teamId: String(r.space_id),
              connector: String(r.connector),
              installedBy: str(r.installed_by),
              scopes: String(r.scopes ?? ""),
              tokenEnc: str(r.token_enc),
              root: parseJson(r.root_json, {}),
              status: String(r.status ?? "ok"),
              createdAt: req(r.created_at),
              updatedAt: req(r.updated_at),
            },
          }
        : "팀이 없음",
    );
    await copySimple(tx, s, "exports", skip, count, (r) =>
      teamIds.has(String(r.space_id))
        ? {
            table: schema.exportsTable,
            row: {
              id: String(r.id),
              teamId: String(r.space_id),
              nodeId: String(r.node_id),
              connector: String(r.connector),
              target: String(r.target),
              externalId: str(r.external_id),
              externalUrl: str(r.external_url),
              nodeVersion: String(r.node_version),
              idempotencyKey: String(r.idempotency_key),
              status: String(r.status),
              error: str(r.error),
              claimedAt: toDate(r.claimed_at),
              pushedAt: toDate(r.pushed_at),
              createdAt: req(r.created_at),
            },
          }
        : "팀이 없음",
    );

    // docs + 사실(data/ingest/docs/<id>.json)
    const docs = readAll(s, "docs");
    let nDoc = 0;
    let nFact = 0;
    for (const r of docs) {
      if (!teamIds.has(String(r.space_id))) {
        skip("docs", r.id, "팀이 없음");
        continue;
      }
      const facts = readIngestFacts(opts.ingestDir, String(r.id));
      if (facts === null) notes.push(`자료 ${r.id}의 사실 파일이 없어 사실 없이 옮겼어요`);
      await tx.insert(schema.docs).values({
        teamId: String(r.space_id),
        id: String(r.id),
        kind: String(r.kind),
        connector: String(r.connector),
        externalId: str(r.external_id),
        externalUrl: str(r.external_url),
        title: String(r.title),
        role: String(r.role ?? "ref"),
        asOf: str(r.as_of),
        version: str(r.version),
        fetchedAt: req(r.fetched_at),
        acl: parseJson(r.acl_json, null),
        status: String(r.status ?? "active"),
        ingestStatus: "ready",
        createdAt: req(r.fetched_at),
        updatedAt: req(r.fetched_at),
      });
      if (facts?.length) {
        await tx.insert(schema.docFacts).values(
          facts.map((f, i) => ({ teamId: String(r.space_id), docId: String(r.id), id: f.id, text: f.text, kind: f.kind, loc: f.loc ?? "", quote: f.quote ?? "", keys: f.keys ?? null, sortOrder: i })),
        );
        nFact += facts.length;
      }
      nDoc++;
    }
    count("docs", docs.length, nDoc);
    if (docs.length) notes.push(`자료 사실 ${nFact}개를 옮겼어요`);
  });

  s.close();
  return { copyPath, teams: [...teamIds], tables: counts, skipped, notes };
}

interface IngestFact {
  id: string;
  text: string;
  kind: string;
  loc?: string;
  quote?: string;
  keys?: string[];
}
export function readIngestFacts(dir: string | undefined, docId: string): IngestFact[] | null {
  if (!dir) return null;
  const f = path.join(dir, "docs", `${docId}.json`);
  if (!fs.existsSync(f)) return null;
  return (JSON.parse(fs.readFileSync(f, "utf8")) as { facts?: IngestFact[] }).facts ?? [];
}

async function copySimple(
  tx: Tx,
  s: Database.Database,
  table: string,
  skip: (t: string, id: unknown, why: string) => void,
  count: (t: string, total: number, imported: number) => void,
  map: (r: Row) => { table: Parameters<Tx["insert"]>[0]; row: Record<string, unknown> } | string,
) {
  const rows = readAll(s, table);
  let n = 0;
  for (const r of rows) {
    const m = map(r);
    if (typeof m === "string") {
      skip(table, r.id ?? `${r.space_id}/${r.id}`, m);
      continue;
    }
    await tx.insert(m.table).values(m.row as never);
    n++;
  }
  count(table, rows.length, n);
}

// ───────── 맞춰 보기 ─────────
// SQLite 원래 값과 Postgres 값에서 따로 지문을 만들어 견준다. 옮기기 코드와 따로 짜서 같은 실수를 덮지 않게.

const h = (...xs: unknown[]) => createHash("sha256").update(JSON.stringify(xs)).digest("hex").slice(0, 16);
// JSON을 칸 순서와 상관없이 같은 글로
function canon(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canon);
  if (v && typeof v === "object") return Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, canon((v as Row)[k])]));
  return v;
}
const j = (v: unknown) => (typeof v === "string" ? canon(JSON.parse(v)) : canon(v ?? null));
const ms = (v: unknown) => (v ? toDate(v)?.getTime() ?? null : null);

export interface VerifyResult {
  ok: boolean;
  tables: { table: string; expected: number; actual: number; mismatched: string[] }[];
}

export async function verifyImport(copyPath: string, report: Pick<ImportReport, "teams" | "skipped">): Promise<VerifyResult> {
  const s = new Database(copyPath, { readonly: true });
  const db = getDb();
  const teams = report.teams;
  const skippedIds = (t: string) => new Set(report.skipped.filter((x) => x.table === t).map((x) => x.id));
  const out: VerifyResult["tables"] = [];
  const compare = (table: string, a: Map<string, string>, b: Map<string, string>) => {
    const mismatched: string[] = [];
    for (const [k, v] of a) if (b.get(k) !== v) mismatched.push(k);
    for (const k of b.keys()) if (!a.has(k)) mismatched.push(k);
    out.push({ table, expected: a.size, actual: b.size, mismatched });
  };
  const sq = (table: string, order = "rowid") => readAll(s, table, order).filter((r) => !skippedIds(table).has(String(r.id)));
  const T = teams.length ? teams : ["__none__"];

  compare(
    "teams",
    new Map(sq("spaces").map((r) => [String(r.id), h(r.name, r.approval_mode, Number(r.approval_count), Number(r.review_hours), Number(r.next_node_seq), bool(r.is_demo))])),
    new Map((await db.select().from(schema.teams).where(inArray(schema.teams.id, T))).map((r) => [r.id, h(r.name, r.approvalMode, r.approvalCount, r.reviewHours, r.nextNodeSeq, r.isDemo)])),
  );
  compare(
    "members",
    new Map(sq("members").map((r) => [String(r.id), h(r.space_id, r.name, r.role)])),
    new Map((await db.select().from(schema.members).where(inArray(schema.members.teamId, T))).map((r) => [r.id, h(r.teamId, r.name, r.role)])),
  );
  const userRows = sq("users");
  compare(
    "users",
    new Map(userRows.map((r) => [String(r.id), h(String(r.email).toLowerCase(), r.name, LEGACY_PREFIX + String(r.password_hash))])),
    new Map(
      userRows.length
        ? (
            await db
              .select({ id: schema.users.id, email: schema.users.email, name: schema.users.name, pw: schema.authAccounts.password })
              .from(schema.users)
              .innerJoin(schema.authAccounts, eq(schema.authAccounts.userId, schema.users.id))
              .where(inArray(schema.users.id, userRows.map((r) => String(r.id))))
          ).map((r) => [r.id, h(r.email, r.name, r.pw)])
        : [],
    ),
  );
  compare(
    "meetings",
    new Map(sq("sessions").map((r) => [String(r.id), h(r.space_id, r.title, r.transcript, j(r.topics_json), j(r.live_json), j(r.usage_json))])),
    new Map((await db.select().from(schema.meetings).where(inArray(schema.meetings.teamId, T))).map((r) => [r.id, h(r.teamId, r.title, r.transcript, canon(r.topics), canon(r.liveRecord), canon(r.usage))])),
  );
  compare(
    "sources",
    new Map(sq("sources", "id").map((r) => [String(r.id), h(r.session_id ?? null, Number(r.idx), r.speaker ?? "", r.text, r.kind ?? "utterance", r.doc_id ?? null)])),
    new Map((await db.select().from(schema.sources).where(inArray(schema.sources.teamId, T))).map((r) => [String(r.id), h(r.meetingId, r.idx, r.speaker, r.text, r.kind, r.docId)])),
  );
  compare(
    "commits",
    new Map(sq("commits").map((r) => [String(r.id), h(r.space_id, r.session_id, Number(r.seq), r.message, r.status, bool(r.needs_review), bool(r.reverted), j(r.changes_json), ms(r.review_deadline))])),
    new Map((await db.select().from(schema.commits).where(inArray(schema.commits.teamId, T))).map((r) => [r.id, h(r.teamId, r.meetingId, r.seq, r.message, r.status, r.needsReview, r.reverted, canon(r.changes), r.reviewDeadline?.getTime() ?? null)])),
  );
  compare(
    "nodes",
    new Map(sq("nodes").map((r) => [`${r.space_id}/${r.id}`, h(r.type, r.title, r.body, r.topic, r.owner ?? null, r.status, r.due ?? null, j(r.source_ids_json), r.superseded_by ?? null, r.supersedes ?? null, Number(r.sort_order), bool(r.review_pending))])),
    new Map((await db.select().from(schema.nodes).where(inArray(schema.nodes.teamId, T))).map((r) => [`${r.teamId}/${r.id}`, h(r.type, r.title, r.body, r.topic, r.owner, r.status, r.due, canon(r.sourceIds), r.supersededBy, r.supersedes, r.sortOrder, r.reviewPending)])),
  );
  compare(
    "approvals",
    new Map(sq("approvals").map((r) => [String(r.id), h(r.commit_id, r.member_id, r.vote, r.note ?? null)])),
    new Map((await db.select().from(schema.approvals).innerJoin(schema.commits, eq(schema.commits.id, schema.approvals.commitId)).where(inArray(schema.commits.teamId, T))).map(({ approvals: r }) => [r.id, h(r.commitId, r.memberId, r.vote, r.note)])),
  );
  compare(
    "comments",
    new Map(sq("comments").map((r) => [String(r.id), h(r.space_id, r.node_id, r.member_id, r.text, r.consumed_by ?? null)])),
    new Map((await db.select().from(schema.comments).where(inArray(schema.comments.teamId, T))).map((r) => [r.id, h(r.teamId, r.nodeId, r.memberId, r.text, r.consumedBy)])),
  );
  compare(
    "briefings",
    new Map(sq("briefings").map((r) => [String(r.space_id), h(r.content, r.head_commit_id ?? null, bool(r.stale))])),
    new Map((await db.select().from(schema.briefings).where(inArray(schema.briefings.teamId, T))).map((r) => [r.teamId, h(r.content, r.headCommitId, r.stale)])),
  );
  compare(
    "events",
    new Map(sq("events").map((r) => [String(r.id), h(r.space_id, r.kind, r.actor, r.title, r.detail ?? null, ms(r.created_at))])),
    new Map((await db.select().from(schema.events).where(inArray(schema.events.teamId, T))).map((r) => [r.id, h(r.teamId, r.kind, r.actor, r.title, r.detail, r.createdAt.getTime())])),
  );
  compare(
    "notifications",
    new Map(sq("notifications").map((r) => [String(r.id), h(r.member_id, r.event_id, ms(r.read_at))])),
    new Map((await db.select().from(schema.notifications).where(inArray(schema.notifications.teamId, T))).map((r) => [r.id, h(r.memberId, r.eventId, r.readAt?.getTime() ?? null)])),
  );
  compare(
    "connections",
    new Map(sq("connections").map((r) => [String(r.id), h(r.space_id, r.connector, r.token_enc ?? null, j(r.root_json))])),
    new Map((await db.select().from(schema.connections).where(inArray(schema.connections.teamId, T))).map((r) => [r.id, h(r.teamId, r.connector, r.tokenEnc, canon(r.root))])),
  );
  compare(
    "docs",
    new Map(sq("docs").map((r) => [`${r.space_id}/${r.id}`, h(r.title, r.kind, r.connector, r.status)])),
    new Map((await db.select().from(schema.docs).where(inArray(schema.docs.teamId, T))).map((r) => [`${r.teamId}/${r.id}`, h(r.title, r.kind, r.connector, r.status)])),
  );
  s.close();
  return { ok: out.every((t) => t.expected === t.actual && !t.mismatched.length), tables: out };
}
