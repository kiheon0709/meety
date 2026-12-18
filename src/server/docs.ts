// 자료: 목록, 올리기(사실 뽑기는 뒤에서), 보기, 사실, 보관.
// 사실 뽑기 엔진은 지금 것(src/lib/ingest의 ingestFile) 그대로 쓰고, 결과를 이 팀의 doc_facts 표에 옮겨 둔다.
import { createHash } from "node:crypto";
import { and, asc, count, eq, inArray, ne } from "drizzle-orm";
import type { Extractor } from "@/lib/ingest/extract";
import type * as C from "./api-contract";
import type { TeamAccess } from "./authz";
import { getDb, schema } from "./db";
import { HttpError } from "./http";
import type { Source } from "@/lib/guard/fence";
import { errForLog } from "./log";
import { checkFile, filePath, putFile } from "./storage";
import { genId } from "./teams";
import { assertWithinMonthlyCost, recordUsage } from "./usage";

const { docs, docFacts, members } = schema;
type DocRow = typeof docs.$inferSelect;

function docStatus(r: DocRow): C.DocStatus {
  if (r.status === "gone") return "archived";
  return r.ingestStatus as C.DocStatus;
}

async function factCounts(teamId: string, ids: string[]): Promise<Map<string, number>> {
  if (!ids.length) return new Map();
  const rows = await getDb()
    .select({ docId: docFacts.docId, n: count() })
    .from(docFacts)
    .where(and(eq(docFacts.teamId, teamId), inArray(docFacts.docId, ids)))
    .groupBy(docFacts.docId);
  return new Map(rows.map((r) => [r.docId, r.n]));
}

async function toDocs(teamId: string, rows: DocRow[]): Promise<C.Doc[]> {
  const counts = await factCounts(teamId, rows.map((r) => r.id));
  const uploaderIds = [...new Set(rows.map((r) => r.uploadedBy).filter((x): x is string => !!x))];
  const names = uploaderIds.length ? new Map((await getDb().select({ id: members.id, name: members.name }).from(members).where(inArray(members.id, uploaderIds))).map((m) => [m.id, m.name])) : new Map();
  return rows.map((r) => ({
    id: r.id,
    teamId: r.teamId,
    title: r.title,
    kind: r.kind as C.Doc["kind"],
    connector: r.connector,
    status: docStatus(r),
    error: r.ingestError,
    bytes: r.bytes,
    mime: r.mime,
    factCount: counts.get(r.id) ?? 0,
    uploadedBy: r.uploadedBy ? { memberId: r.uploadedBy, name: names.get(r.uploadedBy) ?? "" } : null,
    externalUrl: r.externalUrl,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  }));
}

export async function listDocs(teamId: string, status: string | null): Promise<C.Doc[]> {
  const rows = await getDb()
    .select()
    .from(docs)
    .where(and(eq(docs.teamId, teamId), status === "archived" ? eq(docs.status, "gone") : ne(docs.status, "gone"), status && status !== "archived" ? eq(docs.ingestStatus, status) : undefined))
    .orderBy(asc(docs.createdAt));
  return toDocs(teamId, rows);
}

async function getDocRow(teamId: string, docId: string): Promise<DocRow> {
  const [r] = await getDb().select().from(docs).where(and(eq(docs.teamId, teamId), eq(docs.id, docId)));
  if (!r) throw new HttpError("not_found", "자료를 찾지 못했어요");
  return r;
}

export async function getDoc(teamId: string, docId: string): Promise<C.Doc> {
  return (await toDocs(teamId, [await getDocRow(teamId, docId)]))[0];
}

export async function listFacts(teamId: string, docId: string): Promise<C.DocFact[]> {
  await getDocRow(teamId, docId);
  const rows = await getDb()
    .select()
    .from(docFacts)
    .where(and(eq(docFacts.teamId, teamId), eq(docFacts.docId, docId)))
    .orderBy(asc(docFacts.sortOrder));
  return rows.map((f) => ({ id: f.id, docId: f.docId, text: f.text, kind: f.kind as C.DocFact["kind"], loc: f.loc, quote: f.quote }));
}

export async function archiveDoc(a: TeamAccess, docId: string): Promise<void> {
  const r = await getDocRow(a.team.id, docId);
  if (a.member.role !== "owner" && r.uploadedBy !== a.member.id) throw new HttpError("forbidden", "올린 사람이나 팀장만 보관할 수 있어요");
  await getDb()
    .update(docs)
    .set({ status: "gone", updatedAt: new Date() })
    .where(and(eq(docs.teamId, a.team.id), eq(docs.id, docId)));
}

// ───────── 올리기 ─────────

// 시험에서 모델 없이 돌리려고 바꿔 끼운다
let extractor: Extractor | undefined;
export function setDocExtractor(e: Extractor | undefined): void {
  extractor = e;
}
// 뒤에서 도는 사실 뽑기 (시험이 끝나길 기다릴 수 있게)
export const docJobs = new Map<string, Promise<void>>();

export async function uploadDoc(a: TeamAccess, file: { name: string; bytes: Buffer }): Promise<{ doc: C.Doc; created: boolean }> {
  const { base, ext, mime } = checkFile(file.name, file.bytes);
  const teamId = a.team.id;
  const hash = createHash("sha256").update(file.bytes).digest("hex");
  const db = getDb();
  const [same] = await db
    .select()
    .from(docs)
    .where(and(eq(docs.teamId, teamId), eq(docs.contentHash, hash), ne(docs.status, "gone"), ne(docs.ingestStatus, "error")))
    .limit(1);
  if (same) return { doc: (await toDocs(teamId, [same]))[0], created: false };
  await assertWithinMonthlyCost(teamId);
  const id = genId("dc");
  const key = putFile(teamId, id, ext, file.bytes);
  const [row] = await db
    .insert(docs)
    .values({ teamId, id, kind: "doc", connector: "upload", title: base, ingestStatus: "processing", contentHash: hash, bytes: file.bytes.length, mime, storageKey: key, uploadedBy: a.member.id })
    .returning();
  startExtract(teamId, id, key);
  return { doc: (await toDocs(teamId, [row]))[0], created: true };
}

// 뒤에서 사실 뽑기를 시작한다 (올리기, 노션 가져오기가 같이 쓴다)
// source: 바깥 연결(노션)에서 가져온 글이면 그 이름 — 사실 뽑기에서 울타리로 감싼다
export function startExtract(teamId: string, docId: string, key: string, source?: Source): void {
  const job = extractInBackground(teamId, docId, key, source).finally(() => docJobs.delete(`${teamId}/${docId}`));
  docJobs.set(`${teamId}/${docId}`, job);
}

async function extractInBackground(teamId: string, docId: string, key: string, source?: Source): Promise<void> {
  const db = getDb();
  try {
    const { ingestFile } = await import("@/lib/ingest");
    const r = await ingestFile(filePath(key), { extractor, source });
    const facts = r.facts.map((f, i) => ({
      teamId,
      docId,
      id: `${docId}#${i + 1}`,
      text: f.text,
      kind: f.kind,
      loc: f.loc ?? "",
      quote: f.quote ?? "",
      keys: (f as { keys?: string[] }).keys ?? null,
      sortOrder: i,
    }));
    await db.transaction(async (tx) => {
      await tx.delete(docFacts).where(and(eq(docFacts.teamId, teamId), eq(docFacts.docId, docId)));
      if (facts.length) await tx.insert(docFacts).values(facts);
      await tx.update(docs).set({ ingestStatus: "ready", ingestError: null, version: r.info.id, updatedAt: new Date() }).where(and(eq(docs.teamId, teamId), eq(docs.id, docId)));
    });
    if (r.usage) await recordUsage({ teamId, kind: "doc_extract", model: r.usage.model, inputTokens: r.usage.input_tokens, outputTokens: r.usage.output_tokens, costUsd: r.usage.cost_usd });
  } catch (e) {
    console.error("[docs] 사실 뽑기 실패", docId, errForLog(e));
    await db
      .update(docs)
      .set({ ingestStatus: "error", ingestError: "파일을 읽지 못했어요", updatedAt: new Date() })
      .where(and(eq(docs.teamId, teamId), eq(docs.id, docId)))
      .catch(() => undefined);
  }
}
