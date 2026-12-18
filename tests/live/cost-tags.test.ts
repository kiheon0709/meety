// 역할별 비용 표시 (개선 루프 H8, 측정용 계측). 모델은 가짜로 바꿔 끼운다.
// 보는 것: 호출에 단 표시(meety)가 기록(CallStat)까지 가는지, 표시가 모델에 보내는 글을 한 글자도 안 바꾸는지,
// 앞단 결정(decide) 호출이 비용과 기록에 한 번만 세이는지, 표시가 미티 역할 몫(meetyRoleOf)으로 맞게 옮겨지는지.
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { DECIDE_SYSTEM } from "../../src/lib/ai/decide";
import { setStreamForTest } from "../../src/lib/ai/router";
import type { Chunk, StreamFn, StreamReq } from "../../src/lib/ai/types";
import { guardInput } from "../../src/lib/guard/fence";
import { ingestFile } from "../../src/lib/ingest";
import type { Extractor } from "../../src/lib/ingest/extract";
import type { ModelRole } from "../../src/lib/live/contract";
import { bindDoc, getFacts } from "../../src/lib/live/docs";
import { call, MEETY_TAGS, setLlm, type CallInput, type CallStat, type LlmFn, type MeetyTag } from "../../src/lib/live/llm";
import { endMeeting, onUtterance, resetTemplateCache, shutdownMeetings, snapshot, startMeeting, subscribe, TIMING, type Meeting } from "../../src/lib/live/meeting";
import { allStats, spent } from "../../src/lib/live/brain/runtime";
import { ANSWER_SYSTEM, CHECKLIST_SYSTEM, SPEAK_SYSTEM, TEMPLATE_SYSTEM, VERIFY_SYSTEM, WATCH_SYSTEM } from "../../src/lib/live/prompts";
import { ROLE_KINDS } from "../../src/lib/live/roles";
import { addMember, createSpace } from "../../src/lib/service";
import type * as C from "../../src/server/api-contract";
import { liveStatsToRecord, MEETY_ROLE_SHARES, meetyRoleOf } from "../../src/server/usage";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const stat = (role: ModelRole, over: Partial<CallStat> = {}): CallStat => ({ role, model: "fake", ms: 1, input: 10, output: 2, cacheRead: 0, cacheWrite: 0, cost: 0.001, ...over });

describe("표시가 호출 입력에서 기록으로 (llm.ts call)", () => {
  const seen: { role: ModelRole; input: CallInput<z.ZodType> }[] = [];
  beforeAll(() => {
    setLlm((async (role: ModelRole, input: CallInput<z.ZodType>) => {
      seen.push({ role, input });
      return { text: "네", out: "네", stat: stat(role) };
    }) as LlmFn);
  });
  afterAll(() => setLlm(null));

  it("meety를 넘기면 CallStat.meety에 그대로 남고, 안 넘기면 없다", async () => {
    for (const tag of MEETY_TAGS) expect((await call("speak", { system: ["지시"], user: "말", meety: tag })).stat.meety).toBe(tag);
    const bare = await call("speak", { system: ["지시"], user: "말" });
    expect("meety" in bare.stat).toBe(false);
    // 라우팅 줄(route)과 같이 달아도 둘 다 남는다
    expect((await call("speak", { system: ["지시"], user: "말", route: "research", meety: "answer" })).stat).toMatchObject({ route: "research", meety: "answer" });
  });

  it("표시 이름은 역할 일곱과 answer, checklist, summary, shared", () => {
    expect([...MEETY_TAGS].sort()).toEqual([...ROLE_KINDS, "answer", "checklist", "summary", "shared"].sort());
  });

  it("모델 쪽으로 가는 입력은 표시가 있든 없든 글자 하나까지 같다 (표시는 떼고 넘긴다)", async () => {
    const input = {
      system: ["너는 회의에 같이 앉아 있는 AI 팀원 \"미티\"다.", "## 회의 자료\n- f1: 끼어드는 강도는 세 단계"],
      user: "## 최근 발화\n기헌: 강도는 다섯 단계로 하죠.\n\n끼어들 말을 1~2문장으로.",
      maxTokens: 800,
      route: "lead" as const,
      allowTruncated: true,
      timeoutMs: 1234,
      maxRetries: 0,
    };
    seen.length = 0;
    await call("speak", input);
    await call("speak", { ...input, meety: "conflict" });
    const [plain, tagged] = seen.map((x) => JSON.stringify([x.role, x.input]));
    expect(Buffer.from(tagged).equals(Buffer.from(plain))).toBe(true);
    expect("meety" in seen[1].input).toBe(false);
    expect(tagged).toMatchInlineSnapshot(
      `"["speak",{"system":["너는 회의에 같이 앉아 있는 AI 팀원 \\"미티\\"다.","## 회의 자료\\n- f1: 끼어드는 강도는 세 단계"],"user":"## 최근 발화\\n기헌: 강도는 다섯 단계로 하죠.\\n\\n끼어들 말을 1~2문장으로.","maxTokens":800,"route":"lead","allowTruncated":true,"timeoutMs":1234,"maxRetries":0}]"`,
    );
    // 표시가 없는 호출은 받은 입력을 그대로 넘긴다 (전과 같은 객체)
    expect(seen[0].input).toBe(input);
    // 진짜 모델 앞 방어 겹(guardInput)이 만드는 글도 표시와 무관하다
    const guarded = (x: CallInput<z.ZodType>) => JSON.stringify([guardInput(x).system, guardInput(x).user]);
    expect(guarded({ ...input, meety: "conflict" })).toBe(guarded(input));
  });
});

// ── 진짜 모델 길: 가짜 모델을 안 끼우고, 회사 연결부(라우터가 부르는 흐름)만 가짜로 바꾼다 ──
// 위 시험은 바꿔 끼운 가짜가 받는 입력만 본다. 여기서는 call → 방어 겹 → direct → runChain을 다 지나 회사로 나가는 요청(StreamReq)을 견준다
describe("진짜 모델 길에서도 회사로 나가는 요청은 표시가 있든 없든 같다", () => {
  const sent: { id: string; req: StreamReq }[] = [];
  const capture: StreamFn = async function* (spec, rq): AsyncGenerator<Chunk> {
    sent.push({ id: spec.id, req: rq });
    yield { type: "text", delta: '{"ok":true}' };
    yield { type: "done", stop: "end", usage: { input: 100, output: 5, cacheRead: 0, cacheWrite: 0 } };
  };
  beforeAll(() => {
    setLlm(null);
    setStreamForTest(capture);
  });
  afterAll(() => setStreamForTest(null));
  // zod 객체는 글로 못 바꾸니 같은 객체인지만 따로 본다. timeoutMs는 라우터가 "마감까지 남은 시간"으로 채워 부를 때마다 1ms쯤 다르다 (보내는 글이 아니다) — 따로 본다
  const wire = (x: { id: string; req: StreamReq }) => JSON.stringify([x.id, { ...x.req, timeoutMs: undefined, structured: x.req.structured ? x.req.structured.jsonSchema : undefined }]);

  it("글만 받는 호출, 라우팅 줄을 고른 호출, 구조화 출력 호출", async () => {
    const Out = z.object({ ok: z.boolean() });
    const cases: { role: ModelRole; input: CallInput<z.ZodType>; tag: MeetyTag }[] = [
      { role: "speak", input: { system: ["너는 회의 AI 팀원 미티다.", "## 회의 자료\n- f1: 강도는 세 단계"], user: "## 최근 발화\n기헌: 다섯 단계로 하죠.", maxTokens: 800 }, tag: "conflict" },
      { role: "verify", input: { route: "structure", system: ["갈등 구조를 본다."], user: "## 최근 발화\n준영: 저는 반대예요.", maxTokens: 300, maxRetries: 0, timeoutMs: 4321 }, tag: "structure" },
      { role: "summarize", input: { system: ["체크리스트를 만든다."], user: "## 녹취\n기헌: 순서 정했어요.", schema: Out, strict: true, maxTokens: 2000 }, tag: "checklist" },
      { role: "speak", input: { system: ["웹에서 찾는다."], user: "## 찾을 것\n축제 날짜", maxTokens: 400, webSearch: { maxUses: 2 }, maxRetries: 0 }, tag: "research" },
    ];
    for (const c of cases) {
      sent.length = 0;
      const plain = await call(c.role, c.input);
      const tagged = await call(c.role, { ...c.input, meety: c.tag });
      expect(sent.length).toBe(2);
      expect(Buffer.from(wire(sent[1])).equals(Buffer.from(wire(sent[0])))).toBe(true);
      expect(sent[1].req.structured?.zod).toBe(sent[0].req.structured?.zod);
      expect(Math.abs(sent[1].req.timeoutMs - sent[0].req.timeoutMs)).toBeLessThan(50);
      expect(Object.keys(sent[1].req).sort()).toEqual(Object.keys(sent[0].req).sort());
      expect(wire(sent[1])).not.toContain("meety");
      expect(JSON.stringify(sent[1].req.system) + sent[1].req.user).not.toContain(c.tag);
      // 고른 모델과 기록도 표시 칸 말고는 같다
      const timeless = (st: CallStat) => ({ ...st, ms: 0, firstTokenMs: 0 });
      expect(tagged.stat.meety).toBe(c.tag);
      expect("meety" in plain.stat).toBe(false);
      expect(timeless(tagged.stat)).toEqual({ ...timeless(plain.stat), meety: c.tag });
    }
  });
});

// ── 회의 흐름: 두뇌가 부르는 호출마다 표시가 붙는지, decide가 한 번만 세이는지 ──
const tmp = path.join(process.cwd(), "tests", ".tmp", `cost-tags-${process.pid}`);
const lineExtractor: Extractor = async ({ chunks }) => ({
  facts: chunks.flatMap((c, i) =>
    c.text
      .split("\n")
      .map((l) => l.replace(/^[-#\s]+/, "").trim())
      .filter(Boolean)
      .map((l) => ({ chunk: i, kind: "plan" as const, text: l, quote: l, keys: [] })),
  ),
  usage: { model: "fake", input_tokens: 0, output_tokens: 0, cost_usd: 0, ms: 0, calls: 1 },
});

describe("두뇌 호출의 표시와 앞단 결정 세기 (가짜 모델로 회의 한 판)", () => {
  let DOC = "";
  let FACT = "";
  const seen: { role: ModelRole; input: CallInput<z.ZodType>; what: string }[] = [];
  const saved = { ...TIMING };
  let m: Meeting;

  // 기록(stat)마다 어느 지시문으로 부른 호출인지 servedBy 칸에 적어 둔다 (시험에서만 쓰는 표지)
  const fakeLlm = (async (role: ModelRole, input: CallInput<z.ZodType>) => {
    const sys = input.system[0];
    const what = sys === DECIDE_SYSTEM ? "decide" : sys === WATCH_SYSTEM ? "watch" : sys === TEMPLATE_SYSTEM ? "template" : sys === VERIFY_SYSTEM ? "verify" : sys === SPEAK_SYSTEM ? "speak" : sys === ANSWER_SYSTEM ? "answer" : sys === CHECKLIST_SYSTEM ? "checklist" : "other";
    seen.push({ role, input, what });
    const st = stat(role, { servedBy: what, cost: what === "decide" ? 0.0002 : 0.001 });
    const said = input.user.split(/## 이번 발화[^\n]*\n/)[1] ?? "";
    let text = "잠깐만요, 기획 문서와 달라요.";
    let out: unknown;
    if (what === "decide") text = "watch";
    else if (what === "watch") {
      const hit = said.includes("다섯 단계");
      text = JSON.stringify({
        conflict: { found: hit, node_ids: [], fact_ids: hit ? [FACT] : [], said: hit ? "다른 말" : "", against: hit ? "기획" : "" },
        agreement: { found: false, title: "", from: null, to: "", utt_ids: [] },
        call: { addressed: false, want: "none", question: "" },
        resolved: [],
        roles: [],
      });
      input.onText?.(text);
    } else if (what === "template") text = ""; // 미리 만든 말이 없으면 느린 길: 대사(speak)와 근거 확인(verify)을 같이 부른다
    else if (what === "verify") text = `OK\n반대\n근거: ${FACT}`;
    else if (what === "answer") {
      text = `세 단계예요.\n근거: ${FACT}`;
      input.onText?.(text);
    } else if (what === "checklist") out = { items: [{ n: 1, agenda: "발표", expected: "순서 확정", status: "done", note: "정함", utt_ids: [1] }] };
    if (out === undefined) out = input.schema ? input.schema.parse(JSON.parse(text)) : text;
    return { text, out, stat: st };
  }) as LlmFn;

  beforeAll(async () => {
    fs.rmSync(tmp, { recursive: true, force: true });
    process.env.GALPI_INGEST_DIR = path.join(tmp, "ingest");
    process.env.LIVE_AUTO_PROCESS = "0";
    setLlm(fakeLlm);
    resetTemplateCache();
    Object.assign(TIMING, { decide: true, decideMs: 400, agent: false, judgeCapMs: 0, draft: false, fastFirst: false, preAnswer: false, partialEnabled: false, fillerMs: 0, checklistDelayMs: 3000 });
    const r = await ingestFile("docs/agent/scenarios/B-plan.md", { extractor: lineExtractor });
    DOC = r.info.id;
    FACT = getFacts(DOC).find((f) => f.text.includes("세 단계"))!.id;
    const sp = createSpace("cost-tags");
    for (const n of ["기헌", "준영"]) addMember(sp.id, n);
    bindDoc(sp.id, DOC);
    m = startMeeting({ spaceId: sp.id, title: "발표", agenda: [{ title: "발표", expected: ["순서 확정"] }], intensity: "high", docIds: [DOC], participants: ["기헌", "준영"] });
    subscribe(m, () => {});
    await m.templatesReady;
    let id = 0;
    const settle = async () => {
      await sleep(5);
      while (m.busy > 0) await sleep(5);
    };
    const say = async (text: string, speaker = "기헌") => {
      onUtterance(m, { id: ++id, t0: id, t1: id + 1, text, speaker });
      await settle();
    };
    await say("그 부분은 조금 더 생각해 봐야겠어요."); // 앞단 결정이 모델에 묻는 말 (애매함)
    await say("끼어드는 강도는 다섯 단계로 조절할 수 있어요.", "준영"); // 어긋남: 대사와 근거 확인
    await say("미티야 강도 몇 단계였지?"); // 부름 대답
    await endMeeting(m); // 회의 끝 체크리스트
    await settle();
  });
  afterAll(() => {
    setLlm(null);
    shutdownMeetings();
    Object.assign(TIMING, saved);
  });

  it("이 판에서 어긋남, 부름 대답, 체크리스트, 판단, 앞단 결정 호출이 모두 나왔다", () => {
    expect(new Set(seen.map((x) => x.what))).toEqual(new Set(["template", "decide", "watch", "speak", "verify", "answer", "checklist"]));
    expect(m.errors).toEqual([]);
  });

  it("호출마다 표시가 기록에 남는다: 판단과 앞단 결정은 shared, 어긋남의 대사와 확인은 conflict, 부름은 answer, 체크리스트는 checklist", () => {
    const by: Record<string, Set<string | undefined>> = {};
    for (const s of allStats(m)) (by[s.servedBy ?? "?"] ??= new Set()).add(s.meety);
    expect(Object.fromEntries(Object.entries(by).map(([k, v]) => [k, [...v]]))).toEqual({
      template: ["conflict"],
      decide: ["shared"],
      watch: ["shared"],
      speak: ["conflict"],
      verify: ["conflict"],
      answer: ["answer"],
      checklist: ["checklist"],
    });
    // 표시 없는 호출이 하나도 없다
    expect(allStats(m).filter((s) => !s.meety)).toEqual([]);
  });

  it("가짜 모델이 받은 입력에는 표시가 없다 (모델에 보내는 글과 캐시 열쇠는 그대로)", () => {
    expect(seen.length).toBe(allStats(m).length);
    expect(seen.filter((x) => "meety" in x.input)).toEqual([]);
  });

  it("앞단 결정은 m.decideStats에 그대로 있고 m.stats와 겹치지 않는다. 비용과 호출 수에는 한 번만 들어간다", () => {
    expect(m.decideStats.length).toBeGreaterThan(0);
    expect(m.decideStats.every((s) => s.route === "decide" && s.meety === "shared" && s.role === "watch")).toBe(true);
    expect(m.decideStats.filter((s) => m.stats.includes(s))).toEqual([]);
    expect(allStats(m).length).toBe(m.stats.length + m.decideStats.length);
    expect(new Set(allStats(m)).size).toBe(allStats(m).length);
    const sum = (xs: { cost: number }[]) => xs.reduce((a, x) => a + x.cost, 0);
    expect(spent(m)).toBeCloseTo(sum(m.stats) + sum(m.decideStats), 10);
    const snap = snapshot(m);
    expect(snap.cost).toBeCloseTo(sum(allStats(m)), 10);
    // 쓰임별 표: decide는 따로 한 줄, watch 수에 안 섞인다 (전과 같다)
    expect(snap.byRole.decide.n).toBe(m.decideStats.length);
    expect(snap.byRole.watch.n).toBe(m.stats.filter((s) => s.role === "watch").length);
    expect(Object.values(snap.byRole).reduce((a, x) => a + x.n, 0)).toBe(allStats(m).length);
    expect(sum(Object.values(snap.byRole))).toBeCloseTo(snap.cost, 10);
    // /state의 stats와 decideStats는 전과 같은 꼴 (겹치지 않는다. scripts/measure/cost-split.ts가 둘을 더한다)
    expect(snap.stats).toBe(m.stats);
    expect(snap.decideStats).toBe(m.decideStats);
  });

  it("역할 몫 표(byMeety): 역할 일곱이 호출이 없어도 0으로 다 있고, 앞단 결정은 shared에 한 번만 든다", () => {
    const { byMeety, cost } = snapshot(m);
    expect(Object.keys(byMeety).sort()).toEqual([...MEETY_ROLE_SHARES].sort());
    for (const r of ROLE_KINDS) expect(byMeety[r]).toBeDefined();
    expect(Object.values(byMeety).reduce((a, x) => a + x.n, 0)).toBe(allStats(m).length);
    expect(Object.values(byMeety).reduce((a, x) => a + x.cost, 0)).toBeCloseTo(cost, 10);
    const count = (tag: string) => allStats(m).filter((s) => s.meety === tag).length;
    expect(byMeety.shared.n).toBe(count("shared"));
    expect(byMeety.shared.n).toBe(m.stats.filter((s) => s.meety === "shared").length + m.decideStats.length);
    expect(byMeety.conflict.n).toBe(count("conflict"));
    expect(byMeety.answer.n).toBe(1);
    expect(byMeety.checklist.n).toBe(1);
    // 이 판에 호출이 없는 역할과 표시 없는 호출
    for (const r of ["owner_gap", "quiet_member", "research", "feedback", "structure", "suggest", "summary", "unattributed"]) expect(byMeety[r]).toEqual({ n: 0, cost: 0 });
  });

  it("회의가 끝날 때 남기는 기록(liveStatsToRecord)에 앞단 결정이 한 번씩, 쓰임 이름 decide로 들어간다", () => {
    const rec = liveStatsToRecord(false, m)!; // 두뇌가 끝났으니 남긴다
    expect(rec.length).toBe(m.stats.length + m.decideStats.length);
    expect(rec.filter((s) => s.role === "decide").length).toBe(m.decideStats.length);
    expect(rec.filter((s) => s.role === "decide").every((s) => meetyRoleOf(s) === "shared")).toBe(true);
    expect(rec.reduce((a, s) => a + s.cost, 0)).toBeCloseTo(spent(m), 10);
    // 두뇌가 든 기록은 안 바꾼다
    expect(m.decideStats.every((s) => s.role === "watch")).toBe(true);
    // 몫으로 묶으면 두뇌의 표와 같다
    const shares: Record<string, number> = {};
    for (const s of rec) shares[meetyRoleOf(s)] = (shares[meetyRoleOf(s)] ?? 0) + 1;
    const { byMeety } = snapshot(m);
    expect(shares).toEqual(Object.fromEntries(Object.entries(byMeety).filter(([, v]) => v.n > 0).map(([k, v]) => [k, v.n])));
  });
});

describe("앞단 결정을 남길 기록에 붙이기 (liveStatsToRecord)", () => {
  it("decideStats가 없거나 비었으면 stats 그대로, 있으면 뒤에 한 번 붙인다. 끝나지 않은 회의는 안 남긴다", () => {
    const stats = [{ role: "watch", cost: 0.01 }];
    const decideStats = [{ role: "watch", route: "decide", meety: "shared", cost: 0.0002 }];
    expect(liveStatsToRecord(true, { ended: false, stats })).toBe(stats);
    expect(liveStatsToRecord(true, { ended: false, stats, decideStats: [] })).toBe(stats);
    expect(liveStatsToRecord(true, { ended: false, stats, decideStats })).toEqual([{ role: "watch", cost: 0.01 }, { role: "decide", route: "decide", meety: "shared", cost: 0.0002 }]);
    expect(liveStatsToRecord(false, { ended: false, stats, decideStats })).toBeNull();
    expect(liveStatsToRecord(true, undefined)).toBeNull();
    expect(decideStats[0].role).toBe("watch");
  });
});

describe("표시를 미티 역할 몫으로 (meetyRoleOf)", () => {
  it("몫 이름: 역할 일곱, answer, checklist, summary, shared, unattributed", () => {
    expect([...MEETY_ROLE_SHARES].sort()).toEqual([...MEETY_TAGS, "unattributed"].sort());
    for (const r of ROLE_KINDS) expect(MEETY_ROLE_SHARES).toContain(r);
  });

  it("표시가 있으면 표시가 먼저다 (쓰임이나 라우팅 줄과 달라도)", () => {
    for (const tag of MEETY_TAGS) expect(meetyRoleOf({ role: "speak", meety: tag })).toBe(tag);
    expect(meetyRoleOf({ role: "verify", meety: "conflict" })).toBe("conflict");
    expect(meetyRoleOf({ role: "verify", meety: "feedback" })).toBe("feedback");
    expect(meetyRoleOf({ role: "watch", meety: "conflict" })).toBe("conflict"); // 늦은 판단을 어긋남만 보려고 다시 부른 watch
    expect(meetyRoleOf({ role: "speak", route: "research", meety: "answer" })).toBe("answer"); // 부름으로 노션을 찾은 대답
    expect(meetyRoleOf({ role: "summarize", meety: "checklist" })).toBe("checklist");
    expect(meetyRoleOf({ role: "verify", meety: "summary" })).toBe("summary");
    expect(meetyRoleOf({ role: "watch", route: "decide", meety: "shared" })).toBe("shared");
  });

  it("표시가 없으면 전처럼 라우팅 줄과 쓰임으로 정한다 (옛 기록)", () => {
    expect(meetyRoleOf({ role: "speak", route: "research" })).toBe("research");
    expect(meetyRoleOf({ role: "speak", route: "suggest" })).toBe("suggest");
    expect(meetyRoleOf({ role: "verify", route: "structure" })).toBe("structure");
    expect(meetyRoleOf({ role: "speak", route: "lead" })).toBe("answer");
    expect(meetyRoleOf({ role: "watch", route: "decide" })).toBe("shared");
    expect(meetyRoleOf({ role: "decide", route: "decide" })).toBe("shared");
    expect(meetyRoleOf({ role: "summarize", route: "state" })).toBe("shared");
    expect(meetyRoleOf({ role: "watch" })).toBe("shared");
    expect(meetyRoleOf({ role: "speak" })).toBe("unattributed");
    expect(meetyRoleOf({ role: "verify" })).toBe("unattributed");
  });

  it("모르는 표시는 버리고 옛 규칙으로, 이어받기 전 합계는 표시가 있어도 unattributed", () => {
    expect(meetyRoleOf({ role: "speak", meety: "galaxy" })).toBe("unattributed");
    expect(meetyRoleOf({ role: "speak", route: "research", meety: "unattributed" })).toBe("research");
    expect(meetyRoleOf({ role: "watch", model: "restored" })).toBe("unattributed");
    expect(meetyRoleOf({ role: "watch", model: "restored", meety: "shared" })).toBe("unattributed");
  });
});

// ── 두뇌의 호출 자리마다 단 표시 (자리를 더하거나 표시를 바꾸면 이 표도 같이 고친다) ──
// ask()는 타입으로 meety를 꼭 받는다. 여기서는 어느 자리에 무엇을 달았는지를 글로 고정해 둔다.
describe("두뇌 호출 자리의 표시 표", () => {
  const dir = path.join(process.cwd(), "src", "lib", "live", "brain");
  const START = /\bask\(m, "(watch|speak|verify|summarize|extract)"|\bcall\("(watch|speak|verify|summarize|extract)"/g;
  const tagsOf = (file: string): string[] => {
    const src = fs.readFileSync(path.join(dir, file), "utf8");
    const starts = [...src.matchAll(START)].map((x) => x.index!);
    return starts.map((at, i) => {
      const seg = src.slice(at, starts[i + 1] ?? src.length);
      const t = seg.match(/meety: (?:"([a-z_]+)"|via === "call" \? "answer" : "research")/);
      return t ? (t[1] ?? "answer|research") : "(표시 없음)";
    });
  };

  it("파일마다 호출 순서대로", () => {
    const table = Object.fromEntries(
      fs
        .readdirSync(dir)
        .filter((f) => f.endsWith(".ts"))
        .sort()
        .map((f) => [f, tagsOf(f)] as const)
        .filter(([, tags]) => tags.length),
    );
    expect(table).toEqual({
      "answer.ts": ["answer", "answer", "answer", "answer"], // 말하는 중 초안, 빠른 첫 문장, 이어 말하기, 보통 대답
      "conflict.ts": ["conflict", "conflict"], // 근거 확인, 대사
      "finish.ts": ["checklist", "summary"], // 회의 끝 체크리스트, 정리 뒤 한 줄 요약 바로잡기
      "lookup.ts": ["answer|research"], // 노션 찾기: 부름이면 answer, 리서치면 research
      "memory.ts": ["shared", "shared"], // 상태 메모, 1분 요약
      "proactive.ts": ["suggest"], // 먼저 꺼내기 판단 (여는 말 포함)
      "team-roles.ts": ["feedback", "research", "structure", "suggest"],
      "templates.ts": ["conflict"], // 어긋날 때 할 말 미리 만들기
      "text-ask.ts": ["answer", "answer"], // 글로 부른 물음, 그 물음의 웹 검색
      "utterance.ts": ["shared"], // 애매한 말 한 번 더 보기 (방어 겹 3)
      "watch.ts": ["shared", "shared", "conflict", "shared", "conflict", "shared"], // partial 미리 판단, 앞단 결정, 늦은 판단 다시 보기, 발화마다 판단, 확정 항목 다시 보기, 합의 카드 다시 보기
      "web.ts": ["answer|research", "research"], // 웹 검색: 부름이면 answer, 스스로 찾기는 research
    });
  });

  it("표에 쓴 이름은 모두 정해진 표시다", () => {
    const names = new Set<string>(MEETY_TAGS);
    const used = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(".ts"))
      .flatMap(tagsOf)
      .flatMap((t) => t.split("|"));
    expect(used.filter((t) => !names.has(t))).toEqual([]);
    const tag: MeetyTag = "shared";
    expect(names.has(tag)).toBe(true);
  });
});

// ── 표시를 피해 가는 길 막기 (개선 루프의 후보가 호출을 숨겨 비용이 준 것처럼 보이지 않게) ──
describe("두뇌의 모델 호출은 모두 표시가 달리고 기록된다 (소스 훑기)", () => {
  const dir = path.join(process.cwd(), "src", "lib", "live", "brain");
  const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith(".ts") ? [path.join(d, e.name)] : []));
  const files = walk(dir).map((f) => ({ name: path.relative(dir, f), src: fs.readFileSync(f, "utf8") }));
  // 줄바꿈이나 변수로 쓴 쓰임 이름도 잡는다: ask( m, …) 와 call(…) (runtime.ts 안의 정의와 callNet은 뺀다)
  const SITE = /(?<![.\w])ask\(\s*m\s*,|(?<![.\w])call\(\s*(?:"|role\b)/g;

  it("호출 자리는 28곳이고 (위 표와 같은 수), 하위 폴더에 숨은 것이 없다", () => {
    const n = files.filter((f) => f.name !== "runtime.ts").reduce((a, f) => a + [...f.src.matchAll(SITE)].length, 0);
    expect(n).toBe(28);
    expect(files.filter((f) => f.name.includes(path.sep))).toEqual([]);
  });

  it("호출 자리마다 meety 표시가 있고, 받은 기록을 record(m, …)나 m.decideStats.push(…)로 남긴다", () => {
    const bad: string[] = [];
    for (const f of files.filter((x) => x.name !== "runtime.ts")) {
      const starts = [...f.src.matchAll(SITE)].map((x) => x.index!);
      starts.forEach((at, i) => {
        const seg = f.src.slice(at, starts[i + 1] ?? f.src.length);
        const line = f.src.slice(0, at).split("\n").length;
        if (!/\bmeety: /.test(seg)) bad.push(`${f.name}:${line} 표시 없음`);
        if (!/\brecord\(m, |\bm\.decideStats\.push\(/.test(seg)) bad.push(`${f.name}:${line} 기록 안 남김`);
      });
    }
    expect(bad).toEqual([]);
  });

  it("ask()를 안 거치는 길은 정해 둔 곳뿐이다: llm의 call은 runtime.ts와 finish.ts만, callNet과 direct는 runtime.ts 밖에서 안 쓴다", () => {
    const importsCall = files.filter((f) => /import \{[^}]*(?<![\w])call(?![\w])[^}]*\} from "\.\.\/llm"/.test(f.src)).map((f) => f.name);
    expect(importsCall.sort()).toEqual(["finish.ts", "runtime.ts"]);
    expect(files.filter((f) => f.name !== "runtime.ts" && /\bcallNet\(|\bdirect\(|\brunChain\(/.test(f.src)).map((f) => f.name)).toEqual([]);
  });
});

describe("계약과 화면이 새 몫과 쓰임 이름을 안다", () => {
  it("API 계약의 MeetyRoleShare가 서버가 실제로 적는 몫과 같다 (타입, tsc가 본다)", () => {
    const toContract: C.MeetyRoleShare[] = MEETY_ROLE_SHARES;
    const fromContract: (typeof MEETY_ROLE_SHARES)[number][] = [] as C.MeetyRoleShare[];
    expect(toContract.length + fromContract.length).toBe(12);
    // 계약 파일에 글로도 다 적혀 있다 (타입은 시험 실행 때 안 보이니 글로 한 번 더)
    const src = fs.readFileSync(path.join(process.cwd(), "src", "server", "api-contract.ts"), "utf8");
    const decl = src.match(/export type MeetyRoleShare =([^;]+);/)?.[1] ?? "";
    expect([...decl.matchAll(/"([a-z_]+)"/g)].map((x) => x[1]).sort()).toEqual([...MEETY_ROLE_SHARES].sort());
  });

  it("사용량 화면에 decide 쓰임의 우리말 이름이 있다 (없으면 화면에 decide라는 글자가 그대로 나온다)", () => {
    const src = fs.readFileSync(path.join(process.cwd(), "src", "app", "t", "[team]", "settings", "usage", "page.tsx"), "utf8");
    const use = src.match(/const USE: Record<string, string> = \{([\s\S]*?)\};/)?.[1] ?? "";
    const labelled = [...use.matchAll(/^\s*([a-z_]+):/gm)].map((x) => x[1]);
    // 두뇌가 남기는 쓰임: ModelRole 가운데 회의 중 쓰는 것과, liveStatsToRecord가 붙이는 decide
    for (const r of ["watch", "speak", "verify", "summarize", "decide"]) expect(labelled).toContain(r);
  });
});
