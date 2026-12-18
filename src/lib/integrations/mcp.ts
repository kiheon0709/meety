// 아주 작은 MCP 클라이언트 (Streamable HTTP, JSON-RPC). 읽기 도구 호출만 한다.
// 상태 있는 서버(initialize + Mcp-Session-Id)와 상태 없는 서버(2026-07-28) 둘 다: initialize가 안 되면 건너뛴다.
import crypto from "node:crypto";
import { MCP_CONNECTORS, readToolsOf } from "./connectors";
import { safeFetch, type Connector, type FetchLike } from "./http";

const PROTOCOL = "2025-06-18";
const SESSION_TTL_MS = 5 * 60_000;
const sessions = new Map<string, { headers: Record<string, string>; at: number }>();

export class McpAuthError extends Error {}
export class McpError extends Error {}

type Msg = { jsonrpc: "2.0"; id?: number; result?: Record<string, unknown>; error?: { code: number; message: string } };

async function parse(r: Response, id: number): Promise<Msg | null> {
  const type = r.headers.get("content-type") ?? "";
  const text = await r.text();
  if (!text.trim()) return null;
  if (type.includes("text/event-stream")) {
    for (const line of text.split("\n")) {
      if (!line.startsWith("data:")) continue;
      try {
        const m = JSON.parse(line.slice(5).trim()) as Msg;
        if (m.id === id) return m;
      } catch {
        /* 다른 이벤트 */
      }
    }
    return null;
  }
  return JSON.parse(text) as Msg;
}

// 읽기 도구만 부를 수 있다 (security.md ⑫ "도구 설명은 믿지 않음"). 목록은 connectors.ts 한 곳
export const READ_TOOLS: Record<Connector, readonly string[]> = {
  notion: readToolsOf(MCP_CONNECTORS.notion),
  notion_api: [],
  discord: [],
};

// signal: 회의 중 찾기처럼 시간 상한이 있을 때 (없으면 요청마다 15초)
export async function callTool(connector: Connector, endpoint: string, token: string, name: string, args: Record<string, unknown>, fetchImpl?: FetchLike, signal?: AbortSignal): Promise<{ text: string }> {
  if (!READ_TOOLS[connector].includes(name)) throw new McpError(`부를 수 없는 도구예요: ${name}`);
  const base: Record<string, string> = { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" };
  const post = async (body: object, headers: Record<string, string> = {}) => {
    const r = await safeFetch(connector, endpoint, { method: "POST", headers: { ...base, ...headers }, body: JSON.stringify(body), ...(signal ? { signal } : {}) }, fetchImpl);
    if (r.status === 401 || r.status === 403) throw new McpAuthError("연결이 만료됐어요");
    return r;
  };

  // 세션은 토큰마다 5분 다시 쓴다 (initialize 두 번 왕복을 아낌 — 회의 중 찾기). 서버가 세션을 잊었으면(400·404) 새로 열고 한 번 더
  const key = `${connector}:${crypto.createHash("sha256").update(token).digest("hex").slice(0, 16)}`;
  const open = async (): Promise<Record<string, string>> => {
    try {
      const init = await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: "meety", version: "0.1" } } });
      const m = init.ok ? await parse(init, 1) : null;
      if (!m?.result) return {};
      const sid = init.headers.get("mcp-session-id");
      const s = { "mcp-protocol-version": String(m.result.protocolVersion ?? PROTOCOL), ...(sid ? { "mcp-session-id": sid } : {}) };
      await post({ jsonrpc: "2.0", method: "notifications/initialized" }, s);
      sessions.set(key, { headers: s, at: Date.now() });
      return s;
    } catch (e) {
      if (e instanceof McpAuthError) throw e; // 상태 없는 서버면 initialize 실패는 무시
      return {};
    }
  };
  const kept = sessions.get(key);
  let session = kept && Date.now() - kept.at < SESSION_TTL_MS ? kept.headers : await open();
  const body = { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: args } };
  let r = await post(body, session);
  if (kept && session === kept.headers && (r.status === 400 || r.status === 404)) {
    sessions.delete(key);
    session = await open();
    r = await post(body, session);
  }
  if (!r.ok) throw new McpError(`도구 호출 실패 (${r.status})`);
  const m = await parse(r, 2);
  if (!m || m.error) throw new McpError(m?.error?.message ?? "응답이 없어요");
  const content = (m.result?.content ?? []) as { type: string; text?: string }[];
  const text = content
    .filter((c) => c.type === "text" && c.text)
    .map((c) => c.text)
    .join("\n");
  if (m.result?.isError) throw new McpError(text.slice(0, 200) || "도구가 오류를 냈어요");
  return { text };
}
