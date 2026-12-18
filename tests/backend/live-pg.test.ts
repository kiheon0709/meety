// MEETY_STORE=postgres: 새 화면에서 잡은 회의(planned)를 /api/live/start가 meetingId로 이어받아 live로 바꾸고,
// 끝나면 processing을 거쳐 done이 되며 결과가 /api/v1/.../result에 나온다. 두뇌와 정리 모델은 가짜(라우터 setLlm).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { z } from "zod";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { call, pgReady, resetDb, signUp } from "./pg";

// 올린 자료 원본과 사실 캐시는 시험 폴더에
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "live-pg-"));
process.env.MEETY_UPLOAD_DIR = path.join(tmp, "uploads");
process.env.GALPI_INGEST_DIR = path.join(tmp, "ingest");

const saved = { store: process.env.MEETY_STORE, auto: process.env.LIVE_AUTO_PROCESS, auth: process.env.LIVE_AUTH };
const calls: { role: string; model: string; user: string }[] = [];

// 정리 단계는 choice(모델 하나)로 부른다: haiku 주제, opus 변화 뽑기와 브리핑, sonnet 검수. 회의 중 두뇌 부름은 빈 답
async function fakeLlm(role: string, input: { system: string[]; user: string; schema?: z.ZodType; choice?: unknown }) {
  const id = (input.choice as { id?: string } | undefined)?.id ?? "";
  calls.push({ role, model: id, user: input.user });
  let out: unknown = "";
  if (id === "haiku-5.5" && role === "summarize") out = { topics: ["시연 일정"], participants: ["기헌", "준영"], one_line: "시연은 금요일로 정했다" };
  else if (id === "opus-5.5" && role === "extract") {
    const fri = input.user.includes("금요일");
    out = {
      commits: fri
        ? [
            {
              message: "시연 날짜를 금요일로 정함",
              needs_review: false,
              review_reason: null,
              confidence: 0.9,
              changes: [{ op: "add", node_id: null, node: { type: "decision", title: "시연은 금요일", body: "둘이 동의함", topic: "시연 일정", owner: null, status: "agreed", due: null }, patch: null, source_idxs: [1, 2], reason: "합의" }],
            },
            {
              message: "준영이 영상 편집을 맡음",
              needs_review: false,
              review_reason: null,
              confidence: 0.9,
              changes: [{ op: "add", node_id: null, node: { type: "action", title: "영상 편집", body: "", topic: "시연 일정", owner: "준영", status: "open", due: "2026-11-13" }, patch: null, source_idxs: [3], reason: "담당" }],
            },
          ]
        : [],
    };
  } else if ((id === "sonnet-5.5" || (!id && input.schema)) && role === "verify") out = { drops: [], review_overrides: [] }; // 회의 끝 검수: 11/10부터 기본은 라우팅 표 summarize 줄(choice 없음)
  else if ((id === "opus-5.5" || id === "sonnet-5.5") && role === "summarize") out = "- 시연은 금요일\n- 준영: 영상 편집"; // 브리핑: 11/10부터 Sonnet (BRIEF_MODEL)
  else if (input.schema) {
    // 회의 중 두뇌 (watch 등): 아무것도 안 찾음
    try {
      out = input.schema.parse({});
    } catch {
      throw new Error("가짜 모델: 이 부름은 답하지 않음");
    }
  }
  const text = typeof out === "string" ? out : JSON.stringify(out);
  return { text, out, stat: { role, model: id || "fake", ms: 1, input: 100, output: 10, cacheRead: 0, cacheWrite: 0, cost: id || (role === "verify" && input.schema) ? 0.01 : 0 } }; // 회의 끝 검수는 라우팅 줄로(choice 없음)
}

async function waitStatus(teamId: string, meetingId: string, want: string[], ms = 10_000) {
  const { getDb, schema } = await import("@/server/db");
  const { eq } = await import("drizzle-orm");
  const t0 = Date.now();
  for (;;) {
    const [r] = await getDb().select({ status: schema.meetings.status, error: schema.meetings.error }).from(schema.meetings).where(eq(schema.meetings.id, meetingId));
    if (want.includes(r.status)) return r;
    if (Date.now() - t0 > ms) throw new Error(`회의 상태가 ${r.status}에서 안 바뀜 ${r.error ?? ""}`);
    await new Promise((res) => setTimeout(res, 50));
  }
}

describe.skipIf(!pgReady)("MEETY_STORE=postgres 회의 시작부터 정리까지", () => {
  let owner: { cookie: string };
  let teamId: string;
  let errored = "";

  beforeAll(async () => {
    await resetDb();
    process.env.MEETY_STORE = "postgres";
    delete process.env.LIVE_AUTO_PROCESS;
    delete process.env.LIVE_AUTH;
    const { setLlm } = await import("@/lib/live/llm");
    setLlm(fakeLlm as never);
    owner = await signUp("live-owner@example.com", "기헌");
    const t = await call((await import("@/app/api/v1/teams/route")).POST, { cookie: owner.cookie, body: { name: "실시간팀" } });
    teamId = t.json.id;
  });
  afterAll(async () => {
    const { setLlm } = await import("@/lib/live/llm");
    setLlm(null);
    (await import("@/lib/live/meeting")).shutdownMeetings();
    for (const [k, v] of [["MEETY_STORE", saved.store], ["LIVE_AUTO_PROCESS", saved.auto], ["LIVE_AUTH", saved.auth]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await (await import("@/server/db")).closeDb();
  });

  const start = async (cookie: string, body: Record<string, unknown>) =>
    call((await import("@/app/api/live/start/route")).POST, { cookie, path: "/api/live/start", body: { spaceId: teamId, title: "시연 회의", agenda: [], intensity: "mid", participants: ["기헌", "준영"], ...body } });

  it("잡아 둔 회의를 이어받아 live → processing → done, 결과와 사용량이 새 API에 나온다", async () => {
    const planned = await call((await import("@/app/api/v1/teams/[teamId]/meetings/route")).POST, { cookie: owner.cookie, params: { teamId }, body: { title: "시연 회의" } });
    expect(planned.status).toBe(201);
    const meetingId: string = planned.json.id;
    expect(planned.json.status).toBe("planned");

    const r = await start(owner.cookie, { meetingId });
    expect(r.status).toBe(200);
    expect(r.json.meetingId).toBe(meetingId); // 두뇌 회의 id = 회의 행 id
    const status = (await import("@/app/api/v1/teams/[teamId]/meetings/[meetingId]/status/route")).GET;
    expect((await call(status, { cookie: owner.cookie, params: { teamId, meetingId } })).json.status).toBe("live");

    const live = await import("@/lib/live/meeting");
    const m = live.getMeeting(meetingId)!;
    const lines: [string, string][] = [
      ["기헌", "시연은 금요일에 하죠."],
      ["준영", "좋아요, 금요일로 해요."],
      ["준영", "영상 편집은 제가 다음 주 금요일까지 할게요."],
    ];
    lines.forEach(([speaker, text], i) => live.onUtterance(m, { id: i + 1, t0: i * 3, t1: i * 3 + 2, text, speaker }));
    const end = await live.endMeeting(m);
    expect(end.sessionId).toBe(meetingId);

    const done = await waitStatus(teamId, meetingId, ["done", "error"]);
    expect(done).toEqual({ status: "done", error: null });

    const res = await call((await import("@/app/api/v1/teams/[teamId]/meetings/[meetingId]/result/route")).GET, { cookie: owner.cookie, params: { teamId, meetingId } });
    expect(res.status).toBe(200);
    expect(res.json.oneLine).toBe("시연은 금요일로 정했다");
    expect(res.json.topics).toEqual(["시연 일정"]);
    expect(res.json.decisions.map((d: { node: { title: string } }) => d.node.title)).toEqual(["시연은 금요일"]);
    expect(res.json.actions).toMatchObject([{ title: "영상 편집", owner: "준영", due: "2026-11-13", status: "open" }]);

    const utts = await call((await import("@/app/api/v1/teams/[teamId]/meetings/[meetingId]/utterances/route")).GET, { cookie: owner.cookie, params: { teamId, meetingId } });
    expect(utts.json.items.map((u: { text: string }) => u.text)).toEqual(lines.map((l) => l[1]));

    // 화자 "준영"은 계정 없는 멤버로 생긴다
    const ms = await call((await import("@/app/api/v1/teams/[teamId]/members/route")).GET, { cookie: owner.cookie, params: { teamId } });
    expect(ms.json.items.map((x: { name: string }) => x.name).sort()).toEqual(["기헌", "준영"]);

    // 정리 모델 부름마다 팀 사용량이 남는다: 주제, 변화 뽑기, 검수는 post_meeting, 브리핑은 briefing
    const { getDb, schema } = await import("@/server/db");
    const { eq } = await import("drizzle-orm");
    const usage = await getDb().select().from(schema.usageEvents).where(eq(schema.usageEvents.teamId, teamId));
    expect(usage.filter((u) => u.kind === "post_meeting" && u.meetingId === meetingId)).toHaveLength(3);
    expect(usage.filter((u) => u.kind === "briefing")).toHaveLength(1);
    expect(usage.every((u) => u.costUsd === 0.01)).toBe(true);
    // 단계별 비용이 회의 사용량에 남는다 (sqlite 판과 같게, 11/10)
    const [mt] = await getDb().select({ usage: schema.meetings.usage }).from(schema.meetings).where(eq(schema.meetings.id, meetingId));
    expect((mt.usage as { stages?: Record<string, number> }).stages).toEqual({ topics: 0.01, extract: 0.01, verify: 0.01, briefing: 0.01 });

    // 브리핑과 소식
    const brief = await call((await import("@/app/api/v1/teams/[teamId]/briefing/route")).GET, { cookie: owner.cookie, params: { teamId } });
    expect(brief.json).toMatchObject({ state: "fresh", content: "- 시연은 금요일\n- 준영: 영상 편집" });
  });

  it("다음 회의는 두뇌가 Postgres 기록을 읽고 시작한다 (회의 시작 묶음)", async () => {
    const r = await start(owner.cookie, {});
    expect(r.status).toBe(200);
    const live = await import("@/lib/live/meeting");
    const m = live.getMeeting(r.json.meetingId)!;
    const nodes = [...m.ctx.nodes.values()];
    expect(nodes.map((n) => n.title).sort()).toEqual(["시연은 금요일", "영상 편집"]);
    const dec = nodes.find((n) => n.title === "시연은 금요일")!;
    expect(dec.quote).toBe("기헌: 시연은 금요일에 하죠.");
    expect(dec.meeting).toBe("시연 회의");
    expect(dec.heldAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(m.ctx.text).toContain("프로젝트: 실시간팀");
    // 말 없이 끝나면 live로 남지 않는다
    await live.endMeeting(m);
    expect((await waitStatus(teamId, r.json.meetingId, ["done"])).status).toBe("done");
  });

  it("새 API로 올린 자료(doc_facts)를 회의 중 두뇌가 근거로 본다 (설계 6단계)", async () => {
    const { setDocExtractor, docJobs } = await import("@/server/docs");
    setDocExtractor(async () => ({
      facts: [
        { chunk: 0, kind: "decision", text: "시연 날짜는 11월 28일 토요일로 정했다", quote: "시연은 11월 28일 토요일", keys: ["시연 일정"] },
        { chunk: 0, kind: "number", text: "베타 팀은 10개다", quote: "베타 팀 10개", keys: [] },
      ] as never,
      usage: { model: "fake", input_tokens: 10, output_tokens: 5, cost_usd: 0.01, ms: 1, calls: 1 },
    }));
    try {
      const f = new FormData();
      f.set("file", new File(["# 시연 계획\n\n시연은 11월 28일 토요일. 베타 팀 10개.\n"], "시연계획.md", { type: "text/markdown" }));
      const up = await call((await import("@/app/api/v1/teams/[teamId]/docs/route")).POST, { cookie: owner.cookie, params: { teamId }, body: f });
      expect(up.status).toBe(202);
      await Promise.all(docJobs.values());
      const docId: string = up.json.id;

      // 회의 준비 기본값: 지난 회의 뒤에 올린 자료는 켜져 있다
      const pd = await call((await import("@/app/api/v1/teams/[teamId]/meetings/prep-defaults/route")).GET, { cookie: owner.cookie, params: { teamId } });
      expect(pd.json.prep.docIds).toContain(docId);

      // 남의 팀 자료 id는 걸러진다
      const r = await start(owner.cookie, { docIds: [docId, "dc_남의것"] });
      expect(r.status).toBe(200);
      const live = await import("@/lib/live/meeting");
      const m = live.getMeeting(r.json.meetingId)!;
      expect(m.docIds).toEqual([docId]);
      expect([...m.ctx.facts.values()].map((x) => x.text)).toEqual(["시연 날짜는 11월 28일 토요일로 정했다", "베타 팀은 10개다"]);
      expect(m.ctx.docTitles.get(docId)).toBe("시연계획");
      expect(m.ctx.text).toContain("## 자료에 적힌 사실");
      expect(m.ctx.text).toContain("시연 날짜는 11월 28일 토요일로 정했다");
      // 사실이 많을 때 쓰는 발화마다 찾기도 이 자료에서
      const { searchFacts, docsForSpace } = await import("@/lib/live/docs");
      expect(searchFacts("시연 날짜를 다음 주 금요일로 하죠", m.docIds, 1)[0]?.text).toBe("시연 날짜는 11월 28일 토요일로 정했다");
      expect(docsForSpace(teamId).map((d) => d.id)).toEqual([docId]);
      await live.endMeeting(m);
      await waitStatus(teamId, r.json.meetingId, ["done"]);
    } finally {
      setDocExtractor(undefined);
    }
  });

  it("끝난 회의는 다시 못 열고(409), 다른 팀 회의 id나 다른 팀 사람은 404", async () => {
    const { getDb, schema } = await import("@/server/db");
    const { eq } = await import("drizzle-orm");
    const [doneRow] = await getDb().select({ id: schema.meetings.id }).from(schema.meetings).where(eq(schema.meetings.status, "done")).limit(1);
    const again = await start(owner.cookie, { meetingId: doneRow.id });
    expect(again.status).toBe(409);

    const other = await signUp("live-other@example.com", "남");
    const ot = await call((await import("@/app/api/v1/teams/route")).POST, { cookie: other.cookie, body: { name: "남의팀" } });
    const op = await call((await import("@/app/api/v1/teams/[teamId]/meetings/route")).POST, { cookie: other.cookie, params: { teamId: ot.json.id }, body: { title: "남의 회의" } });
    // 우리 팀으로 남의 회의 id
    expect((await start(owner.cookie, { meetingId: op.json.id })).status).toBe(404);
    // 남이 우리 팀 회의를 열려고 하면
    expect((await start(other.cookie, {})).status).toBe(404);
    // 남의 회의는 그대로 planned
    const [row] = await getDb().select({ status: schema.meetings.status }).from(schema.meetings).where(eq(schema.meetings.id, op.json.id));
    expect(row.status).toBe("planned");
  });

  it("정리 모델이 실패하면 error로 남고 이유를 적는다", async () => {
    const { setLlm } = await import("@/lib/live/llm");
    setLlm((async (role: string, input: { choice?: { id?: string } }) => {
      if (input.choice?.id === "opus-5.5") throw new Error("모델 연결 끊김");
      return fakeLlm(role, input as never);
    }) as never);
    try {
      const r = await start(owner.cookie, {});
      const live = await import("@/lib/live/meeting");
      const m = live.getMeeting(r.json.meetingId)!;
      live.onUtterance(m, { id: 1, t0: 0, t1: 2, text: "이번엔 실패해 볼게요.", speaker: "기헌" });
      await live.endMeeting(m);
      const row = await waitStatus(teamId, r.json.meetingId, ["error", "done"]);
      expect(row.status).toBe("error");
      expect(row.error).toContain("모델 연결 끊김");
      errored = r.json.meetingId;
    } finally {
      setLlm(fakeLlm as never);
    }
  });

  it("새 팀 회의 준비 기본 모드는 MEETY_DEFAULT_MODE로 바꾼다 (참여도도 따라온다)", async () => {
    const u = await signUp("live-mode@example.com", "새팀");
    const t = await call((await import("@/app/api/v1/teams/route")).POST, { cookie: u.cookie, body: { name: "새팀" } });
    const R = (await import("@/app/api/v1/teams/[teamId]/meetings/prep-defaults/route")).GET;
    expect((await call(R, { cookie: u.cookie, params: { teamId: t.json.id } })).json.prep).toMatchObject({ mode: "decision", participation: 5 });
    process.env.MEETY_DEFAULT_MODE = "brainstorm";
    try {
      expect((await call(R, { cookie: u.cookie, params: { teamId: t.json.id } })).json.prep).toMatchObject({ mode: "brainstorm", participation: 8 });
    } finally {
      delete process.env.MEETY_DEFAULT_MODE;
    }
  });

  it("팀 미티 목소리: 팀장만, Jiwoo와 Hyunwoo만. 작업자가 읽는 값", async () => {
    const R = (await import("@/app/api/v1/teams/[teamId]/route")).PATCH;
    expect((await call((await import("@/app/api/v1/teams/[teamId]/route")).GET, { cookie: owner.cookie, params: { teamId } })).json.settings.voice).toBeNull();
    expect((await call(R, { method: "PATCH", cookie: owner.cookie, params: { teamId }, body: { voice: "Nina" } })).status).toBe(400);
    const r = await call(R, { method: "PATCH", cookie: owner.cookie, params: { teamId }, body: { voice: "Hyunwoo" } });
    expect(r.json.settings.voice).toBe("Hyunwoo");
    const { teamTtsVoice } = await import("@/server/voices");
    expect(await teamTtsVoice(teamId)).toBe("Hyunwoo");
    await call(R, { method: "PATCH", cookie: owner.cookie, params: { teamId }, body: { voice: null } });
    expect(await teamTtsVoice(teamId)).toBeUndefined();
  });

  it("실패했거나 15분 넘게 멈춘 정리는 다시 돌릴 수 있다. 막 끝난 정리 중 회의는 409", async () => {
    const R = (await import("@/app/api/v1/teams/[teamId]/meetings/[meetingId]/reprocess/route")).POST;
    const again = await call(R, { method: "POST", cookie: owner.cookie, params: { teamId, meetingId: errored } });
    expect(again.status).toBe(202);
    const row = await waitStatus(teamId, errored, ["done", "error"]);
    expect(row).toEqual({ status: "done", error: null });
    // 정리 중(작업자가 다시 떠서 멈춤): 끝난 지 얼마 안 됐으면 기다리라고, 15분 넘으면 다시
    const { getDb, schema } = await import("@/server/db");
    const { eq } = await import("drizzle-orm");
    await getDb().update(schema.meetings).set({ status: "processing", endedAt: new Date() }).where(eq(schema.meetings.id, errored));
    expect((await call(R, { method: "POST", cookie: owner.cookie, params: { teamId, meetingId: errored } })).status).toBe(409);
    await getDb().update(schema.meetings).set({ endedAt: new Date(Date.now() - 16 * 60_000) }).where(eq(schema.meetings.id, errored));
    expect((await call(R, { method: "POST", cookie: owner.cookie, params: { teamId, meetingId: errored } })).status).toBe(202);
    expect((await waitStatus(teamId, errored, ["done", "error"])).status).toBe("done");
    // 이미 끝난 회의는 409
    expect((await call(R, { method: "POST", cookie: owner.cookie, params: { teamId, meetingId: errored } })).status).toBe(409);
  });
});
