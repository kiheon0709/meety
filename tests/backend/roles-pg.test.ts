// 역할 일곱 개를 받치는 저장과 내주기 (Postgres 판):
//   사설 메시지는 받는 사람만 읽는다, 리서치 카드(수치와 출처)와 기준표가 회의 기록에 남는다,
//   팀 기본값(참여도 다이얼, 모드, 역할 켜고 끄기), 회의 중 모델 호출의 쓰임별 사용량
import { describe, expect, it, beforeAll, afterAll } from "vitest";
import type * as C from "@/server/api-contract";
import type { CanvasSpec } from "@/lib/live/contract";
import type { Meeting } from "@/lib/live/meeting";
import { liveRecordFrom } from "@/lib/live/record";
import { call, pgReady, resetDb, signUp } from "./pg";

// 회의 중 카드 꼴과 계약의 꼴이 같아야 한다 (타입 검사)
const sameShape = (c: CanvasSpec): C.MeetyCanvas => c;
void sameShape;

function fakeMeeting(events: unknown[], cands: { actionId: string; kind: string }[]): Meeting {
  return { events: events.map((ev) => ({ ev })), cands, agenda: [], participants: ["기헌", "준영"], participation: 5, roles: {}, docIds: [], utts: [], cards: [] } as unknown as Meeting;
}

describe("회의 기록에 카드가 남는다 (liveRecordFrom)", () => {
  const research: CanvasSpec = { kind: "text", title: "대회 마감이 언제였지?", lines: ["대회 제출일은 11월 2일이에요.", "출처: 제출 안내 — 일정"] };
  const criteria: CanvasSpec = { kind: "compare", title: "입구", aLabel: "웹", bLabel: "봇", rows: [{ label: "입장", a: "웹부터", b: "봇 먼저" }] };

  it("카드로만 낸 리서치는 research 한 줄로, 수치와 출처 줄이 그대로", () => {
    const r = liveRecordFrom(fakeMeeting([{ type: "show", actionId: "a1", canvas: research }], [{ actionId: "a1", kind: "research" }]), []);
    expect(r.meety).toEqual([{ kind: "research", channel: "card", text: "대회 마감이 언제였지?", canvas: research }]);
  });

  it("기준표를 띄우고 손 들었으면 손들기 한 줄에 기준표가 붙는다", () => {
    const r = liveRecordFrom(
      fakeMeeting(
        [
          { type: "show", actionId: "s1", canvas: criteria },
          { type: "hand_raise", actionId: "s1", kind: "structure", preview: "두 입장을 한 줄씩 정리해 볼까요?", evidence: [] },
        ],
        [{ actionId: "s1", kind: "structure" }],
      ),
      [],
    );
    expect(r.meety).toEqual([{ kind: "structure", channel: "hand", text: "두 입장을 한 줄씩 정리해 볼까요?", evidence: [], canvas: criteria }]);
  });

  it("말 다음에 카드가 와도 한 줄, 다른 역할(피드백, 담당 빈 일, 사설)은 그대로", () => {
    const r = liveRecordFrom(
      fakeMeeting(
        [
          { type: "speak", actionId: "r2", kind: "research", text: "지난달 전환율은 2.3%예요.", sentences: [], evidence: [{ label: "10/20 회의", quote: "2.3%" }] },
          { type: "show", actionId: "r2", canvas: research },
          { type: "speak", actionId: "f1", kind: "feedback", text: "다른 안은 없었나요?", sentences: [], evidence: [] },
          { type: "hand_raise", actionId: "o1", kind: "owner_gap", preview: "이 일은 누가 맡나요?", evidence: [] },
          { type: "private", actionId: "q1", kind: "quiet_member", to: "준영", text: "준영님 생각도 듣고 싶어요", evidence: [] },
        ],
        [],
      ),
      [],
    );
    expect(r.meety.map((x) => [x.kind, x.channel, !!x.canvas])).toEqual([
      ["research", "speak", true],
      ["feedback", "speak", false],
      ["owner_gap", "hand", false],
      ["quiet_member", "private", false],
    ]);
  });
});

describe("회의 중 모델 비용을 언제 남기나 (liveStatsToRecord)", () => {
  it("작업자가 끝을 봤거나 두뇌가 끝났으면 남기고, 둘 다 아니면(옮겨 가는 중) 안 남긴다", async () => {
    const { liveStatsToRecord } = await import("@/server/usage");
    const stats = [{ role: "watch" }];
    expect(liveStatsToRecord(true, { ended: false, stats })).toBe(stats);
    expect(liveStatsToRecord(false, { ended: true, stats })).toBe(stats); // 말로 끝내고 폰이 먼저 떠난 회의 (11/10 데모에서 비용이 빠졌던 경우)
    expect(liveStatsToRecord(false, { ended: false, stats })).toBeNull();
    expect(liveStatsToRecord(true, undefined)).toBeNull(); // 두뇌가 다른 프로세스
  });

  it("앞단 결정(decideStats)은 따로 쌓여 있어도 한 번씩 붙여 남긴다. 쓰임 이름은 decide", async () => {
    const { liveStatsToRecord } = await import("@/server/usage");
    const stats = [{ role: "watch" }, { role: "speak" }];
    const decideStats = [{ role: "watch", route: "decide", meety: "shared" }];
    expect(liveStatsToRecord(true, { ended: true, stats, decideStats })).toEqual([{ role: "watch" }, { role: "speak" }, { role: "decide", route: "decide", meety: "shared" }]);
    expect(liveStatsToRecord(true, { ended: true, stats, decideStats: [] })).toBe(stats);
    expect(liveStatsToRecord(false, { ended: false, stats, decideStats })).toBeNull();
    expect(decideStats[0].role).toBe("watch"); // 두뇌가 든 기록은 안 바꾼다
  });
});

describe("회의 중 호출을 미티 역할 몫으로 (meetyRoleOf)", () => {
  it("두뇌가 단 라우팅 줄로 나누고, 줄 없는 할 말과 근거 확인은 unattributed", async () => {
    const { meetyRoleOf } = await import("@/server/usage");
    expect(meetyRoleOf({ role: "speak", route: "research" })).toBe("research");
    expect(meetyRoleOf({ role: "speak", route: "suggest" })).toBe("suggest");
    expect(meetyRoleOf({ role: "verify", route: "structure" })).toBe("structure");
    expect(meetyRoleOf({ role: "speak", route: "lead" })).toBe("answer");
    expect(meetyRoleOf({ role: "watch", route: "decide" })).toBe("shared");
    expect(meetyRoleOf({ role: "summarize", route: "state" })).toBe("shared");
    expect(meetyRoleOf({ role: "watch" })).toBe("shared");
    expect(meetyRoleOf({ role: "speak" })).toBe("unattributed");
    expect(meetyRoleOf({ role: "verify" })).toBe("unattributed");
    expect(meetyRoleOf({ role: "watch", model: "restored" })).toBe("unattributed");
  });

  it("두뇌가 단 역할 표시(meety)가 있으면 그게 먼저다. 역할 일곱과 answer, checklist, summary, shared", async () => {
    const { meetyRoleOf, MEETY_ROLE_SHARES } = await import("@/server/usage");
    expect([...MEETY_ROLE_SHARES].sort()).toEqual(["answer", "checklist", "conflict", "feedback", "owner_gap", "quiet_member", "research", "shared", "structure", "suggest", "summary", "unattributed"]);
    for (const k of MEETY_ROLE_SHARES.filter((x) => x !== "unattributed")) expect(meetyRoleOf({ role: "speak", meety: k })).toBe(k);
    expect(meetyRoleOf({ role: "verify", meety: "conflict" })).toBe("conflict"); // 전에는 unattributed
    expect(meetyRoleOf({ role: "verify", meety: "feedback" })).toBe("feedback");
    expect(meetyRoleOf({ role: "speak", route: "research", meety: "answer" })).toBe("answer"); // 부름으로 노션을 찾은 대답 (줄은 research)
    expect(meetyRoleOf({ role: "summarize", meety: "checklist" })).toBe("checklist"); // 전에는 shared
    expect(meetyRoleOf({ role: "speak", meety: "모르는 이름" })).toBe("unattributed");
    expect(meetyRoleOf({ role: "watch", model: "restored", meety: "shared" })).toBe("unattributed");
  });

  it("call()이 호출의 meety를 stat에 남긴다", async () => {
    const { call, setLlm } = await import("@/lib/live/llm");
    setLlm((async (role: string) => ({ text: "", out: "", stat: { role, model: "fake", ms: 1, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 } })) as never);
    try {
      expect((await call("verify", { meety: "feedback", system: ["x"], user: "y", maxTokens: 5 })).stat.meety).toBe("feedback");
      expect((await call("verify", { system: ["x"], user: "y", maxTokens: 5 })).stat.meety).toBeUndefined();
    } finally {
      setLlm(null);
    }
  });

  it("call()이 호출의 route를 stat에 남긴다 (두뇌 record가 그대로 쌓음)", async () => {
    const { call, setLlm } = await import("@/lib/live/llm");
    setLlm((async (role: string) => ({ text: "", out: "", stat: { role, model: "fake", ms: 1, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 } })) as never);
    try {
      expect((await call("speak", { route: "research", system: ["x"], user: "y", maxTokens: 5 } as never)).stat.route).toBe("research");
      expect((await call("speak", { system: ["x"], user: "y", maxTokens: 5 } as never)).stat.route).toBeUndefined();
    } finally {
      setLlm(null);
    }
  });
});

describe.skipIf(!pgReady)("역할 저장과 권한 (Postgres)", () => {
  let owner = "";
  let junyoung = "";
  let minji = "";
  let teamId = "";
  const R = {
    team: () => import("@/app/api/v1/teams/[teamId]/route"),
    prepDefaults: () => import("@/app/api/v1/teams/[teamId]/meetings/prep-defaults/route"),
    meetings: () => import("@/app/api/v1/teams/[teamId]/meetings/route"),
    result: () => import("@/app/api/v1/teams/[teamId]/meetings/[meetingId]/result/route"),
    usage: () => import("@/app/api/v1/teams/[teamId]/usage/route"),
  };

  beforeAll(async () => {
    await resetDb();
    owner = (await signUp("roles-owner@example.com", "기헌")).cookie;
    teamId = (await call((await import("@/app/api/v1/teams/route")).POST, { cookie: owner, body: { name: "역할팀" } })).json.id;
    const join = async (email: string, name: string) => {
      const inv = await call((await import("@/app/api/v1/teams/[teamId]/invites/route")).POST, { cookie: owner, params: { teamId }, body: {} });
      const c = (await signUp(email, name)).cookie;
      await call((await import("@/app/api/v1/invites/[token]/accept/route")).POST, { cookie: c, params: { token: inv.json.token }, body: { name } });
      return c;
    };
    junyoung = await join("roles-jy@example.com", "준영");
    minji = await join("roles-mj@example.com", "민지");
  });
  afterAll(async () => (await import("@/server/db")).closeDb());

  it("회의 뒤 결과: 사설은 받는 사람(이름, 호스트)만 보고, 리서치 카드와 기준표는 모두 본다", async () => {
    const { getDb, schema } = await import("@/server/db");
    const research = { kind: "text", title: "전환율", lines: ["지난달 전환율은 2.3%예요.", "출처: 10/20 회의"] };
    const criteria = { kind: "compare", title: "입구", aLabel: "웹", bLabel: "봇", rows: [{ label: "입장", a: "웹부터", b: "봇 먼저" }] };
    const meety: C.MeetyAction[] = [
      { kind: "conflict", channel: "speak", text: "10월 10일에 웹 중심으로 정했어요", evidence: [{ label: "10/10 회의" }] },
      { kind: "quiet_member", channel: "private", to: "준영", text: "준영님 생각도 듣고 싶어요" },
      { kind: "structure", channel: "private", to: "host", text: "소수 의견: 봇도 같이 보자는 말이 있었어요" },
      { kind: "research", channel: "card", text: "전환율", canvas: research as C.MeetyCanvas },
      { kind: "structure", channel: "hand", text: "두 입장을 정리해 볼까요?", canvas: criteria as C.MeetyCanvas },
    ];
    await getDb()
      .insert(schema.meetings)
      .values({ id: "mt_roles", teamId, title: "역할 회의", status: "done", participants: ["기헌", "준영", "민지"], topics: { topics: [], one_line: "한 줄" }, liveRecord: { participants: ["기헌", "준영", "민지"], host: "기헌", checklist: [], meety } });
    const seen = async (cookie: string) => (await call((await R.result()).GET, { cookie, params: { teamId, meetingId: "mt_roles" } })).json.meetyActions as C.MeetyAction[];
    const texts = (xs: C.MeetyAction[]) => xs.map((x) => x.text);

    expect(texts(await seen(junyoung))).toEqual(["10월 10일에 웹 중심으로 정했어요", "준영님 생각도 듣고 싶어요", "전환율", "두 입장을 정리해 볼까요?"]);
    expect(texts(await seen(owner))).toEqual(["10월 10일에 웹 중심으로 정했어요", "소수 의견: 봇도 같이 보자는 말이 있었어요", "전환율", "두 입장을 정리해 볼까요?"]);
    const mj = await seen(minji);
    expect(mj.some((x) => x.channel === "private")).toBe(false);
    expect(mj.find((x) => x.kind === "research")?.canvas).toEqual(research);
    expect(mj.find((x) => x.kind === "structure")?.canvas).toEqual(criteria);

    // 호스트가 따로 없으면 첫 참석자가 호스트
    await getDb()
      .insert(schema.meetings)
      .values({ id: "mt_roles2", teamId, title: "호스트 없음", status: "done", participants: ["민지", "기헌"], liveRecord: { participants: ["민지", "기헌"], checklist: [], meety: [meety[2]] } });
    const r2 = async (cookie: string) => (await call((await R.result()).GET, { cookie, params: { teamId, meetingId: "mt_roles2" } })).json.meetyActions.length;
    expect([await r2(minji), await r2(owner)]).toEqual([1, 0]);
  });

  it("팀 기본값: 팀장만 정하고, 다음 회의 준비에 채워지고, 그 뒤 회의 준비에서 다르게 정하면 그 값이 기본", async () => {
    const team = await R.team();
    const defaults = async () => (await call((await R.prepDefaults()).GET, { cookie: junyoung, params: { teamId } })).json.prep as C.MeetingPrep;

    expect((await call(team.PATCH, { method: "PATCH", cookie: junyoung, params: { teamId }, body: { meety: { participation: 2 } } })).status).toBe(403);
    expect((await call(team.PATCH, { method: "PATCH", cookie: owner, params: { teamId }, body: { meety: { participation: 11 } } })).status).toBe(400);
    expect((await call(team.PATCH, { method: "PATCH", cookie: owner, params: { teamId }, body: { meety: { roles: { nope: true } } } })).status).toBe(400);

    const r = await call(team.PATCH, { method: "PATCH", cookie: owner, params: { teamId }, body: { meety: { mode: "brainstorm", participation: 2, roles: { feedback: false, research: true } } } });
    expect(r.status).toBe(200);
    expect(r.json.settings.meety).toMatchObject({ mode: "brainstorm", participation: 2, roles: { feedback: false, research: true } });
    expect(await defaults()).toMatchObject({ mode: "brainstorm", participation: 2, roles: { feedback: false, research: true } });
    // 일부만 바꾸면 나머지는 그대로
    const r2 = await call(team.PATCH, { method: "PATCH", cookie: owner, params: { teamId }, body: { meety: { participation: 3 } } });
    expect(r2.json.settings.meety).toMatchObject({ mode: "brainstorm", participation: 3, roles: { feedback: false, research: true } });

    // 회의 준비에서 다르게 정하면 그 회의 값이 다음 기본
    await new Promise((res) => setTimeout(res, 5));
    await call((await R.meetings()).POST, { cookie: owner, params: { teamId }, body: { title: "다음 회의", prep: { mode: "decision", participation: 7, roles: { feedback: true } } } });
    expect(await defaults()).toMatchObject({ mode: "decision", participation: 7, roles: { feedback: true } });
    // 다시 팀 설정에서 바꾸면 그 값
    await new Promise((res) => setTimeout(res, 5));
    await call(team.PATCH, { method: "PATCH", cookie: owner, params: { teamId }, body: { meety: { participation: 1 } } });
    expect((await defaults()).participation).toBe(1);
    // null이면 팀 기본값을 지우고 지난 회의 값으로
    const cleared = await call(team.PATCH, { method: "PATCH", cookie: owner, params: { teamId }, body: { meety: null } });
    expect(cleared.json.settings.meety).toBeNull();
    expect((await defaults()).participation).toBe(7);
  });

  it("사용량: 회의 중 모델 호출이 쓰임(watch, speak, verify)마다 호출 수와 비용으로 나온다", async () => {
    const { recordLiveUsage } = await import("@/server/usage");
    const stat = (role: string, cost: number, model = "haiku-5.5") => ({ role, model, input: 100, output: 10, cacheRead: 50, cacheWrite: 0, cost });
    await recordLiveUsage(teamId, "mt_roles", [stat("watch", 0.01), stat("watch", 0.01), stat("watch", 0.02, "or:gpt-oss-120b"), stat("speak", 0.05), stat("verify", 0.004)]);
    const u = (await call((await R.usage()).GET, { cookie: junyoung, params: { teamId } })).json as C.UsageRes;
    expect(u.byRole.map((x) => [x.role, x.calls, Math.round(x.costUsd * 1000) / 1000, x.inputTokens])).toEqual([
      ["speak", 1, 0.05, 150],
      ["watch", 3, 0.04, 450],
      ["verify", 1, 0.004, 150],
    ]);
    expect(u.byKind.find((k) => k.kind === "live_model")).toMatchObject({ count: 5 });
    // 이 호출들엔 라우팅 줄이 없어서 watch는 shared, speak와 verify는 unattributed
    expect(u.byMeetyRole?.map((x) => [x.kind, x.calls])).toEqual([
      ["unattributed", 2],
      ["shared", 3],
    ]);
    // 역할 줄이 달린 회의: research, structure, answer로 나뉜다
    await recordLiveUsage(teamId, "mt_roles2", [
      { ...stat("speak", 0.03), route: "research" },
      { ...stat("verify", 0.02), route: "structure" },
      { ...stat("speak", 0.01), route: "lead" },
      { ...stat("watch", 0.005), route: "decide" },
    ]);
    const u2 = (await call((await R.usage()).GET, { cookie: junyoung, params: { teamId } })).json as C.UsageRes;
    expect(Object.fromEntries(u2.byMeetyRole!.map((x) => [x.kind, Math.round(x.costUsd * 1000) / 1000]))).toEqual({ unattributed: 0.054, shared: 0.045, research: 0.03, structure: 0.02, answer: 0.01 });
    expect(Math.round(u.used.modelCostUsd * 1000) / 1000).toBe(0.094);
    expect(u.byMeeting.find((m) => m.meetingId === "mt_roles")?.usage.modelCostUsd).toBeCloseTo(0.094, 6);
  });

  it("사용량: 역할 표시가 달린 호출은 그 역할 몫으로, 앞단 결정은 shared 몫과 decide 쓰임으로 한 번만 남는다", async () => {
    const { liveStatsToRecord, recordLiveUsage } = await import("@/server/usage");
    const usage = async () => (await call((await R.usage()).GET, { cookie: junyoung, params: { teamId } })).json as C.UsageRes;
    const share = (u: C.UsageRes, kind: string) => u.byMeetyRole!.find((x) => (x.kind as string) === kind) ?? { costUsd: 0, calls: 0 };
    const role = (u: C.UsageRes, name: string) => u.byRole.find((x) => x.role === name) ?? { costUsd: 0, calls: 0 };
    const before = await usage();
    const stat = (r: string, cost: number, meety?: string, route?: string) => ({ role: r, model: "haiku-5.5", input: 100, output: 10, cacheRead: 0, cacheWrite: 0, cost, ...(meety ? { meety } : {}), ...(route ? { route } : {}) });
    const brain = {
      ended: true,
      stats: [stat("watch", 0.01, "shared"), stat("speak", 0.02, "conflict"), stat("verify", 0.03, "conflict"), stat("verify", 0.04, "feedback"), stat("summarize", 0.05, "checklist"), stat("speak", 0.06, "answer", "research")],
      decideStats: [stat("watch", 0.001, "shared", "decide"), stat("watch", 0.001, "shared", "decide")],
    };
    await recordLiveUsage(teamId, "mt_roles2", liveStatsToRecord(false, brain)!);
    const after = await usage();
    const d = (kind: string) => [share(after, kind).calls - share(before, kind).calls, Math.round((share(after, kind).costUsd - share(before, kind).costUsd) * 1000) / 1000];
    expect(d("conflict")).toEqual([2, 0.05]);
    expect(d("feedback")).toEqual([1, 0.04]);
    expect(d("checklist")).toEqual([1, 0.05]);
    expect(d("answer")).toEqual([1, 0.06]);
    expect(d("shared")).toEqual([3, 0.012]); // watch 1 + decide 2
    expect(d("unattributed")).toEqual([0, 0]);
    // 쓰임별: decide는 따로 한 줄이고 watch 수에 안 섞인다
    expect(role(after, "decide").calls - role(before, "decide").calls).toBe(2);
    expect(role(after, "watch").calls - role(before, "watch").calls).toBe(1);
    // 합계에 decide가 한 번만 들어간다
    expect(after.used.modelCostUsd - before.used.modelCostUsd).toBeCloseTo(0.212, 6);
  });
});
