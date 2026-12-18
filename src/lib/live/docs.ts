// 자료(S4 @/lib/ingest)를 회의에 붙이는 곳. 자료는 스페이스에 묶어서만 쓴다:
// 어느 스페이스가 어떤 자료를 쓸 수 있는지는 data/ingest/owners.json에 따로 적는다
// (계약 DocInfo에 spaceId가 없어서 — 계약 변경 제안).
import fs from "node:fs";
import path from "node:path";
import { dataDir } from "../ingest/config";
import { getFacts, ingestPath, listDocs, searchDocs } from "../ingest";
import { forgetDoc, recordDoc } from "../ingest/sources";
import { FactIndex } from "../ingest/search";
import { storeKind } from "../../server/store";
import type { DocFact, DocInfo } from "./contract";

export { getFacts, listDocs, searchDocs };

// ───────── MEETY_STORE=postgres: 팀이 새 API로 올린 자료 (docs, doc_facts 표) ─────────
// 회의 시작 전에 live-store가 팀 자료를 읽어 여기 둔다 (setTeamDocs). 두뇌는 동기로 읽으므로 메모리에 둔다.
// 그때부터 이 팀의 자료 목록, 사실, 검색은 파일(owners.json, data/ingest) 대신 이것을 본다. 설계 6단계.
interface PgDoc {
  teamId: string;
  info: DocInfo;
  facts: DocFact[];
  at: number;
}
const pgDocs = new Map<string, PgDoc>();
const pgIndexes = new Map<string, FactIndex>();
const PG_DOCS_KEEP_MS = 12 * 3600_000; // 그동안 다시 읽히지 않은 팀 자료는 메모리에서 뺀다 (회의 하나보다 길게)

export function setTeamDocs(teamId: string, list: { info: DocInfo; facts: DocFact[] }[]): void {
  const now = Date.now();
  for (const [id, d] of pgDocs) if (d.teamId === teamId || now - d.at > PG_DOCS_KEEP_MS) pgDocs.delete(id);
  for (const d of list) pgDocs.set(d.info.id, { teamId, info: d.info, facts: d.facts, at: now });
  pgIndexes.clear();
}

// 지운 팀 자료를 메모리에서도 뺀다 (지우기, 시험)
export function dropTeamDocs(teamId?: string): void {
  for (const [id, d] of pgDocs) if (!teamId || d.teamId === teamId) pgDocs.delete(id);
  pgIndexes.clear();
}

const pg = () => storeKind() === "postgres";

const ownersFile = () => path.join(dataDir(), "owners.json");

function readOwners(): Record<string, string[]> {
  try {
    return JSON.parse(fs.readFileSync(ownersFile(), "utf8")) as Record<string, string[]>;
  } catch {
    return {};
  }
}

export function bindDoc(spaceId: string, docId: string) {
  const o = readOwners();
  o[docId] = [...new Set([...(o[docId] ?? []), spaceId])];
  fs.mkdirSync(path.dirname(ownersFile()), { recursive: true });
  fs.writeFileSync(ownersFile(), JSON.stringify(o, null, 1));
  recordDoc(spaceId, docId);
}

// 연결을 끊을 때 (S5 notion.ts): 그 스페이스 묶음에서만 뺀다. 다른 스페이스 묶음은 그대로
export function unbindDoc(spaceId: string, docId: string) {
  const o = readOwners();
  if (!o[docId]) return;
  o[docId] = o[docId].filter((s) => s !== spaceId);
  if (!o[docId].length) delete o[docId];
  fs.writeFileSync(ownersFile(), JSON.stringify(o, null, 1));
  forgetDoc(spaceId, docId);
}

// 그 스페이스 묶음을 keep만 남기고 푼다 (scripts/live-docs.ts --replace). 푼 docId를 돌려준다.
// 원본 DB를 복사한 회의에 예전 묶음(시험용 가짜 기획·옛 기획)이 따라와 근거가 되는 걸 막는다.
export function keepOnlyDocs(spaceId: string, keep: string[]): string[] {
  const o = readOwners();
  const drop = Object.keys(o).filter((id) => o[id].includes(spaceId) && !keep.includes(id));
  for (const id of drop) unbindDoc(spaceId, id);
  return drop;
}

export function docsForSpace(spaceId: string): DocInfo[] {
  if (pg()) return [...pgDocs.values()].filter((d) => d.teamId === spaceId).map((d) => d.info);
  const o = readOwners();
  return listDocs().filter((d) => o[d.id]?.includes(spaceId));
}

// 회의가 요청한 docIds 중 그 스페이스 자료만 남긴다
export function allowedDocIds(spaceId: string, docIds: string[]): string[] {
  const mine = new Set(docsForSpace(spaceId).map((d) => d.id));
  return docIds.filter((id) => mine.has(id));
}

// 회의 시작 때 자료를 다시 읽어 둔다 (같은 내용이면 캐시라 비용 0). 바뀐 파일을 다시 뽑느라 오래 걸리면 기다리지 않는다.
export async function refreshDocs(docIds: string[], waitMs = 3000): Promise<void> {
  if (pg()) return; // Postgres 자료는 올릴 때 이미 뽑아 둔다
  const byId = new Map(listDocs().map((d) => [d.id, d]));
  const jobs = docIds
    .map((id) => byId.get(id)?.path)
    .filter((p): p is string => !!p && fs.existsSync(path.resolve(p)))
    .map((p) => ingestPath(p).catch(() => undefined));
  await Promise.race([Promise.all(jobs), new Promise((r) => setTimeout(r, waitMs))]);
}

// 사실이 많으면 고정 층에 다 넣지 않고 발화마다 찾는다
export const FIXED_FACTS_MAX = 80;
// 이 수까지는 사실을 모두 고정 칸(ctx.text)에 넣는다. FIXED_FACTS_MAX를 넘으면 자료 제목을 한 번만 적는 묶음 꼴로 줄인다.
// 11/10 11차: 측정 구간 c2에서 자료 153개라 말마다 글자 검색만 해서, watch가 pivot 메모의 "범위 좁히기는 잘못 동의, 넓게 간다"(kind claim)를 못 봤다.
// 고정 칸은 캐시로 읽힌다(라우팅 측정: watch Cohere 캐시 읽기 97~99%)
export const FIXED_FACTS_WATCH_MAX = 200;

export function factsFor(docIds: string[]): DocFact[] {
  if (pg()) return docIds.flatMap((id) => pgDocs.get(id)?.facts ?? []);
  return docIds.flatMap((id) => getFacts(id));
}

// 고른 자료의 제목 (docId → 제목)
export function docTitles(docIds: string[]): Map<string, string> {
  if (pg()) return new Map(docIds.flatMap((id) => (pgDocs.has(id) ? [[id, pgDocs.get(id)!.info.title] as const] : [])));
  return new Map(listDocs().filter((d) => docIds.includes(d.id)).map((d) => [d.id, d.title]));
}

export function searchFacts(text: string, docIds: string[], k = 3): DocFact[] {
  if (!docIds.length) return [];
  if (pg()) {
    // 글자 2-gram + 낱말 BM25 (파일 판과 같은 색인, 임베딩 없이). 자료 묶음마다 한 번 만든다
    const key = [...new Set(docIds)].sort().join("|");
    let index = pgIndexes.get(key);
    if (!index) {
      index = new FactIndex(factsFor(docIds));
      pgIndexes.set(key, index);
    }
    return index.search(text, k, docIds).map((r) => r.fact);
  }
  return searchDocs(text, k, { docIds }).map((r) => r.fact);
}
