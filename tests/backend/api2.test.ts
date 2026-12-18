// 2차 API: 투표, 되돌리기, 할 일 고치기, 브리핑, 소식, 알림
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call, pgReady, resetDb, signUp } from "./pg";

const R = {
  votes: () => import("@/app/api/v1/teams/[teamId]/commits/[commitId]/votes/route"),
  revert: () => import("@/app/api/v1/teams/[teamId]/commits/[commitId]/revert/route"),
  todo: () => import("@/app/api/v1/teams/[teamId]/todos/[nodeId]/route"),
  briefing: () => import("@/app/api/v1/teams/[teamId]/briefing/route"),
  feed: () => import("@/app/api/v1/teams/[teamId]/feed/route"),
  notes: () => import("@/app/api/v1/notifications/route"),
  read: () => import("@/app/api/v1/notifications/read/route"),
  decisions: () => import("@/app/api/v1/teams/[teamId]/decisions/route"),
  decision: () => import("@/app/api/v1/teams/[teamId]/decisions/[nodeId]/route"),
  team: () => import("@/app/api/v1/teams/[teamId]/route"),
};

describe.skipIf(!pgReady)("/api/v1 2차", () => {
  let ki: { cookie: string; userId: string };
  let jy: { cookie: string; userId: string };
  let bo: { cookie: string; userId: string };
  const A = "tm_a";
  const B = "tm_b";

  beforeAll(async () => {
    await resetDb();
    ki = await signUp("ki2@example.com", "기헌");
    jy = await signUp("jy2@example.com", "준영");
    bo = await signUp("bo2@example.com", "보라");
    const { getDb, schema } = await import("@/server/db");
    const db = getDb();
    await db.insert(schema.teams).values([{ id: A, name: "A" }, { id: B, name: "B" }]);
    await db.insert(schema.members).values([
      { id: "m_ki", teamId: A, userId: ki.userId, name: "기헌", role: "owner" },
      { id: "m_jy", teamId: A, userId: jy.userId, name: "준영", role: "member" },
      { id: "m_bo", teamId: B, userId: bo.userId, name: "보라", role: "owner" },
    ]);
    const { seedTeamData } = await import("./fixtures");
    await seedTeamData(A, "m_ki", "a");
    await seedTeamData(B, "m_bo", "b");
    // 확인 대기 기록 두 개: 결정 바꾸기(c2), 새 의견(c3)
    await db.insert(schema.commits).values([
      {
        id: "a_c2",
        teamId: A,
        meetingId: "a_mt1",
        seq: 2,
        message: "출시를 1월로",
        status: "pending",
        needsReview: true,
        changes: [{ op: "supersede", node_id: "D1", new_node_id: "D2", node: { type: "decision", title: "출시는 1월", body: "", topic: "출시", owner: null, status: "agreed" }, source_ids: [], reason: "바뀜" }],
      },
      {
        id: "a_c3",
        teamId: A,
        meetingId: "a_mt1",
        seq: 3,
        message: "새 의견",
        status: "pending",
        needsReview: true,
        changes: [{ op: "add", node_id: "C1", node: { type: "claim", title: "베타 먼저", body: "", topic: "출시", owner: "준영", status: "open" }, source_ids: [], reason: "제안" }],
      },
    ]);
    const { rebuildHead } = await import("@/server/ledger");
    await db.transaction((tx) => rebuildHead(tx, A));
  });
  afterAll(async () => (await import("@/server/db")).closeDb());

  it("HEAD 다시 만들기: 확인 대기 기록도 보이되 표시가 붙는다", async () => {
    const r = await call((await R.decisions()).GET, { cookie: ki.cookie, params: { teamId: A } });
    const by = Object.fromEntries(r.json.items.map((n: { id: string }) => [n.id, n]));
    expect(by.D1).toMatchObject({ status: "superseded", supersededBy: "D2", reviewPending: true });
    expect(by.D2).toMatchObject({ title: "출시는 1월", supersedes: "D1", reviewPending: true });
    expect(by.C1).toMatchObject({ status: "open", reviewPending: true });
  });

  it("브리핑: 없으면 none, 있으면 fresh", async () => {
    expect((await call((await R.briefing()).GET, { cookie: jy.cookie, params: { teamId: A } })).json).toEqual({ state: "none", content: null, headCommitId: null, createdAt: null });
    const { getDb, schema } = await import("@/server/db");
    await getDb().insert(schema.briefings).values({ teamId: A, headCommitId: "a_c1", content: "# 다음 회의" });
    expect((await call((await R.briefing()).GET, { cookie: jy.cookie, params: { teamId: A } })).json).toMatchObject({ state: "fresh", content: "# 다음 회의" });
  });

  it("투표: 동의 하나면 확정, 반대 하나면 빠지고 다른 멤버에게 알림, 브리핑은 stale", async () => {
    const v = await R.votes();
    const ok = await call(v.POST, { cookie: jy.cookie, params: { teamId: A, commitId: "a_c2" }, body: { vote: "approve" } });
    expect(ok.json).toEqual({ verdict: "applied", needed: 1, approves: 1, rejects: 0 });
    const no = await call(v.POST, { cookie: jy.cookie, params: { teamId: A, commitId: "a_c3" }, body: { vote: "reject", note: "아직 일러요" } });
    expect(no.json.verdict).toBe("rejected");
    const ns = await call((await R.decisions()).GET, { cookie: ki.cookie, params: { teamId: A } });
    const by = Object.fromEntries(ns.json.items.map((n: { id: string }) => [n.id, n]));
    expect(by.D2.reviewPending).toBe(false);
    expect(by.C1).toBeUndefined();
    expect((await call((await R.briefing()).GET, { cookie: jy.cookie, params: { teamId: A } })).json.state).toBe("stale");
    // 반대 알림은 기헌에게만 (낸 사람 빼고)
    const kn = await call((await R.notes()).GET, { cookie: ki.cookie });
    expect(kn.json.unread).toBe(1);
    expect(kn.json.items[0]).toMatchObject({ teamId: A, kind: "voted", actor: { memberId: "m_jy", name: "준영" }, ref: { type: "commit", id: "a_c3" }, detail: "아직 일러요", readAt: null });
    expect((await call((await R.notes()).GET, { cookie: jy.cookie })).json.unread).toBe(0);
    // 남의 알림 id로 읽음 처리해도 바뀌지 않는다
    expect((await call((await R.read()).POST, { cookie: jy.cookie, body: { ids: [kn.json.items[0].notificationId] } })).status).toBe(204);
    expect((await call((await R.notes()).GET, { cookie: ki.cookie, path: "/x?unread=1" })).json.items).toHaveLength(1);
    await call((await R.read()).POST, { cookie: ki.cookie, body: {} });
    const after = await call((await R.notes()).GET, { cookie: ki.cookie, path: "/x?unread=1" });
    expect(after.json).toEqual({ items: [], unread: 0 });
  });

  it("투표 막기: 확인 필요 없는 기록 409, 없는 기록 404, 표 칸 검사 400", async () => {
    const v = await R.votes();
    expect((await call(v.POST, { cookie: jy.cookie, params: { teamId: A, commitId: "a_c1" }, body: { vote: "approve" } })).status).toBe(409);
    expect((await call(v.POST, { cookie: jy.cookie, params: { teamId: A, commitId: "nope" }, body: { vote: "approve" } })).status).toBe(404);
    expect((await call(v.POST, { cookie: jy.cookie, params: { teamId: A, commitId: "a_c2" }, body: { vote: "maybe" } })).status).toBe(400);
  });

  it("팀장만 모드: 멤버 표는 세지 않는다", async () => {
    const { getDb, schema } = await import("@/server/db");
    const { eq } = await import("drizzle-orm");
    await getDb().update(schema.teams).set({ approvalMode: "deciders" }).where(eq(schema.teams.id, A));
    await getDb().insert(schema.commits).values({ id: "a_c4", teamId: A, meetingId: "a_mt1", seq: 4, message: "기한 당김", status: "pending", needsReview: true, changes: [] });
    const v = await R.votes();
    expect((await call(v.POST, { cookie: jy.cookie, params: { teamId: A, commitId: "a_c4" }, body: { vote: "approve" } })).json).toMatchObject({ verdict: "pending", approves: 0 });
    expect((await call(v.POST, { cookie: ki.cookie, params: { teamId: A, commitId: "a_c4" }, body: { vote: "approve" } })).json).toMatchObject({ verdict: "applied", approves: 1 });
    await getDb().update(schema.teams).set({ approvalMode: "any" }).where(eq(schema.teams.id, A));
  });

  it("되돌리기: 팀장만, 되돌리면 HEAD에서 빠지고 취소하면 돌아온다", async () => {
    const rv = await R.revert();
    expect((await call(rv.POST, { cookie: jy.cookie, params: { teamId: A, commitId: "a_c2" } })).status).toBe(403);
    const r = await call(rv.POST, { cookie: ki.cookie, params: { teamId: A, commitId: "a_c2" } });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ id: "a_c2", reverted: true });
    let ns = await call((await R.decisions()).GET, { cookie: ki.cookie, params: { teamId: A } });
    let by = Object.fromEntries(ns.json.items.map((n: { id: string }) => [n.id, n]));
    expect(by.D2).toBeUndefined();
    expect(by.D1.status).toBe("agreed");
    expect((await call(rv.POST, { cookie: ki.cookie, params: { teamId: A, commitId: "a_c2" } })).status).toBe(409);
    expect((await call(rv.POST, { cookie: ki.cookie, params: { teamId: A, commitId: "a_c2" }, body: { undo: true } })).json.reverted).toBe(false);
    ns = await call((await R.decisions()).GET, { cookie: ki.cookie, params: { teamId: A } });
    by = Object.fromEntries(ns.json.items.map((n: { id: string }) => [n.id, n]));
    expect(by.D1.status).toBe("superseded");
    expect((await call(rv.POST, { cookie: ki.cookie, params: { teamId: A, commitId: "a_c2" }, body: { undo: "yes" } })).status).toBe(400);
  });

  it("할 일 고치기: 사람이 한 기록으로 남고 근거는 회의 밖 논의 발화", async () => {
    const t = await R.todo();
    const r = await call(t.PATCH, { method: "PATCH", cookie: jy.cookie, params: { teamId: A, nodeId: "A1" }, body: { status: "done", owner: "기헌", due: "2026-11-25", note: "배포함" } });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ id: "A1", status: "done", owner: "기헌", due: "2026-11-25" });
    const d = await call((await R.decision()).GET, { cookie: jy.cookie, params: { teamId: A, nodeId: "A1" } });
    const last = d.json.history.at(-1);
    expect(last).toMatchObject({ author: { memberId: "m_jy", name: "준영" }, status: "applied", seq: 5 });
    expect(last.message).toContain("완료");
    expect(d.json.evidence.at(-1)).toMatchObject({ kind: "utterance", speaker: "준영" });
    // 바뀐 것 없으면 기록을 만들지 않는다
    await call(t.PATCH, { method: "PATCH", cookie: jy.cookie, params: { teamId: A, nodeId: "A1" }, body: { status: "done" } });
    expect((await call((await R.decision()).GET, { cookie: jy.cookie, params: { teamId: A, nodeId: "A1" } })).json.history).toHaveLength(d.json.history.length);
    expect((await call(t.PATCH, { method: "PATCH", cookie: jy.cookie, params: { teamId: A, nodeId: "D1" }, body: { status: "done" } })).status).toBe(409);
    expect((await call(t.PATCH, { method: "PATCH", cookie: jy.cookie, params: { teamId: A, nodeId: "A1" }, body: { due: "11월 25일" } })).status).toBe(400);
    expect((await call(t.PATCH, { method: "PATCH", cookie: jy.cookie, params: { teamId: A, nodeId: "ZZ" }, body: { status: "done" } })).status).toBe(404);
  });

  it("소식: 최근 것부터, 쪽 나누기", async () => {
    const f = await R.feed();
    const seen: string[] = [];
    let cursor: string | null = null;
    let first: { kind: string; actor: { name: string } } | null = null;
    do {
      const r: { json: { items: { id: string; kind: string; actor: { name: string } }[]; nextCursor: string | null } } = await call(f.GET, { cookie: jy.cookie, params: { teamId: A }, path: `/x?limit=3${cursor ? `&cursor=${cursor}` : ""}` });
      first ??= r.json.items[0];
      seen.push(...r.json.items.map((x) => x.id));
      cursor = r.json.nextCursor;
    } while (cursor);
    expect(first).toMatchObject({ kind: "manual", actor: { name: "준영" } });
    expect(seen.length).toBeGreaterThanOrEqual(8);
    expect(new Set(seen).size).toBe(seen.length);
  });

  it("다른 팀 id로 부르면 전부 404", async () => {
    const cases: [string, () => Promise<Record<string, unknown>>, string, Record<string, string>, unknown?][] = [
      ["투표", R.votes, "POST", { teamId: B, commitId: "b_c1" }, { vote: "approve" }],
      ["A 경로로 B 기록 투표", R.votes, "POST", { teamId: A, commitId: "b_c1" }, { vote: "approve" }],
      ["되돌리기", R.revert, "POST", { teamId: B, commitId: "b_c1" }],
      ["A 경로로 B 기록 되돌리기", R.revert, "POST", { teamId: A, commitId: "b_c1" }],
      ["할 일", R.todo, "PATCH", { teamId: B, nodeId: "A1" }, { status: "done" }],
      ["브리핑", R.briefing, "GET", { teamId: B }],
      ["소식", R.feed, "GET", { teamId: B }],
    ];
    for (const [label, mod, method, params, b] of cases) {
      const r = await call((await mod())[method], { method, cookie: ki.cookie, params, body: b });
      expect(r.status, label).toBe(404);
      expect(r.json.error.code, label).toBe("not_found");
    }
    // B팀 A1은 그대로 열림, B팀 기록은 안 되돌려짐
    const { getDb, schema } = await import("@/server/db");
    const { and, eq } = await import("drizzle-orm");
    const [b1] = await getDb().select().from(schema.nodes).where(and(eq(schema.nodes.teamId, B), eq(schema.nodes.id, "A1")));
    expect(b1.status).toBe("open");
    const [bc] = await getDb().select().from(schema.commits).where(eq(schema.commits.id, "b_c1"));
    expect(bc.reverted).toBe(false);
    // 알림은 로그인 필요, B팀 사람에게 A팀 알림이 안 감
    expect((await call((await R.notes()).GET)).status).toBe(401);
    expect((await call((await R.read()).POST, { body: {} })).status).toBe(401);
    expect((await call((await R.notes()).GET, { cookie: bo.cookie })).json.items.every((n: { teamId: string }) => n.teamId === B)).toBe(true);
  });
});
