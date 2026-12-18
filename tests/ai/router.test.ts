// 모델 라우터: 가짜 OpenAI 호환 서버와 가짜 흐름으로 연결부, 헤지, 예비 모델, JSON, 잠깐 쉬기를 본다.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { costOf, MODELS, priceOf } from "../../src/lib/ai/catalog";
import { classifyError } from "../../src/lib/ai/errors";
import { buildBody, openaiCompatStream } from "../../src/lib/ai/openai-compat";
import { coolingDown, resetCooldown, runChain, setStreamForTest } from "../../src/lib/ai/router";
import { routeOf, ROUTES, usableChain } from "../../src/lib/ai/routes";
import type { Chunk, ModelSpec, Route, StreamFn, StreamReq } from "../../src/lib/ai/types";
import { direct, llmReady } from "../../src/lib/live/llm";
import { PRICES, ROLE_MODELS, roleOverride } from "../../src/lib/live/models";

const req = (o: Partial<StreamReq> = {}): StreamReq => ({ system: ["고정 지시", "회의 맥락"], user: "이번 말", maxTokens: 100, timeoutMs: 2000, maxRetries: 0, ...o });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ── 가짜 OpenAI 호환 서버 ──
type Handler = (body: Record<string, unknown>, res: http.ServerResponse) => void;
let handler: Handler;
let lastBody: Record<string, unknown> = {};
let server: http.Server;
const sse = (res: http.ServerResponse, parts: unknown[], gapMs = 0) => {
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.write(": OPENROUTER PROCESSING\n\n");
  let i = 0;
  const tick = () => {
    if (i >= parts.length) {
      res.write("data: [DONE]\n\n");
      return res.end();
    }
    res.write(`data: ${JSON.stringify(parts[i++])}\n\n`);
    setTimeout(tick, gapMs);
  };
  tick();
};
const textParts = (texts: string[], usage: Record<string, unknown> = { prompt_tokens: 100, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 60 }, cost: 0.000123 }) => [
  ...texts.map((t) => ({ choices: [{ delta: { content: t }, finish_reason: null }] })),
  { choices: [{ delta: {}, finish_reason: "stop" }] },
  { choices: [], usage },
];

beforeAll(async () => {
  server = http.createServer((rq, res) => {
    let raw = "";
    rq.on("data", (c) => (raw += c));
    rq.on("end", () => {
      lastBody = JSON.parse(raw || "{}");
      handler(lastBody, res);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  process.env.MEETY_BASE_URL_OPENROUTER = `http://127.0.0.1:${port}`;
  process.env.OPENROUTER_API_KEY = "test-or";
});
afterAll(() => {
  server.close();
  delete process.env.MEETY_BASE_URL_OPENROUTER;
  delete process.env.OPENROUTER_API_KEY;
});
beforeEach(() => {
  resetCooldown();
});

async function collect(spec: ModelSpec, r: StreamReq, signal = new AbortController().signal) {
  const out: Chunk[] = [];
  for await (const c of openaiCompatStream(spec, r, signal)) out.push(c);
  return out;
}

describe("OpenAI 호환 연결부", () => {
  it("OpenRouter 요청에 ZDR, 학습 금지, 실제 값 받기를 늘 붙인다", () => {
    const b = buildBody(MODELS["or:gpt-oss-120b@cerebras"], req());
    expect(b.provider).toEqual({ zdr: true, data_collection: "deny", only: ["cerebras"], allow_fallbacks: false });
    expect(b.usage).toEqual({ include: true });
    expect(b.stream).toBe(true);
    expect(b.reasoning).toEqual({ effort: "low" });
    // auto 캐시 회사는 system을 한 덩어리로
    expect((b.messages as { role: string; content: unknown }[])[0]).toEqual({ role: "system", content: "고정 지시\n\n회의 맥락" });
  });

  it("explicit 캐시 모델은 system 조각 끝 3개에 cache_control", () => {
    const b = buildBody(MODELS["or:haiku-5.5"], req({ system: ["a", "b", "c", "d"] }));
    const parts = (b.messages as { content: { cache_control?: unknown }[] }[])[0].content;
    expect(parts.map((p) => !!p.cache_control)).toEqual([false, true, true, true]);
  });

  it("구조화 출력: schema 모델은 json_schema, object 모델은 json_object와 JSON 말 덧붙임", () => {
    const structured = { jsonSchema: { type: "object" }, zod: z.object({}) };
    expect(buildBody(MODELS["or:gpt-6-luna"], req({ structured })).response_format).toEqual({ type: "json_schema", json_schema: { name: "out", strict: true, schema: { type: "object" } } });
    const b = buildBody(MODELS["or:deepseek-v4.1-flash"], req({ structured }));
    expect(b.response_format).toEqual({ type: "json_object" });
    expect(JSON.stringify(b.messages)).toContain("JSON");
    expect(buildBody(MODELS["or:gpt-6-luna"], req()).response_format).toBeUndefined();
  });

  it("이 맥 작은 모델(local)은 OpenRouter 값 없이, 생각 토큰 여유는 max_tokens에 더한다", () => {
    const b = buildBody(MODELS["local:qwen3.5-4b"], req());
    expect(b.provider).toBeUndefined();
    expect(b.usage).toBeUndefined();
    expect(b.model).toBe("mlx-community/Qwen3.5-4B-MLX-4bit");
    expect(buildBody(MODELS["or:gpt-oss-120b@groq"], req({ maxTokens: 100 })).max_tokens).toBe(400);
  });

  it("흐름을 글 조각과 끝(토큰, 캐시, 실제 값)으로 바꾼다", async () => {
    handler = (_b, res) => sse(res, textParts(["안녕", "하세요"]));
    const cs = await collect(MODELS["or:gpt-6-luna"], req());
    expect(cs.filter((c) => c.type === "text").map((c) => (c as { delta: string }).delta).join("")).toBe("안녕하세요");
    expect(cs.at(-1)).toEqual({ type: "done", stop: "end", usage: { input: 40, output: 5, cacheRead: 60, cacheWrite: 0 }, costUsd: 0.000123 });
    expect(lastBody.model).toBe("openai/gpt-6-luna");
  });

  it("DeepSeek 캐시 칸과 length 끝을 읽는다", async () => {
    handler = (_b, res) => sse(res, [{ choices: [{ delta: { content: "x" }, finish_reason: "length" }] }, { choices: [], usage: { prompt_tokens: 50, completion_tokens: 1, prompt_cache_hit_tokens: 20 } }]);
    const done = (await collect(MODELS["or:deepseek-v4.1-flash"], req())).at(-1);
    expect(done).toMatchObject({ stop: "max_tokens", usage: { input: 30, cacheRead: 20 } });
  });

  it("429는 status와 retry-after를 가진 에러로 던져 rate_limit으로 읽힌다", async () => {
    handler = (_b, res) => {
      res.writeHead(429, { "retry-after": "3" });
      res.end("slow down");
    };
    const e = await collect(MODELS["or:gpt-6-luna"], req()).catch((x) => x);
    expect(classifyError(e)).toEqual({ kind: "rate_limit", retryAfterMs: 3000 });
  });

  it("5xx는 maxRetries만큼 다시 보낸다", async () => {
    let n = 0;
    handler = (_b, res) => {
      if (n++ === 0) {
        res.writeHead(503);
        return res.end("busy");
      }
      sse(res, textParts(["ok"]));
    };
    const cs = await collect(MODELS["or:gpt-6-luna"], req({ maxRetries: 1 }));
    expect(n).toBe(2);
    expect(cs.at(-1)?.type).toBe("done");
  });

  it("흐름 중 에러 조각은 에러로", async () => {
    handler = (_b, res) => sse(res, [{ choices: [{ delta: { content: "a" } }] }, { error: { code: 502, message: "upstream died" } }]);
    const e = await collect(MODELS["or:gpt-6-luna"], req()).catch((x) => x);
    expect(classifyError(e).kind).toBe("overloaded");
  });

  it("흐름이 멈추면 시간 상한에서 timeout", async () => {
    handler = (_b, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "a" } }] })}\n\n`);
    };
    const e = await collect(MODELS["or:gpt-6-luna"], req({ timeoutMs: 200 })).catch((x) => x);
    expect(classifyError(e).kind).toBe("timeout");
  });
});

// ── 라우터: 가짜 흐름 ──
type Script = { delayMs?: number; failAt?: "start" | "mid"; status?: number; texts?: string[]; gapMs?: number; stop?: "end" | "max_tokens" };
const plans = new Map<string, Script[]>();
const calls: string[] = [];
const retries: number[] = [];
const fake: StreamFn = async function* (spec, rq, signal): AsyncGenerator<Chunk> {
  calls.push(spec.id);
  retries.push(rq.maxRetries);
  const s = plans.get(spec.id)?.shift() ?? {};
  if (s.delayMs) await sleep(s.delayMs);
  if (signal.aborted) throw new Error("aborted");
  if (s.failAt === "start") throw Object.assign(new Error(`fail ${s.status}`), { status: s.status ?? 500 });
  for (const t of s.texts ?? ["{\"ok\":true}"]) {
    if (s.gapMs) await sleep(s.gapMs);
    if (signal.aborted) throw new Error("aborted");
    yield { type: "text", delta: t };
    if (s.failAt === "mid") throw Object.assign(new Error("mid"), { status: 500 });
  }
  yield { type: "done", stop: s.stop ?? "end", usage: { input: 1000, output: 10, cacheRead: 0, cacheWrite: 0 } };
};
const A = MODELS["haiku-5.5"];
const B = MODELS["or:gpt-6-luna"];
const route = (o: Partial<Route> = {}): Route => ({ chain: [A.id, B.id], timeoutMs: 3000, hedge: "off", maxRetries: 0, ...o });

describe("라우터", () => {
  beforeEach(() => {
    plans.clear();
    calls.length = 0;
    retries.length = 0;
    setStreamForTest(fake);
  });
  afterEach(() => setStreamForTest(null));

  it("주 모델이 답하면 그대로, stat에 회사와 id와 값", async () => {
    const r = await runChain("watch", [A, B], route(), { system: [], user: "x", schema: z.object({ ok: z.boolean() }) });
    expect(r.out).toEqual({ ok: true });
    expect(r.stat).toMatchObject({ model: "claude-haiku-5-5", modelId: "haiku-5.5", provider: "anthropic", input: 1000, output: 10 });
    expect(r.stat.cost).toBeCloseTo((1000 * 0.1 + 10 * 0.5) / 1e6, 12);
    expect(r.stat.fallback).toBeUndefined();
    expect(calls).toEqual(["haiku-5.5"]);
  });

  it("헤지 0초(처음부터 둘): 첫째가 바로 429여도 둘째만 받고 셋째는 안 띄운다 (타이머 순서에 안 기댐)", async () => {
    const C = MODELS["or:haiku-5.5"];
    plans.set(A.id, [{ failAt: "start", status: 429 }]); // 지연 없이 곧바로 실패 — 예전엔 0ms 타이머보다 먼저 와서 C까지 띄웠다
    plans.set(B.id, [{ delayMs: 20, texts: ["b"] }]);
    const r = await runChain("speak", [A, B, C], route({ chain: [A.id, B.id, C.id], firstTokenMs: 0, hedge: "next" }), { system: [], user: "x" });
    expect(r.text).toBe("b");
    expect(calls).toEqual([A.id, B.id]);
    expect(r.stat.hedged).toBe(true);
  });

  it("첫 토큰 전에 429면 예비로 넘어가고 주 모델은 잠깐 쉰다", async () => {
    plans.set(A.id, [{ failAt: "start", status: 429 }]);
    const r = await runChain("watch", [A, B], route(), { system: [], user: "x" });
    expect(r.stat.modelId).toBe(B.id);
    expect(r.stat.fallback).toEqual({ from: A.id, kind: "rate_limit" });
    expect(coolingDown(A.id)).toBe(true);
    // 다음 부름은 쉬는 모델을 건너뛰고 바로 예비부터
    calls.length = 0;
    await runChain("watch", [A, B], route(), { system: [], user: "x" });
    expect(calls).toEqual([B.id]);
  });

  it("말하기 경로: 주 모델이 429면 다시 보내지 않고 곧바로 예비로 (예비가 있는 모델은 maxRetries 0, 마지막만 경로 값)", async () => {
    const C = MODELS["haiku-5.5"];
    const S = MODELS["sonnet-5.5"];
    const OS = MODELS["or:sonnet-5.5"];
    plans.set(S.id, [{ failAt: "start", status: 429 }]);
    plans.set(OS.id, [{ texts: ["네"] }]);
    const t0 = Date.now();
    const r = await runChain("speak", [S, OS, C], route({ chain: [S.id, OS.id, C.id], maxRetries: 1, hedge: "same", firstTokenMs: 1800 }), { system: [], user: "x", onText: () => {} });
    expect(r.text).toBe("네");
    expect(calls).toEqual([S.id, OS.id]);
    expect(retries).toEqual([0, 0]);
    expect(Date.now() - t0).toBeLessThan(200);
    expect(r.stat.fallback).toEqual({ from: S.id, kind: "rate_limit" });
    // 예비가 없는 마지막 모델은 경로의 maxRetries를 그대로 쓴다
    retries.length = 0;
    resetCooldown();
    await runChain("speak", [C], route({ chain: [C.id], maxRetries: 1 }), { system: [], user: "x" });
    expect(retries).toEqual([1]);
  });

  it("글을 내보낸 뒤 끊기면 예비로 넘어가지 않는다", async () => {
    plans.set(A.id, [{ failAt: "mid", texts: ["안녕"] }]);
    const seen: string[] = [];
    await expect(runChain("speak", [A, B], route(), { system: [], user: "x", onText: (t) => seen.push(t) })).rejects.toThrow("mid");
    expect(seen).toEqual(["안녕"]);
    expect(calls).toEqual([A.id]);
  });

  it("onText가 없으면 중간에 끊겨도 예비로", async () => {
    plans.set(A.id, [{ failAt: "mid", texts: ["안녕"] }]);
    const r = await runChain("summarize", [A, B], route(), { system: [], user: "x" });
    expect(r.stat.modelId).toBe(B.id);
  });

  it("JSON이 깨지면 bad_output으로 예비에게 (onText 없을 때)", async () => {
    plans.set(A.id, [{ texts: ["JSON 아님"] }]);
    const r = await runChain("watch", [A, B], route(), { system: [], user: "x", schema: z.object({ ok: z.boolean() }) });
    expect(r.out).toEqual({ ok: true });
    expect(r.stat.fallback?.kind).toBe("bad_output");
  });

  it("max_tokens에 잘리면 에러, allowTruncated면 받은 데까지", async () => {
    plans.set(A.id, [{ texts: ["요약"], stop: "max_tokens" }, { texts: ["요약"], stop: "max_tokens" }]);
    plans.set(B.id, [{ texts: ["요약"], stop: "max_tokens" }]);
    await expect(runChain("summarize", [A, B], route(), { system: [], user: "x", onText: () => {} })).rejects.toThrow("max_tokens");
    const r = await runChain("summarize", [A], route(), { system: [], user: "x", allowTruncated: true });
    expect(r.text).toBe("요약");
  });

  it("헤지 same: 첫 토큰이 늦으면 같은 모델을 하나 더, 먼저 말한 쪽을 쓴다", async () => {
    plans.set(A.id, [{ delayMs: 400 }, { delayMs: 10 }]);
    const r = await runChain("watch", [A, B], route({ hedge: "same", firstTokenMs: 100 }), { system: [], user: "x" });
    expect(calls).toEqual([A.id, A.id]);
    expect(r.stat.hedged).toBe(true);
    expect(r.stat.firstTokenMs!).toBeLessThan(350);
  });

  it("헤지 next: 다음 모델로 헤지한다", async () => {
    plans.set(A.id, [{ delayMs: 400 }]);
    plans.set(B.id, [{ delayMs: 10 }]);
    const r = await runChain("watch", [A, B], route({ hedge: "next", firstTokenMs: 100 }), { system: [], user: "x" });
    expect(calls).toEqual([A.id, B.id]);
    expect(r.stat.modelId).toBe(B.id);
    expect(r.stat.hedged).toBe(true);
  });

  it("먼저 말한 쪽 글만 onText로 간다", async () => {
    plans.set(A.id, [{ delayMs: 300, texts: ["느린"] }]);
    plans.set(B.id, [{ texts: ["빠른", "답"], gapMs: 50 }]);
    const seen: string[] = [];
    const r = await runChain("speak", [A, B], route({ hedge: "next", firstTokenMs: 50 }), { system: [], user: "x", onText: (t) => seen.push(t) });
    expect(seen).toEqual(["빠른", "빠른답"]);
    expect(r.text).toBe("빠른답");
  });

  it("전체 시간 상한을 넘으면 timeout (예비가 남아도 기다리지 않는다)", async () => {
    plans.set(A.id, [{ delayMs: 1000 }]);
    const e = await runChain("watch", [A, B], route({ timeoutMs: 200 }), { system: [], user: "x" }).catch((x) => x);
    expect(classifyError(e).kind).toBe("timeout");
  });

  it("다 실패하면 마지막 에러를 그대로", async () => {
    plans.set(A.id, [{ failAt: "start", status: 503 }]);
    plans.set(B.id, [{ failAt: "start", status: 401 }]);
    const e = await runChain("watch", [A, B], route(), { system: [], user: "x" }).catch((x) => x);
    expect(classifyError(e).kind).toBe("auth");
  });
});

describe("역할 표와 예전 이름", () => {
  beforeEach(() => {
    plans.clear();
    calls.length = 0;
    retries.length = 0;
    setStreamForTest(fake);
  });
  afterEach(() => {
    setStreamForTest(null);
    delete process.env.MEETY_ROUTE_WATCH;
    for (const k of Object.keys(roleOverride)) delete roleOverride[k as keyof typeof roleOverride];
  });

  it("11/10 표: watch·summarize·decide·lead는 DeepSeek 먼저 Haiku 예비, speak·verify는 Sonnet", () => {
    expect(ROUTES.watch.chain).toEqual(["or:deepseek-v4.1-flash@value", "haiku-5.5", "or:haiku-5.5"]);
    expect(ROUTES.summarize.chain).toEqual(["or:deepseek-v4.1-flash@relace", "or:deepseek-v4.1-flash@value", "haiku-5.5", "or:haiku-5.5"]);
    expect(ROUTES.post_verify.chain).toEqual(["sonnet-5.5", "or:sonnet-5.5"]); // 회의 끝 검수는 Sonnet (11/10 저녁 되돌림)
    expect(ROUTES.post_verify.hedge).toBe("off");
    expect(ROUTES.decide.chain[0]).toBe("or:deepseek-v4.1-flash");
    expect(ROUTES.lead.chain).toEqual(["or:deepseek-v4.1-flash", "or:deepseek-v4.1-flash@fireworks", "haiku-5.5", "or:haiku-5.5"]);
    expect(ROUTES.speak.chain[0]).toBe("sonnet-5.5");
    expect(ROUTES.verify.chain[0]).toBe("sonnet-5.5");
    expect(ROLE_MODELS.watch).toMatchObject({ provider: "openrouter", id: "or:deepseek-v4.1-flash@value", hedgeMs: 900 });
    expect(ROLE_MODELS.speak).toMatchObject({ model: "claude-sonnet-5-5", thinkingOff: "between_tools", hedgeMs: 1800 });
  });

  it("OpenRouter 키가 없으면 예전처럼 Haiku만 (키 없는 회사 모델은 chain에서 빠진다)", () => {
    const k = process.env.OPENROUTER_API_KEY;
    delete process.env.OPENROUTER_API_KEY;
    expect(usableChain(ROUTES.watch).map((s) => s.id)).toEqual(["haiku-5.5"]);
    expect(ROLE_MODELS.watch).toMatchObject({ provider: "anthropic", model: "claude-haiku-5-5", thinkingOff: "disabled", effort: "low" });
    process.env.OPENROUTER_API_KEY = k;
    expect(usableChain(ROUTES.watch).map((s) => s.id)).toEqual(["or:deepseek-v4.1-flash@value", "haiku-5.5", "or:haiku-5.5"]);
  });

  it("MEETY_ROUTE_PROFILE=cheap이면 watch·summarize는 Haiku, 나머지는 같다", () => {
    process.env.MEETY_ROUTE_PROFILE = "cheap";
    try {
      expect(routeOf("watch")).toMatchObject({ chain: ["haiku-5.5", "or:haiku-5.5"], firstTokenMs: 1300, hedge: "same" });
      expect(routeOf("summarize").chain[0]).toBe("haiku-5.5");
      expect(routeOf("lead").chain[0]).toBe("or:deepseek-v4.1-flash");
      expect(routeOf("speak").chain[0]).toBe("sonnet-5.5");
      expect(ROLE_MODELS.watch).toMatchObject({ model: "claude-haiku-5-5", hedgeMs: 1300 });
      // 모드 위에 MEETY_ROUTE_WATCH가 또 덮는다
      process.env.MEETY_ROUTE_WATCH = "or:deepseek-v4.1-flash";
      expect(routeOf("watch").chain).toEqual(["or:deepseek-v4.1-flash"]);
    } finally {
      delete process.env.MEETY_ROUTE_PROFILE;
    }
    expect(routeOf("summarize").chain[0]).toBe("or:deepseek-v4.1-flash@relace");
  });

  it("회의 끝 검수는 Sonnet 먼저(헤지 없음), MEETY_ROUTE_POST_VERIFY로 DeepSeek 길을 고를 수 있다", () => {
    expect(routeOf("post_verify")).toMatchObject({ chain: ["sonnet-5.5", "or:sonnet-5.5"], hedge: "off" });
    process.env.MEETY_ROUTE_POST_VERIFY = "or:deepseek-v4.1-flash@value,haiku-5.5";
    try {
      expect(routeOf("post_verify").chain).toEqual(["or:deepseek-v4.1-flash@value", "haiku-5.5"]);
    } finally {
      delete process.env.MEETY_ROUTE_POST_VERIFY;
    }
    expect(routeOf("post_verify").chain[0]).toBe("sonnet-5.5");
  });

  it("역할별 줄: 리서치·제안·갈등 구조는 DeepSeek 먼저(1.5초에 Haiku, 그다음 Sonnet), sonnet 모드면 예전 Sonnet (피드백·먼저 꺼내기는 늘 Sonnet)", () => {
    for (const r of ["research", "suggest", "structure"] as const) expect(routeOf(r)).toMatchObject({ chain: ["or:deepseek-v4.1-flash@value", "haiku-5.5", "sonnet-5.5", "or:sonnet-5.5"], firstTokenMs: 1500, hedge: "next" });
    expect(routeOf("speak").chain[0]).toBe("sonnet-5.5"); // 먼저 꺼내기·대답
    expect(routeOf("verify").chain[0]).toBe("sonnet-5.5"); // 피드백·어긋남 확인
    process.env.MEETY_ROUTE_PROFILE = "sonnet";
    try {
      expect(routeOf("research")).toEqual(ROUTES.speak);
      expect(routeOf("suggest")).toEqual(ROUTES.speak);
      expect(routeOf("structure")).toEqual(ROUTES.verify);
      expect(routeOf("watch").chain[0]).toBe("or:deepseek-v4.1-flash@value");
    } finally {
      delete process.env.MEETY_ROUTE_PROFILE;
    }
  });

  it("역할별 줄도 speak 역할 전체를 덮은 설정(roleOverride)은 따른다 · lead 같은 따로 줄은 안 따른다", async () => {
    roleOverride.speak = { provider: "openrouter", model: "openai/gpt-6-luna", id: B.id };
    await direct("speak", { system: [], user: "x", route: "research" });
    expect(calls).toEqual([B.id]);
    calls.length = 0;
    await direct("speak", { system: [], user: "x", route: "lead" });
    expect(calls[0]).not.toBe(B.id);
  });

  it("MEETY_ROUTE_WATCH로 chain을 덮는다 (모르는 id는 버림)", async () => {
    process.env.MEETY_ROUTE_WATCH = "or:gpt-6-luna, 없는모델, haiku-5.5";
    expect(routeOf("watch").chain).toEqual(["or:gpt-6-luna", "haiku-5.5"]);
    const r = await direct("watch", { system: [], user: "x" });
    expect(r.stat).toMatchObject({ role: "watch", modelId: "or:gpt-6-luna", provider: "openrouter" });
  });

  it("choice 글자 id로 이 한 번만 그 모델, route로 다른 줄", async () => {
    const r = await direct("speak", { system: [], user: "x", choice: "or:gpt-oss-120b@groq" });
    expect(r.stat.modelId).toBe("or:gpt-oss-120b@groq");
    const r2 = await direct("speak", { system: [], user: "x", route: "lead" });
    expect(r2.stat).toMatchObject({ role: "speak", modelId: "or:deepseek-v4.1-flash" });
  });

  it("ROLE_MODELS.watch에 대입하면 그 역할을 그 모델 하나로 (live-eval --watch)", async () => {
    ROLE_MODELS.watch = { provider: "anthropic", model: "claude-sonnet-5-5", thinkingOff: "between_tools", effort: "low" };
    const r = await direct("watch", { system: [], user: "x" });
    expect(r.stat.model).toBe("claude-sonnet-5-5");
    expect(ROLE_MODELS.watch.model).toBe("claude-sonnet-5-5");
  });

  it("웹 검색은 Anthropic 모델만 부른다", async () => {
    process.env.MEETY_ROUTE_WATCH = "or:gpt-6-luna,haiku-5.5";
    const r = await direct("watch", { system: [], user: "x", webSearch: { maxUses: 1 } });
    expect(r.stat.modelId).toBe("haiku-5.5");
  });

  it("키가 하나도 없으면 NoKeyError, llmReady도 거짓", async () => {
    const k = process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    process.env.MEETY_ROUTE_WATCH = "haiku-5.5";
    expect(llmReady()).toBe(false);
    const e = await direct("watch", { system: [], user: "x" }).catch((x) => x);
    expect(classifyError(e).kind).toBe("no_key");
    process.env.ANTHROPIC_API_KEY = k;
  });
});

describe("가격표 한 곳", () => {
  it("Sonnet 5.5 캐시 읽기는 $0.1 (agent.ts의 0.2는 틀렸던 값)", () => {
    expect(priceOf("claude-sonnet-5-5")?.cacheRead).toBe(0.1);
    expect(PRICES["claude-sonnet-5-5"].cacheRead).toBe(0.1);
    expect(PRICES["sonnet-5.5"]).toBe(PRICES["claude-sonnet-5-5"]);
  });
  it("id와 회사 이름 둘 다로 값을 찾고, 모르는 모델은 0", () => {
    const u = { input: 1_000_000, output: 1_000_000, cacheRead: 0, cacheWrite: 0 };
    expect(costOf("claude-haiku-5-5", u)).toBeCloseTo(0.6);
    expect(costOf("or:gpt-oss-120b@cerebras", u)).toBeCloseTo(1.1);
    expect(costOf("없는모델", u)).toBe(0);
  });
  it("catalog의 모든 모델이 값과 회사를 가진다", () => {
    for (const m of Object.values(MODELS)) {
      expect(m.price.input).toBeGreaterThanOrEqual(0);
      expect(m.id.startsWith("or:") ? m.provider === "openrouter" : true).toBe(true);
    }
  });
});
