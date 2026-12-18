// /api/v1 라우트 시험: 라우트 함수를 바로 부른다 (쿠키는 Better Auth로 실제 가입해서 받음)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call, pgReady, resetDb, signUp } from "./pg";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "meety-api-"));
process.env.MEETY_UPLOAD_DIR = path.join(tmp, "uploads");
process.env.GALPI_INGEST_DIR = path.join(tmp, "ingest");

const R = {
  me: () => import("@/app/api/v1/me/route"),
  providers: () => import("@/app/api/v1/auth/providers/route"),
  teams: () => import("@/app/api/v1/teams/route"),
  team: () => import("@/app/api/v1/teams/[teamId]/route"),
  members: () => import("@/app/api/v1/teams/[teamId]/members/route"),
  member: () => import("@/app/api/v1/teams/[teamId]/members/[memberId]/route"),
  invites: () => import("@/app/api/v1/teams/[teamId]/invites/route"),
  invite: () => import("@/app/api/v1/teams/[teamId]/invites/[inviteId]/route"),
  invitePreview: () => import("@/app/api/v1/invites/[token]/route"),
  inviteAccept: () => import("@/app/api/v1/invites/[token]/accept/route"),
  meetings: () => import("@/app/api/v1/teams/[teamId]/meetings/route"),
  prep: () => import("@/app/api/v1/teams/[teamId]/meetings/prep-defaults/route"),
  meeting: () => import("@/app/api/v1/teams/[teamId]/meetings/[meetingId]/route"),
  status: () => import("@/app/api/v1/teams/[teamId]/meetings/[meetingId]/status/route"),
  result: () => import("@/app/api/v1/teams/[teamId]/meetings/[meetingId]/result/route"),
  utterances: () => import("@/app/api/v1/teams/[teamId]/meetings/[meetingId]/utterances/route"),
  decisions: () => import("@/app/api/v1/teams/[teamId]/decisions/route"),
  decision: () => import("@/app/api/v1/teams/[teamId]/decisions/[nodeId]/route"),
  comments: () => import("@/app/api/v1/teams/[teamId]/decisions/[nodeId]/comments/route"),
  commits: () => import("@/app/api/v1/teams/[teamId]/commits/route"),
  commit: () => import("@/app/api/v1/teams/[teamId]/commits/[commitId]/route"),
  docs: () => import("@/app/api/v1/teams/[teamId]/docs/route"),
  doc: () => import("@/app/api/v1/teams/[teamId]/docs/[docId]/route"),
  facts: () => import("@/app/api/v1/teams/[teamId]/docs/[docId]/facts/route"),
  voices: () => import("@/app/api/v1/teams/[teamId]/voices/route"),
  voice: () => import("@/app/api/v1/teams/[teamId]/voices/[memberId]/route"),
  usage: () => import("@/app/api/v1/teams/[teamId]/usage/route"),
  limits: () => import("@/app/api/v1/teams/[teamId]/limits/route"),
};

describe.skipIf(!pgReady)("/api/v1", () => {
  let ki: { cookie: string; userId: string }; // A팀 팀장
  let jy: { cookie: string; userId: string }; // B팀 팀장, 나중에 A팀 멤버
  let out: { cookie: string; userId: string }; // 아무 팀도 없음
  let A: string, B: string, kiMember: string, jyMemberB: string;

  beforeAll(async () => {
    await resetDb();
    ki = await signUp("ki@example.com", "기헌");
    jy = await signUp("jy@example.com", "준영");
    out = await signUp("out@example.com", "남");
  });
  afterAll(async () => {
    const { docJobs, setDocExtractor } = await import("@/server/docs");
    await Promise.all(docJobs.values());
    setDocExtractor(undefined);
    await (await import("@/server/db")).closeDb();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  // ───────── 나, 팀 ─────────

  it("providers는 로그인 없이, me는 로그인 필요", async () => {
    expect((await call((await R.providers()).GET)).json).toEqual({ emailPassword: true, google: false, passwordReset: false });
    const r = await call((await R.me()).GET);
    expect(r.status).toBe(401);
    expect(r.json.error.code).toBe("unauthorized");
  });

  it("팀 만들기 → 팀장, me에 보임", async () => {
    const r = await call((await R.teams()).POST, { cookie: ki.cookie, body: { name: "미티팀" } });
    expect(r.status).toBe(201);
    A = r.json.id;
    kiMember = r.json.myMemberId;
    expect(r.json).toMatchObject({ name: "미티팀", myRole: "owner", memberCount: 1, settings: { approvalMode: "any", discordWebhookSet: false }, limits: { perMeetingCostUsd: 1 } });
    const b = await call((await R.teams()).POST, { cookie: jy.cookie, body: { name: "다른팀", myName: "준영B" } });
    B = b.json.id;
    jyMemberB = b.json.myMemberId;
    const me = await call((await R.me()).GET, { cookie: ki.cookie });
    expect(me.json.user.email).toBe("ki@example.com");
    expect(me.json.teams.map((t: { id: string }) => t.id)).toEqual([A]);
  });

  it("요청 칸 검사 400", async () => {
    const r = await call((await R.teams()).POST, { cookie: ki.cookie, body: { name: "" } });
    expect(r.status).toBe(400);
    expect(r.json.error.code).toBe("validation");
    expect(r.json.error.details[0].path).toBe("name");
    const bad = await call((await R.teams()).POST, { cookie: ki.cookie, body: "not json{" as unknown });
    expect(bad.status).toBe(400);
  });

  it("팀 설정: 웹훅은 쓰기만, 읽을 땐 있다 없다만", async () => {
    const t = await R.team();
    const bad = await call(t.PATCH, { method: "PATCH", cookie: ki.cookie, params: { teamId: A }, body: { discordWebhook: "https://evil.example.com/x" } });
    expect(bad.status).toBe(400);
    const ok = await call(t.PATCH, { method: "PATCH", cookie: ki.cookie, params: { teamId: A }, body: { approvalMode: "count", approvalCount: 2, discordWebhook: "https://discord.com/api/webhooks/123/abc-DEF" } });
    expect(ok.json.settings).toEqual({ approvalMode: "count", approvalCount: 2, reviewHours: 48, discordWebhookSet: true, meety: null, voice: null });
    expect(JSON.stringify(ok.json)).not.toContain("discord.com");
  });

  // ───────── 멤버, 초대 ─────────

  let inviteToken = "";
  let guestId = "";
  it("계정 없는 멤버 추가, 초대 만들기와 미리 보기", async () => {
    const g = await call((await R.members()).POST, { cookie: ki.cookie, params: { teamId: A }, body: { name: "준영" } });
    expect(g.status).toBe(201);
    guestId = g.json.id;
    expect(g.json.userId).toBeNull();
    const dup = await call((await R.members()).POST, { cookie: ki.cookie, params: { teamId: A }, body: { name: "준영" } });
    expect(dup.status).toBe(409);
    const inv = await call((await R.invites()).POST, { cookie: ki.cookie, params: { teamId: A }, body: {} });
    expect(inv.status).toBe(201);
    inviteToken = inv.json.token;
    expect(inv.json.url).toBe(`http://localhost:3205/join/${inviteToken}`);
    // DB에는 해시만
    const { getDb, schema } = await import("@/server/db");
    const rows = await getDb().select().from(schema.invites);
    expect(JSON.stringify(rows)).not.toContain(inviteToken);
    const pv = await call((await R.invitePreview()).GET, { params: { token: inviteToken } });
    expect(pv.json).toMatchObject({ teamName: "미티팀", invitedBy: "기헌", role: "member", emailLocked: false, valid: true, guestMembers: [{ id: guestId, name: "준영" }] });
    expect((await call((await R.invitePreview()).GET, { params: { token: "nope" } })).status).toBe(404);
  });

  it("초대 받기: 계정 없는 멤버 자리를 이어받음, 두 번은 409", async () => {
    const acc = await R.inviteAccept();
    expect((await call(acc.POST, { params: { token: inviteToken }, body: {} })).status).toBe(401);
    const r = await call(acc.POST, { cookie: jy.cookie, params: { token: inviteToken }, body: { claimMemberId: guestId } });
    expect(r.status).toBe(200);
    expect(r.json.member).toMatchObject({ id: guestId, userId: jy.userId, email: "jy@example.com", role: "member" });
    expect((await call(acc.POST, { cookie: jy.cookie, params: { token: inviteToken }, body: {} })).status).toBe(409);
  });

  it("이메일 정한 초대는 다른 계정이 못 받고, 취소한 초대는 409", async () => {
    const inv = await call((await R.invites()).POST, { cookie: ki.cookie, params: { teamId: A }, body: { email: "someone@example.com" } });
    expect((await call((await R.inviteAccept()).POST, { cookie: out.cookie, params: { token: inv.json.token }, body: {} })).status).toBe(403);
    const del = await call((await R.invite()).DELETE, { method: "DELETE", cookie: ki.cookie, params: { teamId: A, inviteId: inv.json.invite.id } });
    expect(del.status).toBe(204);
    expect((await call((await R.invitePreview()).GET, { params: { token: inv.json.token } })).json.valid).toBe(false);
  });

  it("멤버는 초대와 팀 설정을 못 함 (403), 자기 이름은 바꿈", async () => {
    expect((await call((await R.invites()).POST, { cookie: jy.cookie, params: { teamId: A }, body: {} })).status).toBe(403);
    expect((await call((await R.team()).PATCH, { method: "PATCH", cookie: jy.cookie, params: { teamId: A }, body: { name: "x" } })).status).toBe(403);
    expect((await call((await R.member()).PATCH, { method: "PATCH", cookie: jy.cookie, params: { teamId: A, memberId: kiMember }, body: { name: "x" } })).status).toBe(403);
    const me = await call((await R.member()).PATCH, { method: "PATCH", cookie: jy.cookie, params: { teamId: A, memberId: guestId }, body: { name: "준영님" } });
    expect(me.json.name).toBe("준영님");
    expect((await call((await R.member()).PATCH, { method: "PATCH", cookie: jy.cookie, params: { teamId: A, memberId: guestId }, body: { role: "owner" } })).status).toBe(403);
  });

  it("마지막 팀장은 내려가거나 나갈 수 없음", async () => {
    expect((await call((await R.member()).PATCH, { method: "PATCH", cookie: ki.cookie, params: { teamId: A, memberId: kiMember }, body: { role: "member" } })).status).toBe(409);
    expect((await call((await R.member()).DELETE, { method: "DELETE", cookie: ki.cookie, params: { teamId: A, memberId: kiMember } })).status).toBe(409);
    const list = await call((await R.members()).GET, { cookie: jy.cookie, params: { teamId: A } });
    expect(list.json.items.map((m: { name: string }) => m.name)).toEqual(["기헌", "준영님"]);
  });

  // ───────── 회의, 결정, 자료 (시드 데이터) ─────────

  it("시드", async () => {
    const { seedTeamData } = await import("./fixtures");
    await seedTeamData(A, kiMember, "a");
    await seedTeamData(B, jyMemberB, "b");
  });

  it("회의 목록과 상세, 결과, 발화", async () => {
    const list = await call((await R.meetings()).GET, { cookie: ki.cookie, params: { teamId: A } });
    expect(list.json.items).toHaveLength(1);
    expect(list.json.items[0]).toMatchObject({ id: "a_mt1", status: "done", oneLine: "출시를 12월로 정했다", decisionCount: 1, actionCount: 1 });
    const m = await call((await R.meeting()).GET, { cookie: ki.cookie, params: { teamId: A, meetingId: "a_mt1" } });
    expect(m.json.prep).toMatchObject({ mode: "decision", participation: 6, roles: { suggest: false }, docIds: ["a_dc1"] });
    const res = await call((await R.result()).GET, { cookie: ki.cookie, params: { teamId: A, meetingId: "a_mt1" } });
    expect(res.json.decisions).toHaveLength(1);
    expect(res.json.decisions[0].evidence[0]).toMatchObject({ kind: "utterance", speaker: "기헌", quote: "출시는 12월로 하죠" });
    expect(res.json.actions).toEqual([{ nodeId: "A1", title: "배포 준비", owner: "준영", due: "2026-11-20", status: "open", review: "applied" }]);
    expect(res.json.meetyActions[0].text).toBe("지난번엔 11월이었어요");
    expect(res.json.usage).toMatchObject({ minutes: 10, totalCostUsd: 0.05 });
    const u = await call((await R.utterances()).GET, { cookie: ki.cookie, params: { teamId: A, meetingId: "a_mt1" }, path: "/x?limit=1" });
    expect(u.json.items[0].text).toBe("출시는 12월로 하죠");
    const u2 = await call((await R.utterances()).GET, { cookie: ki.cookie, params: { teamId: A, meetingId: "a_mt1" }, path: `/x?limit=1&cursor=${u.json.nextCursor}` });
    expect(u2.json.items[0].speaker).toBe("준영");
    expect(u2.json.nextCursor).toBeNull();
  });

  let planned = "";
  it("회의 잡기: 준비 기본값, 고치기, 다른 팀 자료는 거절, 취소", async () => {
    const pd = await call((await R.prep()).GET, { cookie: ki.cookie, params: { teamId: A } });
    expect(pd.json.prep).toMatchObject({ participants: ["기헌", "준영"], mode: "decision", participation: 6, docIds: ["a_dc1"] });
    expect(pd.json.carryOver).toEqual([{ nodeId: "A1", type: "action", title: "배포 준비", owner: "준영", due: "2026-11-20" }]);
    const bad = await call((await R.meetings()).POST, { cookie: ki.cookie, params: { teamId: A }, body: { title: "다음", prep: { docIds: ["b_dc1"] } } });
    expect(bad.status).toBe(400);
    const c = await call((await R.meetings()).POST, { cookie: jy.cookie, params: { teamId: A }, body: { title: "다음 회의", scheduledAt: "2026-11-12T01:00:00Z", prep: { mode: "brainstorm", agenda: [{ title: "홍보", expected: ["채널"] }] } } });
    expect(c.status).toBe(201);
    planned = c.json.id;
    expect(c.json).toMatchObject({ status: "planned", kind: "live", liveMeetingId: null, prep: { mode: "brainstorm", participation: 8, participants: ["기헌", "준영"] } });
    const p = await call((await R.meeting()).PATCH, { method: "PATCH", cookie: ki.cookie, params: { teamId: A, meetingId: planned }, body: { prep: { participants: ["기헌"], host: "기헌" } } });
    expect(p.json.prep).toMatchObject({ participants: ["기헌"], host: "기헌", mode: "brainstorm" });
    expect((await call((await R.meeting()).PATCH, { method: "PATCH", cookie: ki.cookie, params: { teamId: A, meetingId: planned }, body: { prep: { host: "없는사람" } } })).status).toBe(400);
    expect((await call((await R.meeting()).PATCH, { method: "PATCH", cookie: ki.cookie, params: { teamId: A, meetingId: "a_mt1" }, body: { title: "x" } })).status).toBe(409);
    expect((await call((await R.result()).GET, { cookie: ki.cookie, params: { teamId: A, meetingId: planned } })).status).toBe(409);
    const st = await call((await R.status()).GET, { cookie: ki.cookie, params: { teamId: A, meetingId: planned } });
    expect(st.json).toEqual({ status: "planned", processing: null });
    expect((await call((await R.meeting()).DELETE, { method: "DELETE", cookie: ki.cookie, params: { teamId: A, meetingId: planned } })).status).toBe(204);
    expect((await call((await R.meeting()).DELETE, { method: "DELETE", cookie: ki.cookie, params: { teamId: A, meetingId: planned } })).status).toBe(409);
    const list = await call((await R.meetings()).GET, { cookie: ki.cookie, params: { teamId: A }, path: "/x?status=canceled" });
    expect(list.json.items.map((m: { id: string }) => m.id)).toEqual([planned]);
  });

  it("회의 목록 쪽 나누기", async () => {
    for (let i = 0; i < 3; i++) await call((await R.meetings()).POST, { cookie: ki.cookie, params: { teamId: A }, body: { title: `쪽${i}`, scheduledAt: `2026-12-0${i + 1}T00:00:00Z` } });
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const r: { json: { items: { id: string }[]; nextCursor: string | null } } = await call((await R.meetings()).GET, { cookie: ki.cookie, params: { teamId: A }, path: `/x?limit=2${cursor ? `&cursor=${cursor}` : ""}` });
      seen.push(...r.json.items.map((m) => m.id));
      cursor = r.json.nextCursor;
    } while (cursor);
    expect(seen).toHaveLength(5);
    expect(new Set(seen).size).toBe(5);
  });

  it("결정 기록: 목록, 거르기, 항목 하나, 댓글, 커밋", async () => {
    const all = await call((await R.decisions()).GET, { cookie: ki.cookie, params: { teamId: A } });
    expect(all.json.items.map((n: { id: string }) => n.id)).toEqual(["D1", "A1"]);
    const todos = await call((await R.decisions()).GET, { cookie: ki.cookie, params: { teamId: A }, path: "/x?type=action&status=open" });
    expect(todos.json.items.map((n: { id: string }) => n.id)).toEqual(["A1"]);
    const q = await call((await R.decisions()).GET, { cookie: ki.cookie, params: { teamId: A }, path: "/x?q=%25" });
    expect(q.json.items).toHaveLength(0);
    const c = await call((await R.comments()).POST, { cookie: jy.cookie, params: { teamId: A, nodeId: "D1" }, body: { text: "좋아요" } });
    expect(c.status).toBe(201);
    expect((await call((await R.comments()).POST, { cookie: jy.cookie, params: { teamId: A, nodeId: "ZZ" }, body: { text: "x" } })).status).toBe(404);
    const d = await call((await R.decision()).GET, { cookie: ki.cookie, params: { teamId: A, nodeId: "D1" } });
    expect(d.json.node).toMatchObject({ id: "D1", title: "출시는 12월", commentCount: 1 });
    expect(d.json.history.map((h: { id: string }) => h.id)).toEqual(["a_c1"]);
    expect(d.json.history[0].author).toEqual({ memberId: null, name: "미티" });
    expect(d.json.evidence[0].quote).toBe("출시는 12월로 하죠");
    expect(d.json.comments[0]).toMatchObject({ text: "좋아요", member: { name: "준영님" }, readByMeety: false });
    const cs = await call((await R.commits()).GET, { cookie: ki.cookie, params: { teamId: A } });
    expect(cs.json.items.map((x: { id: string }) => x.id)).toEqual(["a_c1"]);
    const one = await call((await R.commit()).GET, { cookie: ki.cookie, params: { teamId: A, commitId: "a_c1" } });
    expect(one.json.changes.map((x: { node: { id: string } }) => x.node.id)).toEqual(["D1", "A1"]);
  });

  it("자료: 목록, 사실, 올리기(뒤에서 사실 뽑기), 같은 내용은 200, 보관", async () => {
    const { setDocExtractor, docJobs } = await import("@/server/docs");
    setDocExtractor(async () => ({
      facts: [{ chunk: 0, kind: "plan", text: "베타는 11월 말", quote: "베타는 11월 말", keys: [] }] as never,
      usage: { model: "fake", input_tokens: 10, output_tokens: 5, cost_usd: 0.01, ms: 1, calls: 1 },
    }));
    const list = await call((await R.docs()).GET, { cookie: ki.cookie, params: { teamId: A } });
    expect(list.json.items.map((d: { id: string; factCount: number }) => [d.id, d.factCount])).toEqual([["a_dc1", 1]]);
    expect((await call((await R.facts()).GET, { cookie: ki.cookie, params: { teamId: A, docId: "a_dc1" } })).json.items[0].text).toBe("출시 목표는 12월");
    const fd = () => {
      const f = new FormData();
      f.set("file", new File(["# 계획\n\n베타는 11월 말에 연다.\n"], "계획.md", { type: "text/markdown" }));
      return f;
    };
    const up = await call((await R.docs()).POST, { cookie: jy.cookie, params: { teamId: A }, body: fd() });
    expect(up.status).toBe(202);
    expect(up.json).toMatchObject({ title: "계획", status: "processing", connector: "upload", uploadedBy: { name: "준영님" } });
    await Promise.all(docJobs.values());
    const got = await call((await R.doc()).GET, { cookie: jy.cookie, params: { teamId: A, docId: up.json.id } });
    expect(got.json.status, JSON.stringify(got.json)).toBe("ready");
    expect(got.json.factCount).toBe(1);
    const again = await call((await R.docs()).POST, { cookie: ki.cookie, params: { teamId: A }, body: fd() });
    expect(again.status).toBe(200);
    expect(again.json.id).toBe(up.json.id);
    const bad = new FormData();
    bad.set("file", new File(["x"], "a.exe"));
    expect((await call((await R.docs()).POST, { cookie: ki.cookie, params: { teamId: A }, body: bad })).status).toBe(400);
    // 팀장이 아닌 사람은 남이 올린 자료를 보관 못 함
    expect((await call((await R.doc()).DELETE, { method: "DELETE", cookie: jy.cookie, params: { teamId: A, docId: "a_dc1" } })).status).toBe(403);
    expect((await call((await R.doc()).DELETE, { method: "DELETE", cookie: jy.cookie, params: { teamId: A, docId: up.json.id } })).status).toBe(204);
    const archived = await call((await R.docs()).GET, { cookie: ki.cookie, params: { teamId: A }, path: "/x?status=archived" });
    expect(archived.json.items.map((d: { id: string; status: string }) => [d.id, d.status])).toEqual([[up.json.id, "archived"]]);
    const u = await call((await R.usage()).GET, { cookie: ki.cookie, params: { teamId: A } });
    expect(u.json.byKind.find((k: { kind: string }) => k.kind === "doc_extract")).toMatchObject({ costUsd: 0.01, count: 1 });
  });

  it("목소리: 목록, 남의 지문은 팀장만 지움", async () => {
    const { saveVoicePrint } = await import("@/server/voices");
    await saveVoicePrint({ teamId: A, memberId: kiMember, name: "기헌", model: "ecapa", embedding: Buffer.from([1, 2, 3, 4]), seconds: 5, consentAt: new Date() });
    const v = await call((await R.voices()).GET, { cookie: jy.cookie, params: { teamId: A } });
    expect(v.json.items.find((x: { memberId: string }) => x.memberId === kiMember).voice).toMatchObject({ enrolled: true, seconds: 5, model: "ecapa" });
    expect(JSON.stringify(v.json)).not.toContain("embedding");
    expect((await call((await R.voice()).DELETE, { method: "DELETE", cookie: jy.cookie, params: { teamId: A, memberId: kiMember } })).status).toBe(403);
    expect((await call((await R.voice()).DELETE, { method: "DELETE", cookie: ki.cookie, params: { teamId: A, memberId: kiMember } })).status).toBe(204);
  });

  it("사용량과 한도", async () => {
    const u = await call((await R.usage()).GET, { cookie: jy.cookie, params: { teamId: A } });
    expect(u.json.limits).toEqual({ monthlyMeetingMinutes: 600, monthlyCostUsd: 20, perMeetingCostUsd: 1 });
    // 시드 사용량은 지금 시각에 들어갔다
    expect(u.json.byMeeting[0]).toMatchObject({ meetingId: "a_mt1", usage: { minutes: 10 } });
    expect((await call((await R.usage()).GET, { cookie: ki.cookie, params: { teamId: A }, path: "/x?month=2020-01" })).json.used.totalCostUsd).toBe(0);
    expect((await call((await R.usage()).GET, { cookie: ki.cookie, params: { teamId: A }, path: "/x?month=bad" })).status).toBe(400);
    const lim = await R.limits();
    expect((await call(lim.PATCH, { method: "PATCH", cookie: jy.cookie, params: { teamId: A }, body: { monthlyCostUsd: 5 } })).status).toBe(403);
    expect((await call(lim.PATCH, { method: "PATCH", cookie: ki.cookie, params: { teamId: A }, body: { monthlyCostUsd: 5000 } })).status).toBe(400);
    expect((await call(lim.PATCH, { method: "PATCH", cookie: ki.cookie, params: { teamId: A }, body: { monthlyCostUsd: 5 } })).json.monthlyCostUsd).toBe(5);
  });

  // ───────── 다른 팀 차단 ─────────

  it("다른 팀 id로 부르면 전부 404 (회의, 결정, 자료, 목소리, 사용량 포함)", async () => {
    // ki는 B팀 멤버가 아니다. B팀 것을 B팀 경로로 불러도, B팀 것을 A팀 경로로 불러도 404
    const cases: [string, () => Promise<Record<string, unknown>>, string, Record<string, string>, unknown?][] = [
      ["팀", R.team, "GET", { teamId: B }],
      ["팀 설정", R.team, "PATCH", { teamId: B }, { name: "x" }],
      ["멤버 목록", R.members, "GET", { teamId: B }],
      ["멤버 추가", R.members, "POST", { teamId: B }, { name: "x" }],
      ["멤버 고치기", R.member, "PATCH", { teamId: B, memberId: jyMemberB }, { name: "x" }],
      ["멤버 내보내기", R.member, "DELETE", { teamId: B, memberId: jyMemberB }],
      ["A 경로로 B 멤버", R.member, "DELETE", { teamId: A, memberId: jyMemberB }],
      ["초대 목록", R.invites, "GET", { teamId: B }],
      ["초대 만들기", R.invites, "POST", { teamId: B }, {}],
      ["회의 목록", R.meetings, "GET", { teamId: B }],
      ["회의 잡기", R.meetings, "POST", { teamId: B }, { title: "x" }],
      ["준비 기본값", R.prep, "GET", { teamId: B }],
      ["회의", R.meeting, "GET", { teamId: B, meetingId: "b_mt1" }],
      ["A 경로로 B 회의", R.meeting, "GET", { teamId: A, meetingId: "b_mt1" }],
      ["A 경로로 B 회의 고치기", R.meeting, "PATCH", { teamId: A, meetingId: "b_mt1" }, { title: "x" }],
      ["A 경로로 B 회의 취소", R.meeting, "DELETE", { teamId: A, meetingId: "b_mt1" }],
      ["회의 상태", R.status, "GET", { teamId: B, meetingId: "b_mt1" }],
      ["A 경로로 B 회의 상태", R.status, "GET", { teamId: A, meetingId: "b_mt1" }],
      ["회의 결과", R.result, "GET", { teamId: B, meetingId: "b_mt1" }],
      ["A 경로로 B 회의 결과", R.result, "GET", { teamId: A, meetingId: "b_mt1" }],
      ["발화", R.utterances, "GET", { teamId: B, meetingId: "b_mt1" }],
      ["A 경로로 B 발화", R.utterances, "GET", { teamId: A, meetingId: "b_mt1" }],
      ["결정 목록", R.decisions, "GET", { teamId: B }],
      ["결정", R.decision, "GET", { teamId: B, nodeId: "D1" }],
      ["댓글 목록", R.comments, "GET", { teamId: B, nodeId: "D1" }],
      ["댓글 쓰기", R.comments, "POST", { teamId: B, nodeId: "D1" }, { text: "x" }],
      ["커밋 목록", R.commits, "GET", { teamId: B }],
      ["커밋", R.commit, "GET", { teamId: B, commitId: "b_c1" }],
      ["A 경로로 B 커밋", R.commit, "GET", { teamId: A, commitId: "b_c1" }],
      ["자료 목록", R.docs, "GET", { teamId: B }],
      ["자료", R.doc, "GET", { teamId: B, docId: "b_dc1" }],
      ["A 경로로 B 자료", R.doc, "GET", { teamId: A, docId: "b_dc1" }],
      ["A 경로로 B 자료 보관", R.doc, "DELETE", { teamId: A, docId: "b_dc1" }],
      ["사실", R.facts, "GET", { teamId: B, docId: "b_dc1" }],
      ["A 경로로 B 사실", R.facts, "GET", { teamId: A, docId: "b_dc1" }],
      ["목소리 목록", R.voices, "GET", { teamId: B }],
      ["목소리 지우기", R.voice, "DELETE", { teamId: B, memberId: jyMemberB }],
      ["A 경로로 B 목소리 지우기", R.voice, "DELETE", { teamId: A, memberId: jyMemberB }],
      ["사용량", R.usage, "GET", { teamId: B }],
      ["한도", R.limits, "PATCH", { teamId: B }, { monthlyCostUsd: 1 }],
    ];
    for (const [label, mod, method, params, b] of cases) {
      const fn = (await mod())[method];
      const r = await call(fn, { method, cookie: ki.cookie, params, body: b });
      expect(r.status, label).toBe(404);
      expect(r.json.error.code, label).toBe("not_found");
    }
    // 404 뒤에도 B팀 것은 그대로
    const bm = await call((await R.meeting()).GET, { cookie: jy.cookie, params: { teamId: B, meetingId: "b_mt1" } });
    expect(bm.json.title).toBe("b 회의");
    expect((await call((await R.doc()).GET, { cookie: jy.cookie, params: { teamId: B, docId: "b_dc1" } })).json.status).toBe("ready");
    // B팀 노드 D1에는 A팀 댓글이 안 섞임
    expect((await call((await R.comments()).GET, { cookie: jy.cookie, params: { teamId: B, nodeId: "D1" } })).json.items).toEqual([]);
  });

  it("팀이 없는 사람은 어느 팀도 못 봄, 로그인 안 하면 401", async () => {
    expect((await call((await R.decisions()).GET, { cookie: out.cookie, params: { teamId: A } })).status).toBe(404);
    expect((await call((await R.decisions()).GET, { params: { teamId: A } })).status).toBe(401);
  });

  it("멤버 내보내기: 목록에서 사라지고, 줄은 남아 같은 이름을 다시 더하면 되살아남", async () => {
    expect((await call((await R.member()).DELETE, { method: "DELETE", cookie: ki.cookie, params: { teamId: A, memberId: guestId } })).status).toBe(204);
    expect((await call((await R.decisions()).GET, { cookie: jy.cookie, params: { teamId: A } })).status).toBe(404);
    const list = await call((await R.members()).GET, { cookie: ki.cookie, params: { teamId: A } });
    // 11/15: 빼도 새로고침하면 "계정 없는 멤버"로 다시 보였다
    expect(list.json.items.find((m: { id: string }) => m.id === guestId)).toBeUndefined();
    const teams = await call((await R.teams()).GET, { cookie: ki.cookie });
    expect(teams.json.items.find((t: { id: string }) => t.id === A).memberCount).toBe(list.json.items.length);
    const back = await call((await R.members()).POST, { cookie: ki.cookie, params: { teamId: A }, body: { name: "준영님" } });
    expect(back.status).toBe(201);
    expect(back.json.id).toBe(guestId);
    expect((await call((await R.member()).DELETE, { method: "DELETE", cookie: ki.cookie, params: { teamId: A, memberId: guestId } })).status).toBe(204);
  });
});
