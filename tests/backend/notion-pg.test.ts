// 노션 연결 Postgres 판: 연결(가짜 노션 인가) → 페이지 가져오기 → 사실 → 다시 가져오기 → 권한 → 끊기.
// 진짜 네트워크는 안 쓴다 (fetch 자리에 가짜 노션). 모델도 안 쓴다 (사실 뽑기는 줄마다 하나)
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { approve, fakeNotion, PAGE_ID, PAGE_URL } from "../integrations/fake-notion";
import { call, pgReady, resetDb, signUp } from "./pg";

process.env.MEETY_UPLOAD_DIR = path.join(os.tmpdir(), `meety-notion-pg-${process.pid}`);
process.env.MEETY_TOKEN_KEY = crypto.randomBytes(32).toString("hex");

const PAGE = `<page url="https://www.notion.so/${PAGE_ID}"><properties>{"title":"제출 안내"}</properties><content># 제출 안내\n\n대회 제출일은 11월 2일이다.\n포스터는 A1 세로로 낸다.\n</content></page>`;

const R = {
  status: () => import("@/app/api/v1/teams/[teamId]/integrations/notion/route"),
  connect: () => import("@/app/api/v1/teams/[teamId]/integrations/notion/connect/route"),
  imp: () => import("@/app/api/v1/teams/[teamId]/integrations/notion/import/route"),
  callback: () => import("@/app/api/integrations/notion/callback/route"),
};

describe.skipIf(!pgReady)("노션 연결 (Postgres 판)", () => {
  const saved = { store: process.env.MEETY_STORE, cid: process.env.NOTION_MCP_CLIENT_ID };
  const fake = fakeNotion({ pageText: PAGE });
  let owner = "";
  let member = "";
  let outsider = "";
  let teamId = "";
  let otherTeam = "";
  let docId = "";

  beforeAll(async () => {
    await resetDb();
    process.env.MEETY_STORE = "postgres";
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
    const o = await signUp("notion-owner@example.com", "기헌");
    owner = o.cookie;
    const t = await call((await import("@/app/api/v1/teams/route")).POST, { cookie: owner, body: { name: "노션팀" } });
    teamId = t.json.id;
    const inv = await call((await import("@/app/api/v1/teams/[teamId]/invites/route")).POST, { cookie: owner, params: { teamId }, body: {} });
    member = (await signUp("notion-member@example.com", "준영")).cookie;
    await call((await import("@/app/api/v1/invites/[token]/accept/route")).POST, { cookie: member, params: { token: inv.json.token }, body: {} });
    outsider = (await signUp("notion-out@example.com", "남")).cookie;
    otherTeam = (await call((await import("@/app/api/v1/teams/route")).POST, { cookie: outsider, body: { name: "남의팀" } })).json.id;
  });
  afterAll(async () => {
    vi.restoreAllMocks();
    process.env.MEETY_STORE = saved.store;
    process.env.NOTION_MCP_CLIENT_ID = saved.cid;
    (await import("@/server/docs")).setDocExtractor(undefined);
    await (await import("@/server/db")).closeDb();
  });

  it("연결 전: 상태는 꺼짐, 가져오기는 409, 앱 키가 없으면 준비 중(ready false)이고 연결 시작이 503", async () => {
    process.env.NOTION_MCP_CLIENT_ID = "cid-test";
    expect((await call((await R.status()).GET, { cookie: member, params: { teamId } })).json).toEqual({ ready: true, connected: false, status: null, pages: [] });
    expect((await call((await R.imp()).POST, { cookie: member, params: { teamId }, body: { page: PAGE_URL } })).status).toBe(409);
    expect((await call((await R.connect()).GET, { cookie: member, params: { teamId } })).status).toBe(403); // 연결은 팀장만 (디스코드 연결과 같게)
    delete process.env.NOTION_MCP_CLIENT_ID;
    expect((await call((await R.status()).GET, { cookie: member, params: { teamId } })).json).toEqual({ ready: false, connected: false, status: null, pages: [] });
    const warn = console.warn;
    const logs: string[] = [];
    console.warn = (...a: unknown[]) => void logs.push(a.map(String).join(" "));
    let r: Awaited<ReturnType<typeof call>>;
    try {
      r = await call((await R.connect()).GET, { cookie: owner, params: { teamId } });
    } finally {
      console.warn = warn;
    }
    expect(r.status).toBe(503);
    expect(r.json.error).toEqual({ code: "unavailable", message: "지금은 노션을 연결할 수 없어요" }); // 설정 이름은 화면에 안 나간다
    expect(logs.join("\n")).toContain("NOTION_MCP_CLIENT_ID"); // 로그에만
  });

  it("연결: 인가 화면으로 보내고, 돌아오면 토큰을 암호화해 팀에 둔 뒤 팀 설정 화면으로", async () => {
    process.env.NOTION_MCP_CLIENT_ID = "cid-test";
    const headers = new Headers({ cookie: owner });
    const res = await (await R.connect()).GET(new Request("http://localhost:3205/x", { headers }), { params: Promise.resolve({ teamId }) });
    expect(res.status).toBe(307);
    const ap = approve(fake, res.headers.get("location")!);
    const cb = await (await R.callback()).GET(new Request(`http://localhost:3205/api/integrations/notion/callback?code=${ap.code}&state=${ap.state}&iss=${encodeURIComponent("https://mcp.notion.com")}`));
    expect(cb.headers.get("location")).toMatch(new RegExp(`/t/${teamId}/settings/integrations\\?notion=ok$`));
    // 같은 state는 다시 못 쓴다
    const again = await (await R.callback()).GET(new Request(`http://localhost:3205/api/integrations/notion/callback?code=${ap.code}&state=${ap.state}`));
    expect(again.status).toBe(400);

    const { getDb, schema } = await import("@/server/db");
    const [c] = await getDb().select().from(schema.connections);
    expect(c).toMatchObject({ teamId, connector: "notion", status: "ok" });
    expect(c.tokenEnc).not.toContain("at-"); // 토큰 글자가 그대로 남지 않는다
    expect((await call((await R.status()).GET, { cookie: member, params: { teamId } })).json).toMatchObject({ connected: true, status: "ok" });
  });

  it("가져오기: 202로 자료가 생기고 사실 2개, 같은 페이지는 같은 자료를 다시 읽어 200", async () => {
    const r = await call((await R.imp()).POST, { cookie: member, params: { teamId }, body: { page: PAGE_URL } });
    expect(r.status).toBe(202);
    expect(r.json).toMatchObject({ kind: "page", connector: "notion", title: "제출 안내", status: "processing", externalUrl: `https://www.notion.so/${PAGE_ID}` });
    docId = r.json.id;
    await (await import("@/server/notion")).notionExtractsDone();
    const facts = await call((await import("@/app/api/v1/teams/[teamId]/docs/[docId]/facts/route")).GET, { cookie: member, params: { teamId, docId } });
    expect(facts.json.items.map((f: { text: string }) => f.text)).toEqual(["대회 제출일은 11월 2일이다.", "포스터는 A1 세로로 낸다."]);

    const again = await call((await R.imp()).POST, { cookie: member, params: { teamId }, body: { page: PAGE_ID } });
    expect(again.status).toBe(200);
    expect(again.json.id).toBe(docId);
    await (await import("@/server/notion")).notionExtractsDone();
    const st = await call((await R.status()).GET, { cookie: member, params: { teamId } });
    expect(st.json.pages.map((d: { id: string; status: string }) => [d.id, d.status])).toEqual([[docId, "ready"]]);
    // 회의 준비 자료 목록에도 나온다
    const list = await call((await import("@/app/api/v1/teams/[teamId]/docs/route")).GET, { cookie: member, params: { teamId } });
    expect(list.json.items.map((d: { id: string }) => d.id)).toContain(docId);
  });

  it("노션 주소가 아니면 400, 다른 팀 사람은 404, 연결 안 한 팀은 409", async () => {
    expect((await call((await R.imp()).POST, { cookie: member, params: { teamId }, body: { page: "https://evil.example.com/x" } })).status).toBe(400);
    expect((await call((await R.imp()).POST, { cookie: member, params: { teamId }, body: {} })).status).toBe(400);
    expect((await call((await R.imp()).POST, { cookie: outsider, params: { teamId }, body: { page: PAGE_URL } })).status).toBe(404);
    expect((await call((await R.status()).GET, { cookie: outsider, params: { teamId } })).status).toBe(404);
    expect((await call((await R.imp()).POST, { cookie: outsider, params: { teamId: otherTeam }, body: { page: PAGE_URL } })).status).toBe(409);
  });

  it("끊기는 팀장만: 팀원은 403, 팀장이 끊으면 토큰이 지워지고 가져온 페이지는 보관으로", async () => {
    expect((await call((await R.status()).DELETE, { method: "DELETE", cookie: member, params: { teamId } })).status).toBe(403);
    expect((await call((await R.status()).DELETE, { method: "DELETE", cookie: owner, params: { teamId } })).status).toBe(204);
    expect((await call((await R.status()).GET, { cookie: member, params: { teamId } })).json).toEqual({ ready: true, connected: false, status: null, pages: [] });
    const doc = await call((await import("@/app/api/v1/teams/[teamId]/docs/[docId]/route")).GET, { cookie: member, params: { teamId, docId } });
    expect(doc.json.status).toBe("archived");
    const { getDb, schema } = await import("@/server/db");
    expect(await getDb().select().from(schema.connections)).toEqual([]);
  });
});
