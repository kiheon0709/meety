// 회의 뒤 임시 화자 고치기 (Postgres): 실시간이 넘긴 "화자 1"(speakerTemp)이 발화에 남고, 누구 말인지 고치면
// 발화 화자, 참석자, 이 회의 노드의 담당이 커밋 하나로 바뀐다. 다른 회의의 "화자 1"은 그대로. 다시 고치기, 되돌리기, 권한.
// 두뇌는 진짜(같은 프로세스), 정리 모델은 가짜
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { z } from "zod";
import { call, pgReady, resetDb, signUp } from "./pg";

const saved = { store: process.env.MEETY_STORE, auto: process.env.LIVE_AUTO_PROCESS, auth: process.env.LIVE_AUTH };

// 정리: "화자 1"이 맡겠다고 한 할 일 하나 (담당 "화자 1")
async function fakeLlm(role: string, input: { system: string[]; user: string; schema?: z.ZodType; choice?: unknown }) {
  const id = (input.choice as { id?: string } | undefined)?.id ?? "";
  let out: unknown = "";
  if (id === "haiku-5.5" && role === "summarize") out = { topics: ["발표"], participants: ["기헌", "화자 1"], one_line: "발표 자료를 나눴다" };
  else if (id === "opus-5.5" && role === "extract")
    out = {
      commits: [
        {
          message: "화자 1이 발표 자료를 맡음",
          needs_review: false,
          review_reason: null,
          confidence: 0.9,
          changes: [{ op: "add", node_id: null, node: { type: "action", title: "발표 자료", body: "", topic: "발표", owner: "화자 1", status: "open", due: null }, patch: null, source_idxs: [2], reason: "담당" }],
        },
      ],
    };
  else if ((id === "sonnet-5.5" || (!id && input.schema)) && role === "verify") out = { drops: [], review_overrides: [] };
  else if ((id === "opus-5.5" || id === "sonnet-5.5") && role === "summarize") out = "- 발표 자료";
  else if (input.schema) {
    try {
      out = input.schema.parse({});
    } catch {
      throw new Error("가짜 모델: 답하지 않음");
    }
  }
  const text = typeof out === "string" ? out : JSON.stringify(out);
  return { text, out, stat: { role, model: id || "fake", ms: 1, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 } };
}

describe.skipIf(!pgReady)("회의 뒤 임시 화자 고치기", () => {
  let owner = "";
  let jy = "";
  let mj = "";
  let outsider = "";
  let teamId = "";
  const memberIds: Record<string, string> = {};
  const R = {
    speakers: () => import("@/app/api/v1/teams/[teamId]/meetings/[meetingId]/speakers/route"),
    utterances: () => import("@/app/api/v1/teams/[teamId]/meetings/[meetingId]/utterances/route"),
    decisions: () => import("@/app/api/v1/teams/[teamId]/decisions/route"),
  };
  const assign = async (cookie: string, meetingId: string, label: string, memberId: string | null) => call((await R.speakers()).POST, { cookie, params: { teamId, meetingId }, body: { label, memberId } });
  const owners = async () => {
    const d = await call((await R.decisions()).GET, { cookie: owner, params: { teamId }, path: `/api/v1/teams/${teamId}/decisions?type=action` });
    return (d.json.items as { id: string; owner: string | null; createdCommitId: string }[]).map((n) => n.owner).sort();
  };

  // 진짜 두뇌로 회의 하나: 기헌 한 마디, 등록 안 한 목소리(화자 1) 한 마디
  async function meeting(title: string): Promise<string> {
    const planned = await call((await import("@/app/api/v1/teams/[teamId]/meetings/route")).POST, { cookie: owner, params: { teamId }, body: { title, prep: { participants: ["기헌", "준영", "민지"] } } });
    const meetingId = planned.json.id as string;
    const r = await call((await import("@/app/api/live/start/route")).POST, { cookie: owner, path: "/api/live/start", body: { spaceId: teamId, title, agenda: [], intensity: "mid", participants: ["기헌", "준영", "민지"], meetingId } });
    expect(r.status).toBe(200);
    const live = await import("@/lib/live/meeting");
    const m = live.getMeeting(meetingId)!;
    live.onUtterance(m, { id: 1, t0: 0, t1: 2, text: "발표 자료는 누가 만들까요?", speaker: "기헌" });
    live.onUtterance(m, { id: 2, t0: 3, t1: 5, text: "제가 발표 자료 만들게요.", tempSpeaker: "화자 1" } as never);
    await live.endMeeting(m);
    const { getDb, schema } = await import("@/server/db");
    const { eq } = await import("drizzle-orm");
    for (let i = 0; i < 200; i++) {
      const [row] = await getDb().select({ status: schema.meetings.status }).from(schema.meetings).where(eq(schema.meetings.id, meetingId));
      if (row.status === "done" || row.status === "error") break;
      await new Promise((res) => setTimeout(res, 50));
    }
    return meetingId;
  }

  beforeAll(async () => {
    await resetDb();
    process.env.MEETY_STORE = "postgres";
    delete process.env.LIVE_AUTO_PROCESS;
    delete process.env.LIVE_AUTH;
    (await import("@/lib/live/llm")).setLlm(fakeLlm as never);
    owner = (await signUp("sp-owner@example.com", "기헌")).cookie;
    teamId = (await call((await import("@/app/api/v1/teams/route")).POST, { cookie: owner, body: { name: "화자팀" } })).json.id;
    const joinAs = async (email: string, name: string) => {
      const inv = await call((await import("@/app/api/v1/teams/[teamId]/invites/route")).POST, { cookie: owner, params: { teamId }, body: {} });
      const c = (await signUp(email, name)).cookie;
      await call((await import("@/app/api/v1/invites/[token]/accept/route")).POST, { cookie: c, params: { token: inv.json.token }, body: { name } });
      return c;
    };
    jy = await joinAs("sp-jy@example.com", "준영");
    mj = await joinAs("sp-mj@example.com", "민지");
    outsider = (await signUp("sp-out@example.com", "남")).cookie;
    await call((await import("@/app/api/v1/teams/route")).POST, { cookie: outsider, body: { name: "남의팀" } });
    const ms = await call((await import("@/app/api/v1/teams/[teamId]/members/route")).GET, { cookie: owner, params: { teamId } });
    for (const x of ms.json.items as { id: string; name: string }[]) memberIds[x.name] = x.id;
  }, 30_000);
  afterAll(async () => {
    (await import("@/lib/live/llm")).setLlm(null);
    (await import("@/lib/live/meeting")).shutdownMeetings();
    for (const [k, v] of [["MEETY_STORE", saved.store], ["LIVE_AUTO_PROCESS", saved.auto], ["LIVE_AUTH", saved.auth]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await (await import("@/server/db")).closeDb();
  });

  it("임시 화자가 발화에 남고, 고치면 발화, 참석자, 이 회의 담당이 바뀌고 다른 회의 \"화자 1\"은 그대로", async () => {
    const a = await meeting("발표 회의 1");
    const b = await meeting("발표 회의 2");
    const utts = await call((await R.utterances()).GET, { cookie: jy, params: { teamId, meetingId: a } });
    expect(utts.json.items.map((u: { speaker: string; speakerLabel: string | null; speakerTemp: boolean }) => [u.speaker, u.speakerLabel, u.speakerTemp])).toEqual([
      ["기헌", null, false],
      ["화자 1", "화자 1", true],
    ]);
    const list = await call((await R.speakers()).GET, { cookie: jy, params: { teamId, meetingId: a } });
    expect(list.json.items).toEqual([
      { label: "기헌", temp: false, name: "기헌", memberId: null, count: 1, samples: ["발표 자료는 누가 만들까요?"] },
      { label: "화자 1", temp: true, name: null, memberId: null, count: 1, samples: ["제가 발표 자료 만들게요."] },
    ]);
    expect(await owners()).toEqual(["화자 1", "화자 1"]);

    // 권한: 남 404, 회의 참석자(준영)는 된다
    expect((await assign(outsider, a, "화자 1", memberIds["준영"])).status).toBe(404);
    expect((await assign(jy, a, "화자 9", memberIds["준영"])).status).toBe(404);
    const r = await assign(jy, a, "화자 1", memberIds["준영"]);
    expect(r.status).toBe(200);
    expect(r.json.items[1]).toMatchObject({ label: "화자 1", temp: true, name: "준영", memberId: memberIds["준영"] });
    const after = await call((await R.utterances()).GET, { cookie: jy, params: { teamId, meetingId: a } });
    expect(after.json.items[1]).toMatchObject({ speaker: "준영", speakerLabel: "화자 1", speakerTemp: false });
    expect(await owners()).toEqual(["준영", "화자 1"]); // 회의 2의 "화자 1"은 그대로
    const { getDb, schema } = await import("@/server/db");
    const { eq } = await import("drizzle-orm");
    const [ma] = await getDb().select({ participants: schema.meetings.participants }).from(schema.meetings).where(eq(schema.meetings.id, a));
    expect(ma.participants).toEqual(["기헌", "준영"]);
    // 담당을 바꾼 커밋 하나 (소식에 남음)
    const feed = await call((await import("@/app/api/v1/teams/[teamId]/feed/route")).GET, { cookie: owner, params: { teamId } });
    expect(feed.json.items.some((x: { title: string }) => x.title.includes("화자 1 → 준영"))).toBe(true);

    // 다시 고치기: 민지로. 그때 바꾼 노드만 민지로
    expect((await assign(owner, a, "화자 1", memberIds["민지"])).status).toBe(200);
    expect(await owners()).toEqual(["민지", "화자 1"]);
    // 되돌리기
    const back = await assign(mj, a, "화자 1", null);
    expect(back.json.items[1]).toMatchObject({ name: null, memberId: null });
    expect(await owners()).toEqual(["화자 1", "화자 1"]);
    const again = await call((await R.utterances()).GET, { cookie: jy, params: { teamId, meetingId: a } });
    expect(again.json.items[1]).toMatchObject({ speaker: "화자 1", speakerTemp: true });
    const [ma2] = await getDb().select({ participants: schema.meetings.participants }).from(schema.meetings).where(eq(schema.meetings.id, a));
    expect(ma2.participants).toEqual(["기헌", "화자 1"]);
    void b;
  }, 30_000);

  it("정리 중인 회의는 409, 회의 참석자가 아닌 팀원은 403", async () => {
    const { getDb, schema } = await import("@/server/db");
    const { eq } = await import("drizzle-orm");
    const id = await meeting("발표 회의 3");
    await getDb().update(schema.meetings).set({ status: "processing" }).where(eq(schema.meetings.id, id));
    expect((await assign(owner, id, "화자 1", memberIds["준영"])).status).toBe(409);
    await getDb().update(schema.meetings).set({ status: "done", participants: ["기헌", "화자 1"], prep: { participants: ["기헌"] } }).where(eq(schema.meetings.id, id));
    expect((await assign(mj, id, "화자 1", memberIds["민지"])).status).toBe(403);
    expect((await assign(owner, id, "화자 1", memberIds["민지"])).status).toBe(200); // 팀장은 된다
  }, 30_000);
});
