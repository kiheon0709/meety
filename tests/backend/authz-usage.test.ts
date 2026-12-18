import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pgReady, resetDb, signUp } from "./pg";

describe.skipIf(!pgReady)("팀 권한과 사용량 한도", () => {
  let a: { cookie: string; userId: string };
  let b: { cookie: string; userId: string };

  beforeAll(async () => {
    await resetDb();
    a = await signUp("a@example.com", "에이");
    b = await signUp("b@example.com", "비");
    const { getDb, schema } = await import("@/server/db");
    const db = getDb();
    await db.insert(schema.teams).values([
      { id: "tm_a", name: "A팀" },
      { id: "tm_b", name: "B팀" },
    ]);
    await db.insert(schema.members).values([
      { id: "m_a_owner", teamId: "tm_a", userId: a.userId, name: "에이", role: "owner" },
      { id: "m_a_b", teamId: "tm_a", userId: b.userId, name: "비", role: "member" },
      { id: "m_b_owner", teamId: "tm_b", userId: b.userId, name: "비", role: "owner" },
    ]);
  });
  afterAll(async () => (await import("@/server/db")).closeDb());

  it("로그인 안 하면 401", async () => {
    const { requireMember } = await import("@/server/authz");
    await expect(requireMember(new Headers(), "tm_a")).rejects.toMatchObject({ code: "unauthorized", status: 401 });
  });

  it("다른 팀은 404, 없는 팀도 404", async () => {
    const { requireMember } = await import("@/server/authz");
    await expect(requireMember(new Headers({ cookie: a.cookie }), "tm_b")).rejects.toMatchObject({ code: "not_found", status: 404 });
    await expect(requireMember(new Headers({ cookie: a.cookie }), "tm_none")).rejects.toMatchObject({ code: "not_found" });
  });

  it("멤버는 들어가고, 팀장 전용은 403", async () => {
    const { requireMember, requireOwner } = await import("@/server/authz");
    const acc = await requireMember(new Headers({ cookie: b.cookie }), "tm_a");
    expect(acc.member.id).toBe("m_a_b");
    expect(acc.team.name).toBe("A팀");
    await expect(requireOwner(new Headers({ cookie: b.cookie }), "tm_a")).rejects.toMatchObject({ code: "forbidden", status: 403 });
    expect((await requireOwner(new Headers({ cookie: a.cookie }), "tm_a")).member.role).toBe("owner");
  });

  it("한 달은 서울 기준", async () => {
    const { monthRange } = await import("@/server/usage");
    const r = monthRange("2026-11");
    expect(r.start.toISOString()).toBe("2026-10-31T15:00:00.000Z");
    expect(r.end.toISOString()).toBe("2026-11-30T15:00:00.000Z");
    // 11/30 23:30 KST는 11월
    expect(monthRange(undefined, new Date("2026-11-30T14:30:00Z")).month).toBe("2026-11");
    expect(monthRange(undefined, new Date("2026-11-30T15:30:00Z")).month).toBe("2026-12");
    expect(() => monthRange("2026-13")).toThrow();
  });

  it("사용량이 쌓이고 팀끼리 섞이지 않는다", async () => {
    const { recordUsage, monthTotals, monthRange } = await import("@/server/usage");
    await recordUsage({ teamId: "tm_a", kind: "live_model", model: "m", inputTokens: 1000, outputTokens: 100, costUsd: 0.5 });
    await recordUsage({ teamId: "tm_a", kind: "stt", seconds: 1800, costUsd: 0.1 });
    await recordUsage({ teamId: "tm_b", kind: "live_model", costUsd: 9 });
    const { start, end } = monthRange();
    const t = await monthTotals("tm_a", start, end);
    expect(t.meetingMinutes).toBe(30);
    expect(t.totalCostUsd).toBeCloseTo(0.6);
    expect(t.speechCostUsd).toBeCloseTo(0.1);
    expect(t.modelCostUsd).toBeCloseTo(0.5);
    await expect(recordUsage({ teamId: "tm_a", kind: "ask", costUsd: -1 })).rejects.toThrow();
  });

  it("회의 시간 한도에 닿으면 시작 402", async () => {
    const { assertCanStartMeeting, recordUsage } = await import("@/server/usage");
    const { getDb, schema } = await import("@/server/db");
    const { eq } = await import("drizzle-orm");
    await assertCanStartMeeting("tm_a");
    await getDb().update(schema.teams).set({ limitMonthlyMinutes: 30 }).where(eq(schema.teams.id, "tm_a"));
    await expect(assertCanStartMeeting("tm_a")).rejects.toMatchObject({ code: "quota_exceeded", status: 402, details: { kind: "meeting_minutes", limit: 30, used: 30 } });
    await getDb().update(schema.teams).set({ limitMonthlyMinutes: 600, limitMonthlyCostUsd: 0.6 }).where(eq(schema.teams.id, "tm_a"));
    await expect(assertCanStartMeeting("tm_a")).rejects.toMatchObject({ details: { kind: "model_cost" } });
    await getDb().update(schema.teams).set({ limitMonthlyCostUsd: 20 }).where(eq(schema.teams.id, "tm_a"));
    await assertCanStartMeeting("tm_a");
    await recordUsage({ teamId: "tm_a", kind: "ask", costUsd: 0 });
  });

  it("베타 팀당 회의 수 (MEETY_MAX_MEETINGS_PER_TEAM): 연 실시간 회의만 세고, 없으면 제한 없음", async () => {
    const { assertCanStartMeeting } = await import("@/server/usage");
    const { getDb, schema } = await import("@/server/db");
    const now = new Date();
    await getDb().insert(schema.meetings).values([
      { id: "mt_cnt1", teamId: "tm_b", title: "첫 회의", kind: "live", status: "done", startedAt: now },
      { id: "mt_cnt2", teamId: "tm_b", title: "잡아 둔 회의", kind: "live", status: "planned" }, // 아직 안 열었다
      { id: "mt_cnt3", teamId: "tm_b", title: "올린 회의록", kind: "upload", status: "done", startedAt: now },
      { id: "mt_cnt4", teamId: "tm_b", title: "사람이 많아 못 연 회의", kind: "live", status: "canceled", startedAt: now },
    ]);
    const old = process.env.MEETY_MAX_MEETINGS_PER_TEAM;
    try {
      delete process.env.MEETY_MAX_MEETINGS_PER_TEAM;
      await assertCanStartMeeting("tm_b");
      process.env.MEETY_MAX_MEETINGS_PER_TEAM = "2";
      await assertCanStartMeeting("tm_b");
      await getDb().insert(schema.meetings).values({ id: "mt_cnt5", teamId: "tm_b", title: "둘째 회의", kind: "live", status: "live", startedAt: now });
      await expect(assertCanStartMeeting("tm_b")).rejects.toMatchObject({ code: "quota_exceeded", status: 402, details: { kind: "meeting_count", limit: 2, used: 2, resetsAt: null } });
      await assertCanStartMeeting("tm_a"); // 다른 팀은 따로 센다
    } finally {
      if (old === undefined) delete process.env.MEETY_MAX_MEETINGS_PER_TEAM;
      else process.env.MEETY_MAX_MEETINGS_PER_TEAM = old;
    }
  });

  it("베타 팀 시간 (MEETY_TEAM_MAX_MINUTES): 끝난 회의 시간을 팀에 더하고, 남은 시간을 두뇌에 넘기고, 다 쓰면 시작 402", async () => {
    const { assertCanStartMeeting } = await import("@/server/usage");
    const { liveStore, prepareLiveStart } = await import("@/server/live-store");
    const { prepDefaults } = await import("@/server/meetings");
    const { getDb, schema } = await import("@/server/db");
    const { eq } = await import("drizzle-orm");
    const used = async () => (await getDb().select({ u: schema.teams.liveSecondsUsed }).from(schema.teams).where(eq(schema.teams.id, "tm_a")))[0].u;
    const old = process.env.MEETY_TEAM_MAX_MINUTES;
    const store = process.env.MEETY_STORE;
    process.env.MEETY_STORE = "postgres";
    try {
      delete process.env.MEETY_TEAM_MAX_MINUTES;
      const b0: { spaceId: string; title: string; secondsLeft?: number } = { spaceId: "tm_a", title: "한도 없음", secondsLeft: 999 };
      await prepareLiveStart(b0, { preload: false });
      expect(b0.secondsLeft).toBeUndefined(); // 밖에서 온 값은 버린다
      expect((await prepDefaults("tm_a")).teamTime).toBeUndefined();

      process.env.MEETY_TEAM_MAX_MINUTES = "10";
      const before = await used();
      // 말 없이 끝난 회의 3분 → 팀에 180초
      const t0 = new Date(Date.now() - 180_000);
      await getDb().insert(schema.meetings).values({ id: "mt_time1", teamId: "tm_a", title: "3분", kind: "live", status: "live", startedAt: t0 });
      await liveStore().endEmpty("tm_a", "mt_time1");
      await liveStore().endEmpty("tm_a", "mt_time1"); // 두 번 끝내도 한 번만
      expect((await used()) - before).toBeGreaterThanOrEqual(180);
      expect((await used()) - before).toBeLessThan(183);
      // 말이 있던 회의 6분 → 더해서 9분 넘게
      await getDb().insert(schema.meetings).values({ id: "mt_time2", teamId: "tm_a", title: "6분", kind: "live", status: "live", startedAt: new Date(Date.now() - 360_000) });
      await liveStore().createMeeting({ teamId: "tm_a", meetingId: "mt_time2", title: "6분", heldAt: "2026-11-14", transcript: "에이: 안녕", utterances: [{ idx: 1, speaker: "에이", text: "안녕" }] });
      const u = await used();
      expect(u - before).toBeGreaterThanOrEqual(540);
      // 남은 시간: 준비 화면과 두뇌
      await getDb().update(schema.teams).set({ liveSecondsUsed: 540 }).where(eq(schema.teams.id, "tm_a"));
      expect((await prepDefaults("tm_a")).teamTime).toEqual({ totalMinutes: 10, usedSeconds: 540, leftSeconds: 60 });
      await assertCanStartMeeting("tm_a");
      const b: { spaceId: string; title: string; meetingId?: string; secondsLeft?: number } = { spaceId: "tm_a", title: "남은 1분" };
      await prepareLiveStart(b, { preload: false });
      expect(b.secondsLeft).toBe(60);
      await getDb().update(schema.meetings).set({ status: "canceled" }).where(eq(schema.meetings.id, b.meetingId!));
      // 다 씀
      await getDb().update(schema.teams).set({ liveSecondsUsed: 600 }).where(eq(schema.teams.id, "tm_a"));
      await expect(assertCanStartMeeting("tm_a")).rejects.toMatchObject({ code: "quota_exceeded", status: 402, message: "베타 시간을 다 썼어요", details: { kind: "team_minutes", limit: 10, used: 10, resetsAt: null } });
      // 다시 채우기 (문서의 명령과 같은 일)
      await getDb().update(schema.teams).set({ liveSecondsUsed: 0 }).where(eq(schema.teams.id, "tm_a"));
      await assertCanStartMeeting("tm_a");
    } finally {
      if (old === undefined) delete process.env.MEETY_TEAM_MAX_MINUTES;
      else process.env.MEETY_TEAM_MAX_MINUTES = old;
      if (store === undefined) delete process.env.MEETY_STORE;
      else process.env.MEETY_STORE = store;
    }
  });

  it("팀 한도는 서버 상한을 넘지 않는다", async () => {
    const { meetingBudgetUsd } = await import("@/server/usage");
    const { getDb, schema } = await import("@/server/db");
    const { eq } = await import("drizzle-orm");
    expect(await meetingBudgetUsd("tm_a")).toBe(1);
    await getDb().update(schema.teams).set({ limitMeetingCostUsd: 999 }).where(eq(schema.teams.id, "tm_a"));
    expect(await meetingBudgetUsd("tm_a")).toBe(5);
  });

  it("바로 시작(quick): 참석자는 계정 있는 팀원 모두, 호스트는 만든 사람, 자료는 보관한 것 빼고 모두, 미티 설정은 팀 기본값", async () => {
    const { requireMember } = await import("@/server/authz");
    const { createMeeting } = await import("@/server/meetings");
    const { getDb, schema } = await import("@/server/db");
    const { eq } = await import("drizzle-orm");
    const db = getDb();
    // 녹취에서 자동으로 생긴 계정 없는 멤버("화자 1")는 참석자로 넣지 않는다
    await db.insert(schema.members).values({ id: "m_a_temp", teamId: "tm_a", name: "화자 1", role: "member" });
    await db.insert(schema.docs).values([
      { teamId: "tm_a", id: "d_q1", kind: "doc", connector: "upload", title: "기획서" },
      { teamId: "tm_a", id: "d_q2", kind: "doc", connector: "upload", title: "보관함", status: "gone" },
    ]);
    const acc = await requireMember(new Headers({ cookie: b.cookie }), "tm_a");
    // 팀 기본값 없음: 새 팀 기본 (안건 없음)
    const m0 = await createMeeting(acc, { title: "11월 14일 (토) 오후 3:20 회의", quick: true });
    expect(m0.prep).toMatchObject({ agenda: [], participants: ["에이", "비"], host: "비", docIds: ["d_q1"], mode: "decision", participation: 5 });
    expect(m0.status).toBe("planned");
    // 팀 기본값이 있으면 그 값 (지난 회의 값이 아니라)
    await db.update(schema.teams).set({ meetyDefaults: { mode: "brainstorm", participation: 9, roles: { suggest: false }, updatedAt: new Date(0).toISOString() } }).where(eq(schema.teams.id, "tm_a"));
    const m1 = await createMeeting(acc, { title: "둘째", quick: true });
    expect(m1.prep).toMatchObject({ mode: "brainstorm", participation: 9, roles: { suggest: false } });
    await db.update(schema.teams).set({ meetyDefaults: null }).where(eq(schema.teams.id, "tm_a"));
  });
});
