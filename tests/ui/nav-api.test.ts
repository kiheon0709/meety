import { describe, expect, it } from "vitest";
import { activeNav, chromeOf } from "@/components/app/nav";
import { api, auth, NotFound, DEMO_TEAM_ID } from "@/lib/client-api";

describe("팀 메뉴", () => {
  it("주소로 켜진 메뉴를 고른다", () => {
    expect(activeNav("/t/sp_x", "sp_x")).toBe("meetings");
    expect(activeNav("/t/sp_x/meetings/mt_1", "sp_x")).toBe("meetings");
    expect(activeNav("/t/sp_x/decisions/D1", "sp_x")).toBe("decisions");
    expect(activeNav("/t/sp_x/settings/members", "sp_x")).toBe("settings");
  });
  it("회의 중은 껍데기 없이, 회의 준비는 아래 탭 없이", () => {
    expect(chromeOf("/t/sp_x/meetings/mt_1/live")).toEqual({ shell: false, tabBar: false });
    expect(chromeOf("/t/sp_x/meetings/mt_1/watch")).toEqual({ shell: false, tabBar: false });
    expect(chromeOf("/t/sp_x/meetings/new")).toEqual({ shell: true, tabBar: false });
    expect(chromeOf("/t/sp_x/meetings/mt_1")).toEqual({ shell: true, tabBar: true });
  });
});

describe("데이터 어댑터 (목업)", () => {
  it("없는 팀과 다른 팀의 회의는 NotFound", async () => {
    await expect(api.team("sp_none")).rejects.toBeInstanceOf(NotFound);
    await expect(api.meeting("sp_none", "mt_2")).rejects.toBeInstanceOf(NotFound);
  });
  it("돌려준 값을 고쳐도 다음 호출에 영향이 없다", async () => {
    const a = await api.meetings(DEMO_TEAM_ID);
    a[0].title = "바뀜";
    const b = await api.meetings(DEMO_TEAM_ID);
    expect(b[0].title).not.toBe("바뀜");
  });
  it("회의 뒤 결과, 확인 대기, 가입", async () => {
    const r = await api.meetingResult(DEMO_TEAM_ID, "mt_2");
    expect(r?.decisions.length).toBeGreaterThan(0);
    expect((await api.pendingCommits(DEMO_TEAM_ID)).every((c) => c.status === "pending")).toBe(true);
    expect((await auth.signUp({ email: "a@b.c", password: "12345678", name: "가" })).next).toBe("/onboarding");
    expect((await auth.signIn({ email: "a@b.c", password: "12345678" })).next).toBe(`/t/${DEMO_TEAM_ID}`);
  });
});

import { byTopic, inView, viewOf } from "@/components/app/decisions";
import { decisions } from "@/lib/client-api/mock-data";

describe("결정 기록 보기 나누기", () => {
  it("모르는 보기는 지금 결정으로", () => {
    expect(viewOf("todo")).toBe("todo");
    expect(viewOf("x")).toBe("now");
    expect(viewOf(undefined)).toBe("now");
  });
  it("지금 결정은 합의와 제안만, 바뀐 옛 결정은 빠진다", () => {
    const now = decisions.filter((n) => inView(n, "now"));
    expect(now.every((n) => n.type === "decision" && n.status !== "superseded")).toBe(true);
    expect(now.some((n) => n.id === "D1")).toBe(false);
  });
  it("못 정한 것, 할 일, 확인 필요", () => {
    expect(decisions.filter((n) => inView(n, "open")).every((n) => n.type === "question")).toBe(true);
    expect(decisions.filter((n) => inView(n, "review")).map((n) => n.id)).toEqual(["D10"]);
  });
  it("주제별로 묶고 끝낸 할 일은 뒤로", () => {
    const todo = byTopic(decisions.filter((n) => inView(n, "todo")));
    const topic = todo.find((g) => g.topic === "주제")!;
    expect(topic.items.at(-1)?.status).toBe("done");
  });
});

describe("402, 429 문구는 한 꼴", () => {
  it("요청 제한은 남은 시간을 말한다", async () => {
    const { parse, ApiFail } = await import("@/lib/client-api/http");
    const res = new Response(JSON.stringify({ error: { code: "rate_limited", message: "x", details: { retryAfterS: 30 } } }), { status: 429 });
    const e = await parse(res, "팀", () => {}).then(() => new Error("통과함"), (x: Error) => x);
    expect(e).toBeInstanceOf(ApiFail);
    expect(e.message).toBe("요청이 너무 잦아요. 30초 뒤에 다시 해 주세요.");
    const long = await parse(new Response(JSON.stringify({ error: { code: "rate_limited", message: "x", details: { retryAfterS: 600 } } }), { status: 429 }), "팀", () => {}).then(() => new Error("통과함"), (x: Error) => x);
    expect(long.message).toBe("요청이 너무 잦아요. 10분 뒤에 다시 해 주세요.");
  });
  it("한도는 무엇이 언제 다시 열리는지", async () => {
    const { parse } = await import("@/lib/client-api/http");
    const res = new Response(JSON.stringify({ error: { code: "quota_exceeded", message: "x", details: { kind: "meeting_minutes", limit: 600, used: 600, resetsAt: "2026-12-01T00:00:00+09:00" } } }), { status: 402 });
    const e = await parse(res, "팀", () => {}).then(() => new Error("통과함"), (x: Error) => x);
    expect(e.message).toMatch(/^이번 달 회의 시간 한도에 닿았어요\. 12월 1일에 다시 열려요\./);
  });
});

describe("비밀번호 재설정 (실제 판)", () => {
  it("링크로 돌아오는 주소와 틀린 토큰 문구", async () => {
    const { makeRealAuth } = await import("@/lib/client-api/real");
    const calls: { path: string; body: unknown }[] = [];
    const f = async (path: string, init?: RequestInit) => {
      calls.push({ path, body: JSON.parse(String(init?.body ?? "{}")) });
      return path.endsWith("reset-password") ? new Response(JSON.stringify({ code: "INVALID_TOKEN" }), { status: 400 }) : new Response("{}", { status: 200 });
    };
    const auth = makeRealAuth(f);
    await auth.requestReset("a@b.co");
    expect(calls[0]).toEqual({ path: "/api/auth/request-password-reset", body: { email: "a@b.co", redirectTo: "/reset-password" } });
    const e = await auth.resetPassword({ newPassword: "12345678", token: "bad" }).then(() => null, (x: { code?: string; message?: string }) => x);
    expect(e?.code).toBe("invalid_token");
    expect(e?.message).toMatch(/링크가 지났거나/);
  });
});
