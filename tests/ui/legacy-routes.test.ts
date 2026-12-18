import { describe, expect, it } from "vitest";
import { newPathOf } from "@/components/app/legacy-routes";

describe("옛 화면 주소를 새 화면으로", () => {
  it.each([
    ["/home", "/t"],
    ["/notifications", "/t"],
    ["/live/new", "/t"],
    ["/s/sp_a", "/t/sp_a"],
    ["/s/sp_a/", "/t/sp_a"],
    ["/s/sp_a/sessions", "/t/sp_a"],
    ["/s/sp_a/sessions/new", "/t/sp_a/meetings/new"],
    ["/s/sp_a/sessions/se_1", "/t/sp_a/meetings/se_1"],
    ["/s/sp_a/decisions", "/t/sp_a/decisions"],
    ["/s/sp_a/todos", "/t/sp_a/decisions?view=todo"],
    ["/s/sp_a/issues/D3", "/t/sp_a/decisions/D3"],
    ["/s/sp_a/n/D3", "/t/sp_a/decisions/D3"],
    ["/s/sp_a/members", "/t/sp_a/settings/members"],
  ])("%s → %s", (from, to) => expect(newPathOf(from)).toBe(to));
  it("새 화면에 없는 옛 화면은 그대로", () => {
    expect(newPathOf("/s/sp_a/ask")).toBeNull();
    expect(newPathOf("/s/sp_a/briefing")).toBeNull();
    expect(newPathOf("/old/login")).toBeNull();
    expect(newPathOf("/live/lm_1")).toBeNull();
  });
});
