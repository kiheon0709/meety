// watch 역할 후보 지시문(라우팅 안 C 기본)과 깨진 JSON 꼴 받기 (11/10 11차)
import { describe, expect, it } from "vitest";
import { parseJsonText } from "../../src/lib/ai/errors";
import { WATCH_ROLES_B, WATCH_ROLES_C, WATCH_SYSTEM, WatchOut } from "../../src/lib/live/prompts";

describe("watch 역할 후보 지시문", () => {
  it("기본은 안 C를 출력 앞에 넣고, 출력 꼴 끝에 roles 칸이 있다", () => {
    expect(WATCH_SYSTEM).toContain(WATCH_ROLES_C);
    expect(WATCH_SYSTEM).not.toContain(WATCH_ROLES_B);
    expect(WATCH_SYSTEM).toContain('"resolved":[],"roles":[]}');
    expect(WATCH_SYSTEM.indexOf("## 5. roles")).toBeLessThan(WATCH_SYSTEM.indexOf("## 출력"));
  });
  it("roles 항목은 안 C 꼴 {kind, ids, text}도 안 B 꼴 {kind, ids, why}도 받는다", () => {
    const base = { conflict: { found: false, node_ids: [], fact_ids: [], said: "", against: "" }, agreement: { found: false, title: "", from: null, to: "", utt_ids: [] }, call: { addressed: false, want: "none", question: "" }, resolved: [] };
    expect(WatchOut.parse({ ...base, roles: [{ kind: "research", ids: ["p#56"], text: "수익 모델" }] }).roles).toEqual([{ kind: "research", ids: ["p#56"], text: "수익 모델" }]);
    expect(WatchOut.parse({ ...base, roles: [{ kind: "owner_gap", ids: [], why: "멘토링 한 번 더 — 담당 없음" }] }).roles[0].text).toBe("멘토링 한 번 더 — 담당 없음");
    expect(WatchOut.parse(base).roles).toEqual([]);
  });
  it("conflict 묶음을 펴서 쓴 깨진 JSON({\"conflict\":false,\"node_ids\":…},…)을 고쳐 읽는다 — 다른 깨짐은 그대로 던진다", () => {
    const t = '{"conflict":true,"node_ids":["n31"],"fact_ids":[],"said":"봇 먼저","against":"웹 중심"},"agreement":{"found":false,"title":"","from":null,"to":"","utt_ids":[]},"call":{"addressed":false,"want":"none","question":""},"resolved":[],"roles":[]}';
    expect(parseJsonText(t, WatchOut).conflict).toEqual({ found: true, node_ids: ["n31"], fact_ids: [], said: "봇 먼저", against: "웹 중심" });
    expect(() => parseJsonText('{"conflict":{"found":false,', WatchOut)).toThrow();
  });
});
