// 팀별 사용량: 호출에 usage를 넘기면 모델·회사·토큰·비용이 한 줄씩 남고, 팀 한 달 한도가 그걸 센다.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setStreamForTest } from "../../src/lib/ai/router";
import type { Chunk, StreamFn } from "../../src/lib/ai/types";
import { flushUsage, setUsageSink, usageFailures, type UsageRow } from "../../src/lib/ai/usage";
import { call, setLlm, type LlmFn } from "../../src/lib/live/llm";
import { pgReady, resetDb } from "../backend/pg";

const fake: StreamFn = async function* (spec): AsyncGenerator<Chunk> {
  yield { type: "text", delta: "{}" };
  yield { type: "done", stop: "end", usage: { input: 800, output: 10, cacheRead: 200, cacheWrite: 0 }, ...(spec.provider === "openrouter" ? { servedBy: "Together", costUsd: 0.0002 } : {}) };
};

describe("사용량 남기기 (가짜 저장)", () => {
  const rows: UsageRow[] = [];
  beforeEach(() => {
    rows.length = 0;
    setStreamForTest(fake);
    setUsageSink(async (r) => void rows.push(r));
    process.env.OPENROUTER_API_KEY = "test-or";
  });
  afterEach(() => {
    setStreamForTest(null);
    setUsageSink(null);
    setLlm(null);
    delete process.env.OPENROUTER_API_KEY;
  });

  it("usage를 넘긴 호출만 남는다: 모델, 회사, 토큰(캐시 포함), 비용", async () => {
    await call("watch", { system: [], user: "x", choice: "haiku-5.5", usage: { teamId: "tm_1", meetingId: "mt_1" } });
    await call("watch", { system: [], user: "x", choice: "haiku-5.5" });
    await flushUsage();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ teamId: "tm_1", meetingId: "mt_1", kind: "live_model", model: "haiku-5.5", provider: "anthropic", inputTokens: 1000, outputTokens: 10 });
    expect(rows[0].costUsd).toBeCloseTo((800 * 0.1 + 10 * 0.5 + 200 * 0.01) / 1e6, 12);
  });

  it("OpenRouter는 실제로 보낸 회사를 모델 이름에 붙이고, 회사가 알려 준 값을 쓴다", async () => {
    await call("summarize", { system: [], user: "x", choice: "or:deepseek-v4.1-flash", usage: { teamId: "tm_1", kind: "live_model" } });
    await flushUsage();
    expect(rows[0]).toMatchObject({ model: "or:deepseek-v4.1-flash@Together", provider: "openrouter", costUsd: 0.0002 });
  });

  it("헤지에서 끊은 쪽 어림 값도 팀 사용량 비용에 더한다", async () => {
    setLlm((async () => ({ text: "", out: "", stat: { role: "speak", model: "m", modelId: "or:deepseek-v4.1-flash@fireworks", input: 5, output: 1, cacheRead: 0, cacheWrite: 0, cost: 0.0003, ms: 1, hedged: true, abandoned: [{ modelId: "or:deepseek-v4.1-flash", estCostUsd: 0.0002 }] } })) as LlmFn);
    await call("speak", { system: [], user: "x", route: "lead", usage: { teamId: "tm_3" } });
    await flushUsage();
    expect(rows[0].costUsd).toBeCloseTo(0.0005, 12);
  });

  it("가짜 모델(setLlm)로 바꿔 끼워도 남는다", async () => {
    setLlm((async () => ({ text: "", out: "", stat: { role: "watch", model: "fake", modelId: "fake", input: 5, output: 1, cacheRead: 0, cacheWrite: 0, cost: 0.01, ms: 1 } })) as LlmFn);
    await call("watch", { system: [], user: "x", usage: { teamId: "tm_2" } });
    await flushUsage();
    expect(rows[0]).toMatchObject({ teamId: "tm_2", model: "fake", costUsd: 0.01 });
  });

  it("남기기가 실패해도 호출은 성공한다", async () => {
    setUsageSink(async () => {
      throw new Error("DB 끊김");
    });
    const before = usageFailures();
    const r = await call("watch", { system: [], user: "x", choice: "haiku-5.5", usage: { teamId: "tm_1" } });
    await flushUsage();
    expect(r.text).toBe("{}");
    expect(usageFailures()).toBe(before + 1);
  });
});

describe("판단 글 남기기 (MEETY_STATS_TEXT)", () => {
  afterEach(() => {
    setLlm(null);
    delete process.env.MEETY_STATS_TEXT;
  });
  const fakeOut: LlmFn = (async () => ({ text: '{"call":{"addressed":true}}', out: {}, stat: { role: "watch", model: "f", input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: 0, ms: 1 } })) as LlmFn;

  it("기본은 안 남긴다", async () => {
    setLlm(fakeOut);
    expect((await call("watch", { system: [], user: "x" })).stat.text).toBeUndefined();
  });

  it("켠 역할만 출력 글을 stat.text에 남긴다", async () => {
    setLlm(fakeOut);
    process.env.MEETY_STATS_TEXT = "watch";
    expect((await call("watch", { system: [], user: "x" })).stat.text).toBe('{"call":{"addressed":true}}');
    expect((await call("summarize", { system: [], user: "x" })).stat.text).toBeUndefined();
    process.env.MEETY_STATS_TEXT = "all";
    expect((await call("summarize", { system: [], user: "x" })).stat.text).toBeDefined();
  });
});

describe.skipIf(!pgReady)("사용량 남기기 (Postgres usage_events)", () => {
  const saved = process.env.MEETY_STORE;
  beforeAll(async () => {
    await resetDb();
    process.env.MEETY_STORE = "postgres";
    const { getDb, schema } = await import("@/server/db");
    await getDb().insert(schema.teams).values([{ id: "tm_u", name: "사용량팀", limitMonthlyCostUsd: 0.0008 }]);
    setStreamForTest(fake);
  });
  afterAll(async () => {
    setStreamForTest(null);
    process.env.MEETY_STORE = saved;
    await (await import("@/server/db")).closeDb();
  });

  it("회의 중 호출 비용이 팀 표에 쌓이고, 한 달 한도에 닿으면 다음 회의를 못 연다", async () => {
    const { assertCanStartMeeting, monthTotals, monthRange } = await import("@/server/usage");
    await assertCanStartMeeting("tm_u"); // 아직 0
    for (let i = 0; i < 10; i++) await call("watch", { system: [], user: "x", choice: "haiku-5.5", usage: { teamId: "tm_u", meetingId: null } });
    await flushUsage();
    const { start, end } = monthRange();
    const t = await monthTotals("tm_u", start, end);
    expect(t.modelCostUsd).toBeCloseTo(10 * ((800 * 0.1 + 10 * 0.5 + 200 * 0.01) / 1e6), 9);
    await expect(assertCanStartMeeting("tm_u")).rejects.toMatchObject({ code: "quota_exceeded", details: { kind: "model_cost" } });
    const { getDb, schema } = await import("@/server/db");
    const { eq } = await import("drizzle-orm");
    const ev = await getDb().select().from(schema.usageEvents).where(eq(schema.usageEvents.teamId, "tm_u"));
    expect(ev).toHaveLength(10);
    expect(ev[0]).toMatchObject({ kind: "live_model", model: "haiku-5.5", inputTokens: 1000, outputTokens: 10 });
  });
});
