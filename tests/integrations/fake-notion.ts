// 시험용 가짜 노션: 원격 MCP 서버 + 그 OAuth 인가 서버 + REST API (fetch 자리에 끼운다). 진짜 네트워크는 안 쓴다.
import crypto from "node:crypto";

export const PAGE_ID = "0123456789abcdef0123456789abcdef";
export const PAGE_URL = `https://www.notion.so/team/갈피-기획-${PAGE_ID}`;

// 진짜 노션 MCP 응답 꼴 (11/14 확인한 모양을 본뜸, 내용은 지어낸 것)
export interface FakePage {
  title: string;
  body: string; // 본문 마크다운
  children?: string[]; // 아래 페이지 id
  edited?: string;
}
export function realFetchText(id: string, p: FakePage, pages: Record<string, FakePage> = {}): string {
  const url = `https://app.notion.com/p/${id}`;
  const kids = (p.children ?? []).map((c) => `<page url="https://app.notion.com/p/${c}">\n${pages[c]?.title ?? "제목 없음"}\n</page>`).join("\n\n");
  const text = `Here is the result of "fetch" for the Page with URL ${url} as of 2026-11-14T00:00:00.000Z:\n<page url="${url}">\n<ancestor-path></ancestor-path>\n<properties>\n${JSON.stringify({ title: p.title })}\n</properties>\n<content>\n${p.body}${kids ? `\n\n${kids}` : ""}\n</content>\n</page>`;
  return JSON.stringify({ metadata: { type: "page" }, title: p.title, url: `${url}?pvs=204`, text, cover: null, full_width: false, page_last_edited_at: p.edited ?? "2026-11-13T09:00:00.000Z" });
}

export interface FakeOpts {
  pages?: Record<string, FakePage>; // 있으면 notion-fetch가 진짜 꼴(JSON)로 이 페이지들을 준다. notion-search도 여기서 찾는다
  pageText?: string;
  asMeta?: Record<string, unknown>;
  prm?: Record<string, unknown>;
  mcpStatus?: number;
  redirectOn?: string;
}

export function fakeNotion(o: FakeOpts = {}) {
  const calls: { method: string; url: string; headers: Record<string, string>; body: string }[] = [];
  const tools: { name: string; args: Record<string, unknown> }[] = [];
  const challenges = new Map<string, string>(); // code → challenge (시험이 code를 정함)
  let tokenN = 0;
  let refreshes = 0;
  const usedRefresh = new Set<string>();
  const pages = new Map<string, { id: string; props: Record<string, unknown> }>();
  const discord = new Map<string, unknown>();
  const json = (b: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json", ...headers } });

  const fetch = async (url: string, init: RequestInit = {}): Promise<Response> => {
    const headers = Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
    const body = typeof init.body === "string" ? init.body : init.body instanceof URLSearchParams ? init.body.toString() : "";
    const method = init.method ?? "GET";
    calls.push({ method, url, headers, body });
    const u = new URL(url);
    if (o.redirectOn && url.startsWith(o.redirectOn)) return new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest" } });

    if (u.pathname === "/.well-known/oauth-protected-resource") return json(o.prm ?? { resource: "https://mcp.notion.com/mcp", authorization_servers: ["https://mcp.notion.com"] });
    if (u.pathname === "/.well-known/oauth-authorization-server")
      return json(
        o.asMeta ?? {
          issuer: "https://mcp.notion.com",
          authorization_endpoint: "https://mcp.notion.com/authorize",
          token_endpoint: "https://mcp.notion.com/token",
          registration_endpoint: "https://mcp.notion.com/register",
          code_challenge_methods_supported: ["S256"],
          authorization_response_iss_parameter_supported: true,
        },
      );
    if (u.hostname === "mcp.notion.com" && u.pathname === "/token") {
      const f = new URLSearchParams(body);
      if (f.get("grant_type") === "authorization_code") {
        const ch = challenges.get(f.get("code") ?? "");
        const got = crypto.createHash("sha256").update(f.get("code_verifier") ?? "").digest("base64url");
        if (!ch || ch !== got || !f.get("resource")) return json({ error: "invalid_grant" }, 400);
      } else if (f.get("grant_type") === "refresh_token") {
        // 진짜 노션처럼: refresh 토큰은 한 번만 (다시 쓰면 거절)
        const rt = f.get("refresh_token") ?? "";
        if (usedRefresh.has(rt)) return json({ error: "invalid_grant" }, 400);
        usedRefresh.add(rt);
        refreshes++;
      } else return json({ error: "unsupported" }, 400);
      tokenN++;
      return json({ access_token: `at-${tokenN}`, refresh_token: `rt-${tokenN}`, expires_in: 3600, token_type: "bearer", scope: "read" });
    }
    if (u.hostname === "mcp.notion.com" && u.pathname === "/mcp") {
      if (o.mcpStatus) return new Response("", { status: o.mcpStatus });
      if (!headers.authorization?.startsWith("Bearer at-")) return new Response("", { status: 401 });
      const m = JSON.parse(body) as { id?: number; method: string; params?: { name?: string; arguments?: { id?: string } } };
      if (m.method === "initialize") return json({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "fake" } } }, 200, { "mcp-session-id": "sess-1" });
      if (m.method === "notifications/initialized") return new Response(null, { status: 202 });
      const sse = (result: unknown) => new Response(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: m.id, result })}\n\n`, { status: 200, headers: { "content-type": "text/event-stream" } });
      if (m.method === "tools/call") tools.push({ name: m.params?.name ?? "", args: (m.params?.arguments ?? {}) as Record<string, unknown> });
      if (o.pages && m.method === "tools/call" && m.params?.name === "notion-fetch") {
        const id = String(m.params.arguments?.id ?? "").replace(/-/g, "").match(/[0-9a-f]{32}/)?.[0] ?? "";
        const p = o.pages[id];
        if (!p) return sse({ content: [{ type: "text", text: "Could not find page" }], isError: true });
        return sse({ content: [{ type: "text", text: realFetchText(id, p, o.pages) }] });
      }
      if (o.pages && m.method === "tools/call" && m.params?.name === "notion-search") {
        const q = String((m.params.arguments as { query?: string })?.query ?? "");
        const words = q.split(/\s+/).filter(Boolean);
        const results = Object.entries(o.pages)
          .filter(([, p]) => words.some((w) => `${p.title} ${p.body}`.includes(w)))
          .map(([id, p]) => ({ id: `${id.slice(0, 8)}-${id.slice(8, 12)}-${id.slice(12, 16)}-${id.slice(16, 20)}-${id.slice(20)}`, title: p.title, url: `https://app.notion.com/p/${id}?pvs=204`, type: "page", highlight: `**${words[0]}** ${p.body.slice(0, 80)}`, timestamp: "2026-11-13T09:00:00.000Z", path: "팀 위키" }));
        return sse({ content: [{ type: "text", text: JSON.stringify({ results, type: "workspace_search" }) }] });
      }
      if (m.method === "tools/call" && m.params?.name === "notion-fetch") {
        const text = o.pageText ?? `<page url="https://www.notion.so/${PAGE_ID}"><properties>{"title":"갈피 기획"}</properties><content># 갈피 기획\n\n입구는 웹으로 간다.\n디스코드 봇은 2단계로 한다.\n</content></page>`;
        const msg = { jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text }] } };
        return new Response(`event: message\ndata: ${JSON.stringify(msg)}\n\n`, { status: 200, headers: { "content-type": "text/event-stream" } });
      }
      return json({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "no" } });
    }
    // ── REST (되돌려 쓰기) ──
    if (u.hostname === "api.notion.com" && /\/v1\/data_sources\/[^/]+\/query$/.test(u.pathname)) {
      const want = (JSON.parse(body) as { filter: { rich_text: { equals: string } } }).filter.rich_text.equals;
      const hit = [...pages.values()].filter((p) => JSON.stringify(p.props).includes(`"content":"${want}"`));
      return json({ results: hit.map((p) => ({ id: p.id, url: `https://www.notion.so/${p.id}` })) });
    }
    if (u.hostname === "api.notion.com" && u.pathname === "/v1/pages" && method === "POST") {
      const id = crypto.randomUUID().replace(/-/g, "");
      pages.set(id, { id, props: (JSON.parse(body) as { properties: Record<string, unknown> }).properties });
      return json({ id, url: `https://www.notion.so/${id}` });
    }
    if (u.hostname === "api.notion.com" && u.pathname.startsWith("/v1/pages/") && method === "PATCH") {
      const id = u.pathname.split("/").pop()!;
      const p = pages.get(id);
      if (!p) return json({ object: "error" }, 404);
      p.props = { ...p.props, ...(JSON.parse(body) as { properties: Record<string, unknown> }).properties };
      return json({ id, url: `https://www.notion.so/${id}` });
    }
    // ── 디스코드 웹훅 ──
    if (u.hostname === "discord.com" && u.pathname.startsWith("/api/webhooks/")) {
      if (method === "POST") {
        const id = String(discord.size + 1000);
        discord.set(id, JSON.parse(body));
        return json({ id, channel_id: "c1" });
      }
      if (method === "PATCH") {
        const id = u.pathname.split("/").pop()!;
        if (!discord.has(id)) return json({ message: "Unknown Message" }, 404);
        discord.set(id, JSON.parse(body));
        return json({ id });
      }
    }
    return json({ error: "fake: 모르는 주소" }, 404);
  };

  return { fetch, calls, tools, challenges, pages, discord, refreshes: () => refreshes };
}

// 인가 URL에서 state·challenge를 꺼내 가짜 서버에 "사람이 허락했다"를 흉내
export function approve(fake: ReturnType<typeof fakeNotion>, authUrl: string, code = "code-1") {
  const u = new URL(authUrl);
  fake.challenges.set(code, u.searchParams.get("code_challenge")!);
  return { state: u.searchParams.get("state")!, code, url: u };
}
