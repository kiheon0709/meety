// 노션 연결은 팀마다 (11/14 기헌 "유저들이 노션과 미티를 연결시킬 수 있게"):
// 미티 등록(NOTION_MCP_CLIENT_ID)은 서비스에 하나, 토큰과 가져온 자료는 팀마다. 팀 A의 노션을 팀 B가 못 읽고,
// 연결한 사람이 나가면 토큰이 지워지고, 노션이 허락을 거두면 "다시 연결"로, 노션 호출 한도는 팀마다.
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { approve, fakeNotion, type FakeOpts, type FakePage } from "../integrations/fake-notion";
import { call, pgReady, resetDb, signUp } from "./pg";

process.env.MEETY_UPLOAD_DIR = path.join(os.tmpdir(), `meety-notion-teams-pg-${process.pid}`);
process.env.MEETY_TOKEN_KEY = crypto.randomBytes(32).toString("hex");

const id = (n: number) => n.toString(16).padStart(32, "b");
const PAGES: Record<string, FakePage> = {
  [id(1)]: { title: "A팀 기획", body: "A팀 예산은 30만 원이다." },
  [id(2)]: { title: "B팀 기획", body: "B팀 예산은 50만 원이다." },
};

const R = {
  connect: () => import("@/app/api/v1/teams/[teamId]/integrations/notion/connect/route"),
  callback: () => import("@/app/api/integrations/notion/callback/route"),
  search: () => import("@/app/api/v1/teams/[teamId]/integrations/notion/search/route"),
  tree: () => import("@/app/api/v1/teams/[teamId]/integrations/notion/tree/route"),
  many: () => import("@/app/api/v1/teams/[teamId]/integrations/notion/import-many/route"),
  status: () => import("@/app/api/v1/teams/[teamId]/integrations/notion/route"),
  member: () => import("@/app/api/v1/teams/[teamId]/members/[memberId]/route"),
};

describe.skipIf(!pgReady)("노션 연결은 팀마다 (Postgres 판)", () => {
  const saved = { store: process.env.MEETY_STORE, cid: process.env.NOTION_MCP_CLIENT_ID };
  const opts: FakeOpts = { pages: PAGES };
  const fake = fakeNotion(opts);
  const auth = () => fake.calls.filter((c) => c.url === "https://mcp.notion.com/mcp").at(-1)?.headers.authorization;
  const a = { cookie: "", team: "" };
  const b = { cookie: "", team: "" };
  let aToken = "";

  const connectAs = async (cookie: string, teamId: string, code: string) => {
    const res = await (await R.connect()).GET(new Request("http://localhost:3205/x", { headers: new Headers({ cookie }) }), { params: Promise.resolve({ teamId }) });
    expect(res.status).toBe(307);
    const ap = approve(fake, res.headers.get("location")!, code);
    const cb = await (await R.callback()).GET(new Request(`http://localhost:3205/api/integrations/notion/callback?code=${ap.code}&state=${ap.state}&iss=${encodeURIComponent("https://mcp.notion.com")}`));
    expect(cb.headers.get("location")).toMatch(new RegExp(`/t/${teamId}/settings/integrations\\?notion=ok$`));
  };

  beforeAll(async () => {
    await resetDb();
    process.env.MEETY_STORE = "postgres";
    process.env.NOTION_MCP_CLIENT_ID = "cid-service"; // 서비스에 하나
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
    const teams = (await import("@/app/api/v1/teams/route")).POST;
    a.cookie = (await signUp("team-a@example.com", "가")).cookie;
    a.team = (await call(teams, { cookie: a.cookie, body: { name: "A팀" } })).json.id;
    b.cookie = (await signUp("team-b@example.com", "나")).cookie;
    b.team = (await call(teams, { cookie: b.cookie, body: { name: "B팀" } })).json.id;
  });
  afterAll(async () => {
    vi.restoreAllMocks();
    process.env.MEETY_STORE = saved.store;
    process.env.NOTION_MCP_CLIENT_ID = saved.cid;
    (await import("@/server/docs")).setDocExtractor(undefined);
    await (await import("@/server/db")).closeDb();
  });

  it("두 팀이 각자 자기 노션을 연결한다: 같은 앱 키, 팀마다 다른 토큰(암호화, 팀 id에 묶임)", async () => {
    await connectAs(a.cookie, a.team, "code-a");
    await connectAs(b.cookie, b.team, "code-b");
    const { getDb, schema } = await import("@/server/db");
    const rows = await getDb().select().from(schema.connections);
    expect(rows.map((r) => r.teamId).sort()).toEqual([a.team, b.team].sort());
    expect(new Set(rows.map((r) => r.tokenEnc)).size).toBe(2);
    for (const r of rows) expect(r.tokenEnc).not.toMatch(/at-\d/);
    // 한 팀의 암호문을 다른 팀 자리로 옮기면 못 연다 (팀 id가 묶여 있다)
    const { open } = await import("@/lib/integrations/crypto");
    const ra = rows.find((r) => r.teamId === a.team)!;
    expect(() => open(ra.tokenEnc!, `${b.team}:notion`)).toThrow();
    aToken = (JSON.parse(open(ra.tokenEnc!, `${a.team}:notion`)) as { access_token: string }).access_token;
  });

  it("팀 A의 노션은 팀 A의 토큰으로만 불린다 · 팀 B 사람은 A의 찾기·목록·가져오기·상태를 못 본다", async () => {
    await call((await R.search()).GET, { cookie: a.cookie, params: { teamId: a.team }, path: "/x?q=예산" });
    expect(auth()).toBe(`Bearer ${aToken}`);
    await call((await R.search()).GET, { cookie: b.cookie, params: { teamId: b.team }, path: "/x?q=예산" });
    expect(auth()).not.toBe(`Bearer ${aToken}`);
    for (const r of [
      await call((await R.search()).GET, { cookie: b.cookie, params: { teamId: a.team }, path: "/x?q=예산" }),
      await call((await R.tree()).POST, { cookie: b.cookie, params: { teamId: a.team }, body: { page: id(1) } }),
      await call((await R.many()).POST, { cookie: b.cookie, params: { teamId: a.team }, body: { pages: [id(1)] } }),
      await call((await R.status()).GET, { cookie: b.cookie, params: { teamId: a.team } }),
    ])
      expect(r.status).toBe(404);
  });

  it("팀 A가 가져온 페이지와 사실은 팀 A에만: B의 자료 목록, 회의 자료, 회의 중 찾기에 안 나온다", async () => {
    await call((await R.tree()).POST, { cookie: a.cookie, params: { teamId: a.team }, body: { page: id(1) } });
    expect((await call((await R.many()).POST, { cookie: a.cookie, params: { teamId: a.team }, body: { pages: [id(1)] } })).status).toBe(200);
    await (await import("@/server/notion")).notionExtractsDone();
    const docs = (await import("@/app/api/v1/teams/[teamId]/docs/route")).GET;
    expect((await call(docs, { cookie: a.cookie, params: { teamId: a.team } })).json.items.map((d: { title: string }) => d.title)).toEqual(["A팀 기획"]);
    expect((await call(docs, { cookie: b.cookie, params: { teamId: b.team } })).json.items).toEqual([]);
    const { loadTeamDocs } = await import("@/server/brain-data");
    expect((await loadTeamDocs(b.team)).flatMap((d) => d.facts)).toEqual([]);
    const { preloadContext } = await import("@/server/live-store");
    const { teamLookup } = await import("@/lib/live/team-lookup");
    await preloadContext(a.team);
    await preloadContext(b.team);
    await teamLookup(b.team, "notion")!.search("예산");
    expect(auth()).not.toBe(`Bearer ${aToken}`); // B의 회의는 B의 토큰으로
  });

  it("노션 호출 한도는 팀마다: A가 한도를 다 써도 B는 찾을 수 있다", async () => {
    const n = await import("@/server/notion");
    const saved = n.NOTION_CALLS.perMin;
    n.NOTION_CALLS.perMin = 2;
    n.resetNotionCallWindows();
    try {
      for (let i = 0; i < 2; i++) expect((await call((await R.search()).GET, { cookie: a.cookie, params: { teamId: a.team }, path: "/x?q=예산" })).status).toBe(200);
      const over = await call((await R.search()).GET, { cookie: a.cookie, params: { teamId: a.team }, path: "/x?q=예산" });
      expect(over.status).toBe(429);
      expect((await call((await R.search()).GET, { cookie: b.cookie, params: { teamId: b.team }, path: "/x?q=예산" })).status).toBe(200);
    } finally {
      n.NOTION_CALLS.perMin = saved;
      n.resetNotionCallWindows();
    }
  });

  it("토큰이 만료돼 여러 요청이 한꺼번에 와도 새로 받기는 한 번 (노션은 refresh 토큰을 다시 쓰면 허락을 거둔다)", async () => {
    const { getDb, schema } = await import("@/server/db");
    const { open, seal } = await import("@/lib/integrations/crypto");
    const { and, eq } = await import("drizzle-orm");
    const where = and(eq(schema.connections.teamId, b.team), eq(schema.connections.connector, "notion"));
    const [row] = await getDb().select().from(schema.connections).where(where);
    const sec = JSON.parse(open(row.tokenEnc!, `${b.team}:notion`));
    await getDb().update(schema.connections).set({ tokenEnc: seal(JSON.stringify({ ...sec, expires_at: Date.now() - 1000 }), `${b.team}:notion`) }).where(where);
    const before = fake.refreshes();
    const search = (await R.search()).GET;
    const rs = await Promise.all([1, 2, 3].map(() => call(search, { cookie: b.cookie, params: { teamId: b.team }, path: "/x?q=예산" })));
    expect(rs.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(fake.refreshes() - before).toBe(1);
    expect((await call((await R.status()).GET, { cookie: b.cookie, params: { teamId: b.team } })).json.status).toBe("ok");
  });

  it("노션이 허락을 거두면(401) 연결이 '다시 연결 필요'가 되고 화면 문구는 '다시 연결해 주세요'", async () => {
    opts.mcpStatus = 401;
    try {
      const r = await call((await R.search()).GET, { cookie: b.cookie, params: { teamId: b.team }, path: "/x?q=예산" });
      expect(r.status).toBe(409);
      expect(r.json.error.message).toContain("다시 연결해 주세요");
      expect((await call((await R.status()).GET, { cookie: b.cookie, params: { teamId: b.team } })).json).toMatchObject({ connected: false, status: "expired" });
    } finally {
      delete opts.mcpStatus;
    }
    // 팀장이 다시 연결하면 ok
    await connectAs(b.cookie, b.team, "code-b2");
    expect((await call((await R.status()).GET, { cookie: b.cookie, params: { teamId: b.team } })).json).toMatchObject({ connected: true, status: "ok" });
  });

  it("연결한 사람이 팀을 나가면 토큰을 지우고 가져온 페이지는 보관으로, 진행 중인 회의의 찾기도 내린다", async () => {
    // A팀에 새 팀장(다)을 들이고, 다가 다시 연결한 뒤 내보내진다
    const inv = await call((await import("@/app/api/v1/teams/[teamId]/invites/route")).POST, { cookie: a.cookie, params: { teamId: a.team }, body: {} });
    const c = (await signUp("team-a2@example.com", "다")).cookie;
    await call((await import("@/app/api/v1/invites/[token]/accept/route")).POST, { cookie: c, params: { token: inv.json.token }, body: {} });
    const members = await call((await import("@/app/api/v1/teams/[teamId]/members/route")).GET, { cookie: a.cookie, params: { teamId: a.team } });
    const cId = members.json.items.find((m: { name: string }) => m.name === "다").id;
    expect((await call((await R.member()).PATCH, { method: "PATCH", cookie: a.cookie, params: { teamId: a.team, memberId: cId }, body: { role: "owner" } })).status).toBe(200);
    await connectAs(c, a.team, "code-c");
    const { preloadContext } = await import("@/server/live-store");
    const { teamLookup } = await import("@/lib/live/team-lookup");
    await preloadContext(a.team);
    const running = teamLookup(a.team, "notion")!; // 회의 중에 쥔 찾기
    // 연결한 다를 팀장(가)이 내보낸다
    expect((await call((await R.member()).DELETE, { method: "DELETE", cookie: a.cookie, params: { teamId: a.team, memberId: cId } })).status).toBe(204);
    const { getDb, schema } = await import("@/server/db");
    expect((await getDb().select().from(schema.connections)).map((r) => r.teamId)).toEqual([b.team]);
    const docs = await call((await import("@/app/api/v1/teams/[teamId]/docs/route")).GET, { cookie: a.cookie, params: { teamId: a.team } });
    expect(docs.json.items).toEqual([]); // 보관으로
    await expect(running.search("예산")).rejects.toThrow(/연결/);
    expect(teamLookup(a.team, "notion")).toBeUndefined();
    // B팀 연결은 그대로
    expect((await call((await R.status()).GET, { cookie: b.cookie, params: { teamId: b.team } })).json.connected).toBe(true);
  });

  it("연결하지 않은 사람이 나가는 것은 연결을 안 건드린다 · 연결한 사람이 계정을 지워도 끊긴다", async () => {
    const inv = await call((await import("@/app/api/v1/teams/[teamId]/invites/route")).POST, { cookie: b.cookie, params: { teamId: b.team }, body: {} });
    const d = (await signUp("team-b2@example.com", "라")).cookie;
    await call((await import("@/app/api/v1/invites/[token]/accept/route")).POST, { cookie: d, params: { token: inv.json.token }, body: {} });
    const members = await call((await import("@/app/api/v1/teams/[teamId]/members/route")).GET, { cookie: b.cookie, params: { teamId: b.team } });
    const dId = members.json.items.find((m: { name: string }) => m.name === "라").id;
    expect((await call((await R.member()).DELETE, { method: "DELETE", cookie: d, params: { teamId: b.team, memberId: dId } })).status).toBe(204); // 스스로 나감
    expect((await call((await R.status()).GET, { cookie: b.cookie, params: { teamId: b.team } })).json.connected).toBe(true);
    // 라를 다시 들여 팀장으로, 라가 연결, 라가 계정을 지운다
    const inv2 = await call((await import("@/app/api/v1/teams/[teamId]/invites/route")).POST, { cookie: b.cookie, params: { teamId: b.team }, body: {} });
    const e = (await signUp("team-b3@example.com", "마")).cookie;
    await call((await import("@/app/api/v1/invites/[token]/accept/route")).POST, { cookie: e, params: { token: inv2.json.token }, body: {} });
    const ms = await call((await import("@/app/api/v1/teams/[teamId]/members/route")).GET, { cookie: b.cookie, params: { teamId: b.team } });
    const eId = ms.json.items.find((m: { name: string }) => m.name === "마").id;
    await call((await R.member()).PATCH, { method: "PATCH", cookie: b.cookie, params: { teamId: b.team, memberId: eId }, body: { role: "owner" } });
    await connectAs(e, b.team, "code-e");
    const del = await call((await import("@/app/api/v1/me/route")).DELETE, { method: "DELETE", cookie: e, body: { password: "password123", confirmEmail: "team-b3@example.com" } });
    expect(del.status).toBe(200);
    const { getDb, schema } = await import("@/server/db");
    expect(await getDb().select().from(schema.connections)).toEqual([]);
  });
});
