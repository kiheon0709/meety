// 노션 여러 페이지와 찾기 (Postgres 판, 11/14): 진짜 노션 응답 꼴의 가짜 서버로
// 연결 → 이름으로 찾기 → 맨 위 페이지 아래 목록(깊이·개수 한도, 값 어림) → 고른 것 가져오기 → 사실 → 회의 중 찾기 → 전부 지우기에 토큰도.
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { approve, fakeNotion, type FakePage } from "../integrations/fake-notion";
import { call, pgReady, resetDb, signUp } from "./pg";

process.env.MEETY_UPLOAD_DIR = path.join(os.tmpdir(), `meety-notion-tree-pg-${process.pid}`);
process.env.MEETY_TOKEN_KEY = crypto.randomBytes(32).toString("hex");

const id = (n: number) => n.toString(16).padStart(32, "a");
// 맨 위(1) → 기획(2), 회의(3) → 회의 아래 11/13(4) → 그 아래 메모(5, 3단계라 한도 밖)
const PAGES: Record<string, FakePage> = {
  [id(1)]: { title: "팀 위키", body: "우리 팀 위키다.", children: [id(2), id(3)] },
  [id(2)]: { title: "기획", body: "입구는 웹으로 간다.\n예산은 30만 원이다.", children: [id(3)] },
  [id(3)]: { title: "회의 기록", body: "회의는 매주 화요일이다.", children: [id(4)] },
  [id(4)]: { title: "11/13 회의", body: "발표자는 준영이다.", children: [id(5)] },
  [id(5)]: { title: "메모", body: "너무 깊은 페이지다." },
};

const R = {
  connect: () => import("@/app/api/v1/teams/[teamId]/integrations/notion/connect/route"),
  callback: () => import("@/app/api/integrations/notion/callback/route"),
  search: () => import("@/app/api/v1/teams/[teamId]/integrations/notion/search/route"),
  tree: () => import("@/app/api/v1/teams/[teamId]/integrations/notion/tree/route"),
  many: () => import("@/app/api/v1/teams/[teamId]/integrations/notion/import-many/route"),
  status: () => import("@/app/api/v1/teams/[teamId]/integrations/notion/route"),
};

describe.skipIf(!pgReady)("노션 여러 페이지와 찾기 (Postgres 판)", () => {
  const saved = { store: process.env.MEETY_STORE, cid: process.env.NOTION_MCP_CLIENT_ID };
  const fake = fakeNotion({ pages: PAGES });
  let owner = "";
  let outsider = "";
  let teamId = "";

  beforeAll(async () => {
    await resetDb();
    process.env.MEETY_STORE = "postgres";
    process.env.NOTION_MCP_CLIENT_ID = "cid-test";
    vi.spyOn(globalThis, "fetch").mockImplementation((url, init) => fake.fetch(String(url), init ?? {}));
    const { setDocExtractor } = await import("@/server/docs");
    setDocExtractor(async ({ chunks }) => ({
      facts: chunks.flatMap((c, i) =>
        c.text
          .split("\n")
          .map((l) => l.replace(/^[#\s]+/, "").trim())
          .filter((l) => l.endsWith("다."))
          .map((l) => ({ chunk: i, kind: "plan" as const, text: l, quote: l, keys: [] })),
      ),
      usage: { model: "fake", input_tokens: 0, output_tokens: 0, cost_usd: 0, ms: 0, calls: 1 },
    }));
    owner = (await signUp("tree-owner@example.com", "기헌")).cookie;
    teamId = (await call((await import("@/app/api/v1/teams/route")).POST, { cookie: owner, body: { name: "노션팀" } })).json.id;
    outsider = (await signUp("tree-out@example.com", "남")).cookie;
    const res = await (await R.connect()).GET(new Request("http://localhost:3205/x", { headers: new Headers({ cookie: owner }) }), { params: Promise.resolve({ teamId }) });
    const ap = approve(fake, res.headers.get("location")!);
    await (await R.callback()).GET(new Request(`http://localhost:3205/api/integrations/notion/callback?code=${ap.code}&state=${ap.state}&iss=${encodeURIComponent("https://mcp.notion.com")}`));
  });
  afterAll(async () => {
    vi.restoreAllMocks();
    process.env.MEETY_STORE = saved.store;
    process.env.NOTION_MCP_CLIENT_ID = saved.cid;
    (await import("@/server/docs")).setDocExtractor(undefined);
    await (await import("@/server/db")).closeDb();
  });

  it("이름으로 찾기: 노션 찾기 도구로, 주소는 꼬리를 뗀 꼴 · 다른 팀 사람은 404 · 빈 말은 400", async () => {
    const r = await call((await R.search()).GET, { cookie: owner, params: { teamId }, path: "/x?q=" + encodeURIComponent("예산") });
    expect(r.status).toBe(200);
    expect(r.json.items).toEqual([{ id: id(2), title: "기획", url: `https://app.notion.com/p/${id(2)}`, path: "팀 위키" }]);
    expect(fake.tools.at(-1)).toEqual({ name: "notion-search", args: { query: "예산", page_size: 10, max_highlight_length: 0 } });
    expect((await call((await R.search()).GET, { cookie: outsider, params: { teamId }, path: "/x?q=a" })).status).toBe(404);
    expect((await call((await R.search()).GET, { cookie: owner, params: { teamId }, path: "/x?q=" })).status).toBe(400);
  });

  it("아래 페이지 목록: 2단계 아래까지, 같은 페이지는 한 번, 한도에 걸리면 truncated, 값 어림 · 자료는 아직 안 생김", async () => {
    const r = await call((await R.tree()).POST, { cookie: owner, params: { teamId }, body: { page: `https://app.notion.com/p/${id(1)}?pvs=204` } });
    expect(r.status).toBe(200);
    expect(r.json.pages.map((p: { title: string; depth: number }) => `${p.depth}:${p.title}`)).toEqual(["0:팀 위키", "1:기획", "1:회의 기록", "2:11/13 회의"]);
    expect(r.json.truncated).toBe(true); // 메모(3단계)는 안 읽음
    expect(r.json.limits).toEqual({ maxDepth: 2, maxPages: 30 });
    expect(r.json.estimate.chars).toBe(r.json.pages.reduce((n: number, p: { chars: number }) => n + p.chars, 0));
    expect(r.json.estimate.usd).toBeGreaterThanOrEqual(0);
    expect(fake.tools.filter((t) => t.name === "notion-fetch").map((t) => t.args.id)).not.toContain(id(5));
    const docs = await call((await import("@/app/api/v1/teams/[teamId]/docs/route")).GET, { cookie: owner, params: { teamId } });
    expect(docs.json.items).toEqual([]);
  });

  it("고른 것 가져오기: 미리 보기에서 읽은 글을 써서 노션을 다시 안 부르고, 사실이 doc_facts에 · 다시 보면 '가져옴'", async () => {
    const before = fake.tools.length;
    const r = await call((await R.many()).POST, { cookie: owner, params: { teamId }, body: { pages: [id(1), id(2), "엉뚱한 주소"] } });
    expect(r.status).toBe(400); // 주소가 아닌 것이 섞이면 통째로 거절
    const ok = await call((await R.many()).POST, { cookie: owner, params: { teamId }, body: { pages: [id(1), id(2)] } });
    expect(ok.status).toBe(200);
    expect(ok.json.items.map((x: { title: string; error: string | null }) => [x.title, x.error])).toEqual([
      ["팀 위키", null],
      ["기획", null],
    ]);
    expect(fake.tools.length).toBe(before); // 미리 읽은 것
    await (await import("@/server/notion")).notionExtractsDone();
    const { getDb, schema } = await import("@/server/db");
    const facts = await getDb().select({ text: schema.docFacts.text }).from(schema.docFacts);
    expect(facts.map((f) => f.text).sort()).toEqual(["예산은 30만 원이다.", "우리 팀 위키다.", "입구는 웹으로 간다."]);
    const st = await call((await R.status()).GET, { cookie: owner, params: { teamId } });
    expect(st.json.pages.map((d: { externalUrl: string }) => d.externalUrl).sort()).toEqual([`https://app.notion.com/p/${id(1)}`, `https://app.notion.com/p/${id(2)}`]);
    const t2 = await call((await R.tree()).POST, { cookie: owner, params: { teamId }, body: { page: id(1) } });
    expect(t2.json.pages.filter((p: { imported: boolean }) => p.imported).map((p: { title: string }) => p.title)).toEqual(["팀 위키", "기획"]);
    // 두뇌가 회의 시작 때 읽는 팀 자료에 들어 있다
    const { loadTeamDocs } = await import("@/server/brain-data");
    expect((await loadTeamDocs(teamId)).flatMap((d) => d.facts.map((f) => f.text))).toContain("예산은 30만 원이다.");
  });

  it("한 번에 상한보다 많이는 못 가져온다", async () => {
    const r = await call((await R.many()).POST, { cookie: owner, params: { teamId }, body: { pages: Array.from({ length: 31 }, (_, i) => id(100 + i)) } });
    expect(r.status).toBe(400);
  });

  it("회의 중 찾기: 찾기 1번 + 맨 위 페이지 읽기 1번(상한 3), 노션 글을 자료로 돌려줌 · 회의 시작 때 두뇌에 찾기가 놓인다", async () => {
    const { lookupTeamNotion } = await import("@/server/notion");
    const before = fake.tools.length;
    const r = await lookupTeamNotion(teamId, "예산");
    expect(r.calls).toBe(2);
    expect(fake.tools.slice(before).map((t) => t.name)).toEqual(["notion-search", "notion-fetch"]);
    expect(r.found[0]).toMatchObject({ title: "기획", url: `https://app.notion.com/p/${id(2)}` });
    expect(r.found[0].text).toContain("예산은 30만 원이다.");
    const { preloadContext } = await import("@/server/live-store");
    await preloadContext(teamId);
    const { teamLookup } = await import("@/lib/live/team-lookup");
    expect(teamLookup(teamId, "notion")?.name).toBe("노션");
  });

  it("전부 지우기: 노션에서 가져온 페이지, 사실, 노션 토큰까지 지운다 · 회의 시작 때 찾기도 안 놓인다", async () => {
    const r = await call((await import("@/app/api/v1/teams/[teamId]/data/route")).DELETE, { method: "DELETE", cookie: owner, params: { teamId }, body: { confirm: true } });
    expect(r.status).toBe(204);
    const { getDb, schema } = await import("@/server/db");
    expect(await getDb().select().from(schema.connections)).toEqual([]);
    expect(await getDb().select().from(schema.docs)).toEqual([]);
    expect(await getDb().select().from(schema.docFacts)).toEqual([]);
    const { preloadContext } = await import("@/server/live-store");
    await preloadContext(teamId);
    const { teamLookup } = await import("@/lib/live/team-lookup");
    expect(teamLookup(teamId, "notion")).toBeUndefined();
  });
});
