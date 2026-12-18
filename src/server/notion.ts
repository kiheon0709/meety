// 노션 연결 (Postgres 판). SQLite 판(src/lib/integrations/notion.ts)과 같은 인가, 같은 MCP 읽기를 쓰고
// 연결은 connections 표에(토큰은 팀 id에 묶어 암호화), 가져온 페이지는 docs 표에 connector "notion"으로 둔다.
// 사실 뽑기는 파일 올리기와 같은 길(startExtract)이다.
import { createHash } from "node:crypto";
import { and, asc, eq, ne } from "drizzle-orm";
import { open, seal } from "@/lib/integrations/crypto";
import type { FetchLike } from "@/lib/integrations/http";
import { callTool, McpAuthError } from "@/lib/integrations/mcp";
import { connectorReady, MCP_CONNECTORS } from "@/lib/integrations/connectors";
import { childPages, NOTION_MCP_URL, NOTION_REDIRECT, NotionError, notionPageId, parseSearch, toRawItem, type RawItem } from "@/lib/integrations/notion";
import { beginAuth, discover, finishAuth, OAuthError, refresh, takePending, type TokenSet } from "@/lib/integrations/oauth";
import type { LookupSource } from "@/lib/live/team-lookup";
import type * as C from "./api-contract";
import type { TeamAccess } from "./authz";
import { getDb, schema } from "./db";
import { docJobs, getDoc, listDocs, startExtract } from "./docs";
import { HttpError } from "./http";
import { log } from "./log";
import { putFile } from "./storage";
import { genId } from "./teams";
import { assertWithinMonthlyCost } from "./usage";

const { connections, docs } = schema;

interface NotionSecret extends TokenSet {
  client_id: string;
  issuer: string;
  token_endpoint: string;
  resource: string;
}

// SQLite 판과 같은 꼴 (spaceId 자리에 팀 id)
const aad = (teamId: string) => `${teamId}:notion`;

async function connRow(teamId: string) {
  const [r] = await getDb()
    .select()
    .from(connections)
    .where(and(eq(connections.teamId, teamId), eq(connections.connector, "notion")));
  return r;
}

async function putSecret(teamId: string, secret: NotionSecret, c: { installedBy?: string | null; scopes?: string } = {}): Promise<void> {
  const enc = seal(JSON.stringify(secret), aad(teamId));
  const now = new Date();
  await getDb()
    .insert(connections)
    .values({ id: genId("cn"), teamId, connector: "notion", installedBy: c.installedBy ?? null, scopes: c.scopes ?? "", tokenEnc: enc, status: "ok" })
    .onConflictDoUpdate({
      target: [connections.teamId, connections.connector],
      set: { tokenEnc: enc, status: "ok", updatedAt: now, ...(c.installedBy !== undefined ? { installedBy: c.installedBy } : {}), ...(c.scopes !== undefined ? { scopes: c.scopes } : {}) },
    });
}

async function setStatus(teamId: string, status: "ok" | "expired"): Promise<void> {
  await getDb()
    .update(connections)
    .set({ status, updatedAt: new Date() })
    .where(and(eq(connections.teamId, teamId), eq(connections.connector, "notion")));
}

// ───────── 연결 ─────────

export async function beginTeamNotionAuth(teamId: string, memberId: string, fetchImpl?: FetchLike): Promise<string> {
  const clientId = process.env.NOTION_MCP_CLIENT_ID;
  if (!clientId) {
    log("warn", "노션 앱 키가 없어 연결을 시작하지 못함 (NOTION_MCP_CLIENT_ID, scripts/notion-register.ts)", { teamId });
    throw new HttpError("unavailable", "지금은 노션을 연결할 수 없어요");
  }
  const as = await discover("notion", NOTION_MCP_URL, fetchImpl);
  return beginAuth(as, { spaceId: teamId, memberId, connector: "notion", redirectUri: NOTION_REDIRECT, clientId });
}

// 콜백 (/api/integrations/notion/callback이 Postgres 판일 때 부른다). state는 한 번만 쓰인다
export async function finishTeamNotionAuth(q: { state: string; code: string; iss?: string | null }, fetchImpl?: FetchLike): Promise<{ teamId: string }> {
  const p = takePending(q.state);
  if (!p || p.connector !== "notion") throw new OAuthError("연결 요청이 없거나 오래됐어요 (state)");
  const t = await finishAuth(p, q, fetchImpl);
  await putSecret(p.spaceId, { ...t, client_id: p.clientId, issuer: p.issuer, token_endpoint: p.tokenEndpoint, resource: p.resource }, { installedBy: p.memberId, scopes: t.scope ?? "" });
  return { teamId: p.spaceId };
}

// 만료 1분 전이면 새로 받는다. 못 받으면 연결을 expired로 두고 null
async function teamNotionToken(teamId: string, fetchImpl?: FetchLike): Promise<string | null> {
  const r = await connRow(teamId);
  if (!r?.tokenEnc || r.status !== "ok") return null;
  const s = JSON.parse(open(r.tokenEnc, aad(teamId))) as NotionSecret;
  if (!s.expires_at || s.expires_at - Date.now() > 60_000) return s.access_token;
  // 노션은 새로 받을 때마다 refresh 토큰을 바꾸고, 지난 것을 다시 쓰면 허락 전체를 거둔다 (developers.notion.com/guides/mcp/build-mcp-client).
  // 그래서 한 팀의 새로 받기는 한 번에 하나: 이 프로세스 안에서는 같은 약속을 나눠 쓰고, 프로세스끼리는(웹과 회의 작업자) 연결 행을 잠근다
  let p = refreshing.get(teamId);
  if (!p) {
    p = refreshLocked(teamId, fetchImpl).finally(() => refreshing.delete(teamId));
    refreshing.set(teamId, p);
  }
  return p;
}
const refreshing = new Map<string, Promise<string | null>>();

async function refreshLocked(teamId: string, fetchImpl?: FetchLike): Promise<string | null> {
  return getDb().transaction(async (tx) => {
    const where = and(eq(connections.teamId, teamId), eq(connections.connector, "notion"));
    const [row] = await tx.select().from(connections).where(where).for("update");
    if (!row?.tokenEnc || row.status !== "ok") return null;
    const s = JSON.parse(open(row.tokenEnc, aad(teamId))) as NotionSecret;
    if (!s.expires_at || s.expires_at - Date.now() > 60_000) return s.access_token; // 다른 프로세스가 잠금을 쥔 사이 이미 새로 받음
    const expire = () => tx.update(connections).set({ status: "expired", updatedAt: new Date() }).where(where);
    if (!s.refresh_token) {
      await expire();
      return null;
    }
    try {
      const t = await refresh("notion", s.token_endpoint, { refresh_token: s.refresh_token, client_id: s.client_id, resource: s.resource }, fetchImpl);
      await tx.update(connections).set({ tokenEnc: seal(JSON.stringify({ ...s, ...t }), aad(teamId)), updatedAt: new Date() }).where(where);
      return t.access_token;
    } catch {
      await expire();
      return null;
    }
  });
}

export async function notionStatus(teamId: string): Promise<C.NotionStatus> {
  const r = await connRow(teamId);
  const pages = (await listDocs(teamId, null)).filter((d) => d.connector === "notion");
  return { ready: connectorReady("notion"), connected: r?.status === "ok", status: (r?.status as C.NotionStatus["status"]) ?? null, pages };
}

// 끊기: 토큰을 지우고, 가져온 페이지는 보관으로 (미티가 더는 근거로 쓰지 않는다)
export async function disconnectTeamNotion(teamId: string): Promise<void> {
  const db = getDb();
  await db.transaction(async (tx) => {
    await tx.delete(connections).where(and(eq(connections.teamId, teamId), eq(connections.connector, "notion")));
    await tx
      .update(docs)
      .set({ status: "gone", updatedAt: new Date() })
      .where(and(eq(docs.teamId, teamId), eq(docs.connector, "notion")));
  });
}

// 연결한 사람이 팀을 나가거나 계정을 지우면: 그 사람 권한으로 받은 토큰이니 끊는다 (가져온 페이지도 보관으로)
export async function dropNotionIfInstalledBy(teamId: string, memberId: string): Promise<boolean> {
  const r = await connRow(teamId);
  if (!r || r.installedBy !== memberId) return false;
  await disconnectTeamNotion(teamId);
  log("info", "노션 연결을 끊음 (연결한 사람이 나감)", { teamId });
  return true;
}

// ───────── 노션 읽기 도구 부르기 ─────────

// 팀마다 노션 도구 호출 한도 (1분 창). 팀 하나가 여러 페이지 가져오기를 연달아 눌러도 다른 팀의 호출을 밀어내지 않게,
// 그리고 노션 쪽 한도(사용자 토큰마다, 값은 [미확인])에 걸리기 전에 우리가 먼저 멈춘다. 30페이지 미리 보기 + 회의 중 찾기가 들어갈 만큼
export const NOTION_CALLS = { perMin: Number(process.env.MEETY_NOTION_CALLS_PER_MIN) || 90 };
const callWindows = new Map<string, { n: number; reset: number }>();
function takeCall(teamId: string, now = Date.now()): void {
  const w = callWindows.get(teamId);
  if (!w || w.reset <= now) return void callWindows.set(teamId, { n: 1, reset: now + 60_000 });
  if (w.n >= NOTION_CALLS.perMin) throw new HttpError("rate_limited", "노션을 너무 자주 불렀어요. 1분 뒤에 다시 해 주세요", { retryAfterS: Math.ceil((w.reset - now) / 1000) });
  w.n++;
}
export function resetNotionCallWindows(): void {
  callWindows.clear();
}

// 팀 토큰으로 읽기 도구 하나. 토큰이 없거나 만료면 409, 노션이 실패하면 502, 팀 한도를 넘으면 429
async function teamTool(teamId: string, tool: string, args: Record<string, unknown>, opts: { fetch?: FetchLike; signal?: AbortSignal } = {}): Promise<string> {
  if (!(await connRow(teamId))) throw new HttpError("conflict", "이 팀은 노션에 연결돼 있지 않아요");
  takeCall(teamId);
  const token = await teamNotionToken(teamId, opts.fetch);
  if (!token) throw new HttpError("conflict", "노션 연결이 만료됐어요. 다시 연결해 주세요");
  try {
    return (await callTool("notion", NOTION_MCP_URL, token, tool, args, opts.fetch, opts.signal)).text;
  } catch (e) {
    if (e instanceof McpAuthError) {
      await setStatus(teamId, "expired");
      throw new HttpError("conflict", "노션 연결이 만료됐어요. 다시 연결해 주세요");
    }
    // 노션 쪽 한도: 도구 오류에 code "rate_limited" (developers.notion.com/guides/mcp/rate-limits)
    if (/rate_limited/.test((e as Error).message)) throw new HttpError("rate_limited", "노션이 잠깐 쉬라고 해요. 조금 뒤에 다시 해 주세요");
    log("warn", "노션 도구 실패", { teamId, tool, err: (e as Error).name }); // 노션이 준 글은 로그에 안 남긴다
    throw new HttpError("upstream", "노션에서 가져오지 못했어요");
  }
}

// 여러 페이지 미리 보기에서 읽은 글을 10분 들고 있다가 가져오기에 쓴다 (노션을 두 번 안 부르게)
const FETCHED_TTL_MS = 10 * 60_000;
const fetched = new Map<string, { text: string; at: number }>();
async function fetchPageText(teamId: string, id: string, opts: { fetch?: FetchLike; fresh?: boolean; signal?: AbortSignal } = {}): Promise<string> {
  const k = `${teamId}:${id}`;
  const hit = fetched.get(k);
  if (!opts.fresh && hit && Date.now() - hit.at < FETCHED_TTL_MS) return hit.text;
  const text = await teamTool(teamId, MCP_CONNECTORS.notion.readTools.fetch, { id }, opts);
  for (const [key, v] of fetched) if (Date.now() - v.at > FETCHED_TTL_MS) fetched.delete(key);
  fetched.set(k, { text, at: Date.now() });
  return text;
}
export function forgetFetched(teamId?: string): void {
  for (const k of fetched.keys()) if (!teamId || k.startsWith(`${teamId}:`)) fetched.delete(k);
}

// ───────── 가져오기 ─────────

function parseRef(ref: string): string {
  try {
    return notionPageId(ref);
  } catch (e) {
    throw new HttpError("validation", (e as Error).message);
  }
}

// 페이지 하나를 자료로. 같은 페이지를 다시 가져오면 같은 자료를 새 내용으로 다시 읽는다
export async function importTeamNotionPage(a: TeamAccess, ref: string, opts: { fetch?: FetchLike } = {}): Promise<{ doc: C.Doc; created: boolean }> {
  const id = parseRef(ref);
  if (!(await connRow(a.team.id))) throw new HttpError("conflict", "이 팀은 노션에 연결돼 있지 않아요");
  await assertWithinMonthlyCost(a.team.id);
  const text = await fetchPageText(a.team.id, id, { ...opts, fresh: true });
  return savePage(a, toRawItem(text, /^https:/i.test(ref.trim()) ? ref.trim() : id));
}

async function savePage(a: TeamAccess, raw: RawItem): Promise<{ doc: C.Doc; created: boolean }> {
  const teamId = a.team.id;
  // 미티가 써 넣은 페이지는 사실로 만들지 않는다 (메아리)
  if (raw.createdByMeety) throw new HttpError("conflict", "미티가 써 넣은 페이지라 자료로 읽지 않아요");
  const body = raw.markdown ?? "";
  const bytes = Buffer.from((/^#\s/.test(body) ? "" : `# ${raw.title}\n\n`) + body, "utf8");
  const hash = createHash("sha256").update(bytes).digest("hex");
  const db = getDb();
  const [prev] = await db
    .select()
    .from(docs)
    .where(and(eq(docs.teamId, teamId), eq(docs.connector, "notion"), eq(docs.externalId, raw.externalId), ne(docs.status, "gone")))
    .orderBy(asc(docs.createdAt))
    .limit(1);
  const docId = prev?.id ?? genId("dc");
  const key = putFile(teamId, docId, ".md", bytes);
  const row = { title: raw.title.slice(0, 200), externalUrl: raw.url, version: raw.lastEditedTime, contentHash: hash, bytes: bytes.length, mime: "text/markdown", storageKey: key, ingestStatus: "processing", ingestError: null, fetchedAt: new Date(), updatedAt: new Date() };
  if (prev) await db.update(docs).set(row).where(and(eq(docs.teamId, teamId), eq(docs.id, docId)));
  else await db.insert(docs).values({ teamId, id: docId, kind: "page", connector: "notion", externalId: raw.externalId, uploadedBy: a.member.id, ...row });
  queueExtract(teamId, docId, key);
  return { doc: await getDoc(teamId, docId), created: !prev };
}

// 사실 뽑기는 한 번에 EXTRACT_AT_ONCE 페이지만 (페이지 하나가 Haiku를 4개까지 동시에 부른다. 30개를 한꺼번에 돌리면 조직 동시 요청 한도 429)
const EXTRACT_AT_ONCE = 2;
const waiting: { teamId: string; docId: string; key: string }[] = [];
let running = 0;
let idle: Promise<void> = Promise.resolve();
let wake: (() => void) | null = null;
function queueExtract(teamId: string, docId: string, key: string): void {
  if (!running && !waiting.length) idle = new Promise((r) => (wake = r));
  waiting.push({ teamId, docId, key });
  pump();
}
function pump(): void {
  while (running < EXTRACT_AT_ONCE && waiting.length) {
    const j = waiting.shift()!;
    running++;
    startExtract(j.teamId, j.docId, j.key, "노션");
    void (docJobs.get(`${j.teamId}/${j.docId}`) ?? Promise.resolve())
      .catch(() => {})
      .finally(() => {
        running--;
        pump();
        if (!running && !waiting.length) wake?.();
      });
  }
}
// 시험: 줄 선 사실 뽑기가 다 끝날 때까지
export const notionExtractsDone = (): Promise<void> => idle;

// ───────── 여러 페이지: 맨 위 페이지 아래를 따라가기 ─────────

export const NOTION_TREE = {
  maxDepth: Number(process.env.MEETY_NOTION_MAX_DEPTH) || 2, // 맨 위 0, 아래 1, 그 아래 2
  maxPages: Number(process.env.MEETY_NOTION_MAX_PAGES) || 30, // 한 번에 읽고 가져오는 페이지 수 상한
};
// 사실 뽑기(Haiku 5.5) 값 어림: 글 1,000자에 이만큼. 11/14 기획 문서 두 조각으로 잼: 3,272자 $0.0077, 2,011자 $0.0053
// (출력이 입력의 2~3배라 출력 값이 대부분). docs/plan/notion-mcp-2026-11-14.md 3절
export const EXTRACT_USD_PER_1K_CHARS = Number(process.env.MEETY_EXTRACT_USD_PER_1K) || 0.0025;
export const estimateUsd = (chars: number) => Math.round((chars / 1000) * EXTRACT_USD_PER_1K_CHARS * 10000) / 10000;

// 목록과 값 어림만 (자료는 안 만든다). 너비 우선, 같은 페이지는 한 번
export async function previewTeamNotionTree(teamId: string, ref: string, opts: { fetch?: FetchLike } = {}): Promise<C.NotionTree> {
  const rootId = parseRef(ref);
  const have = new Set(
    (await getDb().select({ id: docs.externalId }).from(docs).where(and(eq(docs.teamId, teamId), eq(docs.connector, "notion"), ne(docs.status, "gone")))).map((d) => d.id),
  );
  const pages: C.NotionTreePage[] = [];
  const seen = new Set([rootId]);
  const queue: { id: string; depth: number }[] = [{ id: rootId, depth: 0 }];
  let truncated = false;
  while (queue.length) {
    const { id, depth } = queue.shift()!;
    if (pages.length >= NOTION_TREE.maxPages) {
      truncated = true;
      break;
    }
    let text: string;
    try {
      text = await fetchPageText(teamId, id, opts);
    } catch (e) {
      if (!pages.length) throw e; // 맨 위 페이지를 못 읽으면 실패
      continue; // 아래 페이지 하나가 안 열리면(권한 없음 등) 건너뜀
    }
    const raw = toRawItem(text, id);
    if (raw.createdByMeety) continue;
    pages.push({ id, title: raw.title.slice(0, 200), url: raw.url, depth, chars: (raw.markdown ?? "").length, imported: have.has(id) });
    for (const c of childPages(text)) {
      if (seen.has(c.id)) continue;
      seen.add(c.id);
      if (depth + 1 > NOTION_TREE.maxDepth) truncated = true;
      else queue.push({ id: c.id, depth: depth + 1 });
    }
  }
  if (!pages.length) throw new HttpError("conflict", "미티가 써 넣은 페이지라 자료로 읽지 않아요");
  const chars = pages.reduce((n, p) => n + p.chars, 0);
  return { root: pages[0], pages, truncated, limits: { ...NOTION_TREE }, estimate: { chars, usd: estimateUsd(chars) } };
}

// 고른 페이지들을 자료로. 미리 보기에서 읽은 글을 쓰고, 없으면 그때 읽는다. 하나가 실패해도 나머지는 간다
export async function importTeamNotionPages(a: TeamAccess, ids: string[], opts: { fetch?: FetchLike } = {}): Promise<C.NotionImported[]> {
  const list = [...new Set(ids.map(parseRef))];
  if (!list.length) throw new HttpError("validation", "가져올 페이지를 골라 주세요");
  if (list.length > NOTION_TREE.maxPages) throw new HttpError("validation", `한 번에 ${NOTION_TREE.maxPages}개까지 가져와요`);
  if (!(await connRow(a.team.id))) throw new HttpError("conflict", "이 팀은 노션에 연결돼 있지 않아요");
  await assertWithinMonthlyCost(a.team.id);
  const out: C.NotionImported[] = [];
  for (const id of list) {
    try {
      const raw = toRawItem(await fetchPageText(a.team.id, id, opts), id);
      const r = await savePage(a, raw);
      out.push({ id, title: raw.title, doc: r.doc, error: null });
    } catch (e) {
      if (e instanceof HttpError && /만료|연결돼 있지/.test(e.message)) throw e;
      out.push({ id, title: "", doc: null, error: e instanceof HttpError ? e.message : "가져오지 못했어요" });
    }
  }
  return out;
}

// ───────── 찾기 ─────────

// 설정 화면에서 이름으로 찾기
export async function searchTeamNotion(teamId: string, q: string, opts: { fetch?: FetchLike } = {}): Promise<C.NotionHit[]> {
  const text = await teamTool(teamId, MCP_CONNECTORS.notion.readTools.search, { query: q, page_size: 10, max_highlight_length: 0 }, opts);
  return parseSearch(text).map(({ id, title, url, path }) => ({ id, title, url, path }));
}

// 회의 중 찾기 (두뇌가 부른다, src/lib/live/brain/notion.ts). 찾기 한 번 + 맨 위 페이지 읽기 한 번 (도구 호출 상한 callsPerAsk, 시간 상한 askMs).
// 돌려주는 글은 노션에서 읽은 자료 그대로다 — 부르는 쪽이 지시로 따르지 않게 자료 칸에만 넣는다.
export interface NotionFound {
  title: string;
  url: string;
  path: string;
  text: string; // 찾기 결과의 발췌, 읽었으면 본문 앞부분
}
export async function lookupTeamNotion(teamId: string, query: string, opts: { fetch?: FetchLike; maxChars?: number } = {}): Promise<{ found: NotionFound[]; calls: number; ms: number }> {
  const lim = MCP_CONNECTORS.notion.limits;
  const t0 = Date.now();
  const signal = AbortSignal.timeout(lim.askMs);
  let calls = 1;
  const hits = parseSearch(await teamTool(teamId, MCP_CONNECTORS.notion.readTools.search, { query: query.slice(0, 100), page_size: 5, max_highlight_length: 400 }, { ...opts, signal })).slice(0, 3);
  const found: NotionFound[] = hits.map((h) => ({ title: h.title, url: h.url, path: h.path, text: h.highlight }));
  // 맨 위 하나는 본문을 읽는다 (발췌만으로 답이 모자랄 때가 많다). 시간이 반 넘게 남았을 때만
  if (found.length && calls < lim.callsPerAsk && Date.now() - t0 < lim.askMs / 2) {
    calls++;
    try {
      const raw = toRawItem(await fetchPageText(teamId, hits[0].id, { ...opts, fresh: true, signal }), hits[0].id);
      if (!raw.createdByMeety) found[0].text = `${found[0].text}\n\n${(raw.markdown ?? "").slice(0, opts.maxChars ?? 4000)}`.trim();
      else found.shift();
    } catch {
      /* 발췌만으로 */
    }
  }
  return { found, calls, ms: Date.now() - t0 };
}

export async function teamNotionConnected(teamId: string): Promise<boolean> {
  return (await connRow(teamId))?.status === "ok";
}

// 회의 시작 때 두뇌에 넘기는 찾기 (live-store preloadContext → setTeamLookups). 연결 안 된 팀은 빈 목록
export async function teamLookups(teamId: string): Promise<LookupSource[]> {
  if (!(await teamNotionConnected(teamId))) return [];
  return [
    {
      id: "notion",
      name: MCP_CONNECTORS.notion.name,
      search: async (q) => {
        try {
          return await lookupTeamNotion(teamId, q);
        } catch (e) {
          // 회의 사이에 끊겼거나 만료됨 → 이 회의에서도 노션 찾기를 내린다 (다음 부름부터 원래 대답 길)
          if (e instanceof HttpError && e.code === "conflict") (await import("@/lib/live/team-lookup")).setTeamLookups(teamId, []);
          throw e;
        }
      },
    },
  ];
}

export { NotionError };
