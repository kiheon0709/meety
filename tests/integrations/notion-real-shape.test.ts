// 진짜 노션 MCP 응답 꼴 (11/14 확인): notion-fetch는 JSON 하나({title, url, text, page_last_edited_at}), 주소는 app.notion.com/p/<id>,
// 아래 페이지는 본문 속 <page url>, notion-search는 {results:[…]}. 내용은 지어낸 것
import { describe, expect, it } from "vitest";
import { childPages, notionPageId, parseSearch, toRawItem } from "../../src/lib/integrations/notion";
import { MCP_CONNECTORS } from "../../src/lib/integrations/connectors";
import { READ_TOOLS } from "../../src/lib/integrations/mcp";
import { ALLOWED_HOSTS } from "../../src/lib/integrations/http";
import { discover } from "../../src/lib/integrations/oauth";
import { realFetchText } from "./fake-notion";
import { asksNotion, lookupQuery, parseLookupAnswer } from "../../src/lib/live/brain/lookup";

const ROOT = "a1b2c3d4e5f60718293a4b5c6d7e8f90";
const KID = "0f1e2d3c4b5a69788796a5b4c3d2e1f0";
const pages = {
  [ROOT]: { title: "팀 위키 — 우리 서비스", body: "## 처음이면\n\n출시일은 3월 4일이다.\n\n<mention url=\"https://app.notion.com/p/5555666677778888999900001111aaaa\">지금 상태</mention>", children: [KID] },
  [KID]: { title: "예산 (3/1)", body: "예산은 30만 원이다." },
};

describe("노션 진짜 응답 꼴", () => {
  it("app.notion.com 주소와 하이픈 id를 받는다", () => {
    expect(notionPageId(`https://app.notion.com/p/${ROOT}?pvs=204`)).toBe(ROOT);
    expect(notionPageId("0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0")).toBe(KID);
    expect(() => notionPageId(`https://app.notion.com.evil.io/p/${ROOT}`)).toThrow();
    expect(() => notionPageId(`http://app.notion.com/p/${ROOT}`)).toThrow();
  });

  it("notion-fetch JSON → 제목·주소(꼬리 뗌)·수정 시각·본문(이스케이프 풀림)", () => {
    const raw = toRawItem(realFetchText(ROOT, pages[ROOT], pages), ROOT);
    expect(raw).toMatchObject({ externalId: ROOT, title: "팀 위키 — 우리 서비스", url: `https://app.notion.com/p/${ROOT}`, lastEditedTime: "2026-11-13T09:00:00.000Z", kind: "page", createdByMeety: false });
    expect(raw.markdown).toContain("출시일은 3월 4일이다.");
    expect(raw.markdown).not.toContain("Here is the result"); // 머리말은 본문이 아니다
    expect(raw.markdown).not.toContain("<properties>");
  });

  it("아래 페이지는 <page>만 따라가고 언급(<mention>)은 안 따라간다", () => {
    expect(childPages(realFetchText(ROOT, pages[ROOT], pages))).toEqual([{ id: KID, url: `https://app.notion.com/p/${KID}`, title: "예산 (3/1)" }]);
    expect(childPages(realFetchText(KID, pages[KID], pages))).toEqual([]);
  });

  it("notion-search 결과 → 페이지 목록 (사람 찾기 결과는 뺌, 굵게 표시는 뗌)", () => {
    const text = JSON.stringify({
      results: [
        { id: "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0", title: "예산 (3/1)", url: `https://app.notion.com/p/${KID}?pvs=204`, type: "page", highlight: "**예산**은 30만 원", timestamp: "2026-03-01T04:35:00.000Z", path: "팀 위키 / 돈" },
        { id: "u1", title: "홍길동", url: "", type: "user" },
      ],
      type: "workspace_search",
    });
    expect(parseSearch(text)).toEqual([{ id: KID, title: "예산 (3/1)", url: `https://app.notion.com/p/${KID}`, path: "팀 위키 / 돈", highlight: "예산은 30만 원", edited: "2026-03-01T04:35:00.000Z" }]);
    expect(parseSearch("엉뚱한 글")).toEqual([]);
  });

  it("인가 찾기: 경로가 있는 보호 자원 메타데이터(…/oauth-protected-resource/mcp)를 먼저 본다 — resource가 …/mcp", async () => {
    const seen: string[] = [];
    const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } });
    const as = await discover("notion", "https://mcp.notion.com/mcp", async (url) => {
      seen.push(url);
      if (url.endsWith("/.well-known/oauth-protected-resource/mcp")) return json({ resource: "https://mcp.notion.com/mcp", authorization_servers: ["https://mcp.notion.com"] });
      if (url.endsWith("/.well-known/oauth-authorization-server")) return json({ issuer: "https://mcp.notion.com", authorization_endpoint: "https://mcp.notion.com/authorize", token_endpoint: "https://mcp.notion.com/token", registration_endpoint: "https://mcp.notion.com/register", code_challenge_methods_supported: ["S256"], authorization_response_iss_parameter_supported: true });
      return new Response("", { status: 404 });
    });
    expect(as.resource).toBe("https://mcp.notion.com/mcp");
    expect(seen[0]).toBe("https://mcp.notion.com/.well-known/oauth-protected-resource/mcp");
  });

  it("연결 표 한 곳: 허용 호스트와 읽기 도구가 표에서 오고, 쓰기 도구는 없다", () => {
    expect(ALLOWED_HOSTS.notion).toEqual(MCP_CONNECTORS.notion.hosts);
    expect(READ_TOOLS.notion).toEqual(["notion-search", "notion-fetch"]);
    for (const t of READ_TOOLS.notion) expect(t).not.toMatch(/create|update|delete|move|duplicate|comment|upload|restore|send|spawn|stop/);
  });
});

describe("회의 중 노션 찾기 말 다루기", () => {
  it("노션에서 찾아 달라는 말만", () => {
    for (const t of ["미티야 노션에서 예산 찾아 줘", "노션에 회식 장소 적혀 있어?", "노션 페이지에 일정 뭐였지?"]) expect(asksNotion(t), t).toBe(true);
    for (const t of ["노션 어때?", "노션 쓰는 팀이 많아요", "이건 노션으로 정리하자"]) expect(asksNotion(t), t).toBe(false);
  });
  it("검색어는 부르는 말, '노션에서', '찾아 줘', 끝 조사를 뗀다", () => {
    expect(lookupQuery("미티야, 노션에서 11월 예산 좀 찾아 줘")).toBe("11월 예산");
    expect(lookupQuery("노션에 회식 장소 적혀 있어?")).toBe("회식 장소 적혀");
    expect(lookupQuery("예산이 얼마였지?")).toBe("예산");
    expect(lookupQuery("미티야, 노션에서 실시간 음성 속도 조사한 거 찾아 줘")).toBe("실시간 음성 속도 조사");
    expect(lookupQuery("노션에서 회의 정리해 둔 거 찾아 줘")).toBe("회의 정리");
    expect(lookupQuery("노션에서 예산 정한 거 찾아 줘")).toBe("예산 정한 거"); // 한 글자 말은 안 뗀다
    expect(lookupQuery("미티야 노션")).toBe("미티야 노션"); // 남는 게 없으면 원래 말
  });
  it("답 읽기: 출처 번호, NONE은 못 찾음, 출처가 없으면 첫 페이지", () => {
    const hits = [
      { title: "A", url: "https://www.notion.so/a", path: "", text: "" },
      { title: "B", url: "https://www.notion.so/b", path: "", text: "" },
    ];
    expect(parseLookupAnswer("예산은 30만 원이에요.\n출처: 2", hits)).toEqual({ say: ["예산은 30만 원이에요."], used: [hits[1]] });
    expect(parseLookupAnswer("NONE", hits)).toEqual({ say: [], used: [] });
    expect(parseLookupAnswer("자료엔 없네요. NONE", hits)).toEqual({ say: [], used: [] });
    expect(parseLookupAnswer("예산은 30만 원이에요.", hits).used).toEqual([hits[0]]);
  });
});

// 노션 MCP 허락은 읽기만 고를 수 없다 ("사용 권한 수준에 따라 사용자를 대신하여 작업 수행"이 통째로 들어간다) — 미티가 쥔 토큰은 쓰기도 되는 토큰.
// 그래서 읽기만 하는 것은 코드가 지킨다: 11/14 진짜 서버 tools/list에서 읽기 표시(readOnlyHint)가 없는 38개를 하나씩 불러 본다
describe("노션 쓰기 도구는 부르는 길이 없다", () => {
  const WRITE_TOOLS = [
    "notion-create-attachment", "notion-create-file-upload", "notion-create-pages", "notion-update-page", "notion-delete-pages", "notion-delete-databases",
    "notion-restore-pages", "notion-convert-page-to-skill", "notion-upload-skill", "notion-update-skill-settings", "notion-complete-mcp-setup", "notion-move-pages",
    "notion-duplicate-page", "notion-create-database", "notion-create-folder", "notion-update-folder", "notion-update-data-source", "notion-create-comment",
    "notion-update-comment", "notion-delete-comment", "notion-set-discussion-resolved", "notion-set-comment-reaction", "notion-create-suggested-edit",
    "notion-resolve-suggested-edit", "notion-spawn-session", "notion-stop-session", "notion-send-message-to-session", "notion-create-view", "notion-update-view",
    "notion-restore-version", "notion-update-sidebar-tabs", "notion-update-page-favorites", "notion-calendar-create-events", "notion-calendar-update-events",
    "notion-calendar-cancel-events", "notion-link-meeting-note-to-calendar-event", "notion-convert-to-meetings-database", "notion-create-meeting-note",
  ];
  const READ_ONLY_HINT = ["notion-search", "notion-fetch"]; // 진짜 서버가 읽기 표시를 단 39개 중 미티가 쓰는 것

  it("쓰기 도구 38개 모두 노션에 보내기 전에 거절된다", async () => {
    const { callTool } = await import("../../src/lib/integrations/mcp");
    expect(WRITE_TOOLS).toHaveLength(38);
    let sent = 0;
    const net = async () => {
      sent++;
      return new Response("{}", { status: 200 });
    };
    for (const t of WRITE_TOOLS) await expect(callTool("notion", "https://mcp.notion.com/mcp", "tok", t, {}, net), t).rejects.toThrow(/부를 수 없는 도구/);
    expect(sent).toBe(0);
  });

  it("허용 목록은 진짜 서버가 읽기라고 표시한 도구 안에만 있다", () => {
    for (const t of READ_TOOLS.notion) {
      expect(READ_ONLY_HINT, t).toContain(t);
      expect(WRITE_TOOLS_SET.has(t), t).toBe(false);
    }
  });
  const WRITE_TOOLS_SET = new Set(WRITE_TOOLS);
});

describe("노션 클라이언트 설명서 (CIMD)", () => {
  it("client_id는 자기 주소, 이름은 미티, 돌아올 주소는 APP_URL에서", async () => {
    const { GET } = await import("../../src/app/api/integrations/notion/client-metadata/route");
    const { APP_URL } = await import("../../src/lib/notify");
    const j = await GET().json();
    expect(j).toEqual({
      client_id: `${APP_URL}/api/integrations/notion/client-metadata`,
      client_name: "미티",
      client_uri: APP_URL,
      redirect_uris: [`${APP_URL}/api/integrations/notion/callback`],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    });
  });
});
