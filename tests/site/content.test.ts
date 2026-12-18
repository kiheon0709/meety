import { describe, expect, it } from "vitest";
import * as C from "@/components/site/content";
import { connectorReady } from "@/lib/integrations/connectors";

// 첫 화면과 사용법 글: 이름은 미티 하나, 과장과 줄표 멋 부리기 없음, 안 되는 것을 된다고 쓰지 않음
const all = JSON.stringify(C);

describe("첫 화면 글", () => {
  it("갈피, 과장 말, 줄표를 쓰지 않는다", () => {
    for (const w of ["갈피", "혁신", "완벽", "최고의", "—", "–"]) expect(all).not.toContain(w);
  });
  it("노션은 준비 전이면 준비 중으로 적는다", () => {
    if (!C.NOTION_READY) expect(C.NOTION.status).toBe("준비 중");
  });
  it("노션 준비는 서버의 노션 앱 키(NOTION_MCP_CLIENT_ID) 하나에 묶인다 — 설정 칸과 같은 값", () => {
    expect(C.NOTION_READY).toBe(connectorReady("notion"));
    expect(connectorReady("notion", {} as NodeJS.ProcessEnv)).toBe(false);
    expect(connectorReady("notion", { NOTION_MCP_CLIENT_ID: "  " } as unknown as NodeJS.ProcessEnv)).toBe(false);
    expect(connectorReady("notion", { NOTION_MCP_CLIENT_ID: "cid" } as unknown as NodeJS.ProcessEnv)).toBe(true);
  });
  it("줌과 구글 미트는 아직 안 된다고 적는다", () => {
    expect(C.FAQ.find((f) => f.q.includes("줌"))?.a).toMatch(/^아직 안 돼요/);
  });
  it("미티가 하는 일은 한 가지로 좁히지 않는다", () => {
    expect(C.JOBS.length).toBeGreaterThanOrEqual(4);
  });
});
