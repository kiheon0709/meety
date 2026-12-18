// MCP 연결 하나 = 이름, MCP 주소, 허용할 읽기 도구, OAuth 설정. 새 연결(깃허브, 슬랙, 구글 드라이브)은 여기에 한 칸을 더하는 것에서 시작한다.
// 주소 허용(http.ts ALLOWED_HOSTS)과 도구 허용(mcp.ts READ_TOOLS)이 이 표를 읽는다. 표에 없는 도구는 부르는 길이 없다.
// 더하는 법: docs/plan/notion-mcp-2026-11-14.md "다른 연결 더하기"

export interface McpConnectorSpec {
  id: string;
  name: string; // 화면에 보이는 이름
  mcpUrl: string;
  hosts: readonly string[]; // MCP 서버와 그 인가 서버의 호스트. 이 밖으로는 요청이 안 나간다
  readTools: {
    search: string; // 이름이나 낱말로 찾기 (회의 중 찾기, 설정 화면 찾기)
    fetch: string; // 하나 읽기 (페이지, 이슈, 파일)
    others?: readonly string[]; // 그 밖에 읽기만 하는 도구
  };
  oauth: {
    clientIdEnv: string; // 등록해 받은 client_id를 넣는 환경변수
    clientSecretEnv?: string;
    scope?: string;
    register: string; // 등록 방법 (동적 등록 스크립트 또는 사람이 할 일)
  };
  // 회의 중 한 물음에 부르는 도구 횟수와 시간 상한
  limits: { callsPerAsk: number; askMs: number; perMeeting: number };
}

export const MCP_CONNECTORS = {
  notion: {
    id: "notion",
    name: "노션",
    mcpUrl: process.env.NOTION_MCP_URL || "https://mcp.notion.com/mcp",
    hosts: ["mcp.notion.com"], // 인가 서버도 mcp.notion.com (11/14 확인: /.well-known/oauth-authorization-server)
    // 11/14 진짜 서버 도구 목록에서 읽기만 하는 것만 골랐다. 만들기, 고치기, 지우기, 옮기기, 댓글 쓰기는 넣지 않는다
    readTools: { search: "notion-search", fetch: "notion-fetch" },
    oauth: { clientIdEnv: "NOTION_MCP_CLIENT_ID", clientSecretEnv: "NOTION_MCP_CLIENT_SECRET", register: "npx tsx scripts/notion-register.ts --write-env .env.local" },
    limits: { callsPerAsk: 3, askMs: 9_000, perMeeting: 12 },
  },
} as const satisfies Record<string, McpConnectorSpec>;

export type McpConnectorId = keyof typeof MCP_CONNECTORS;

// 서버에 그 연결의 앱 키(client_id)가 있으면 켜진 것. 없으면 설정 칸은 "준비 중"(단추 안 눌림), 첫 화면·사용법도 "준비 중".
// 이미 연결한 팀은 키를 저장해 두어 그대로 찾는다 — 새로 연결하기만 막힌다
export function connectorReady(id: McpConnectorId, env: NodeJS.ProcessEnv = process.env): boolean {
  return !!env[MCP_CONNECTORS[id].oauth.clientIdEnv]?.trim();
}

export function readToolsOf(spec: McpConnectorSpec): string[] {
  return [spec.readTools.search, spec.readTools.fetch, ...(spec.readTools.others ?? [])];
}
