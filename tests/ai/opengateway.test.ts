// OpenGateway(OpenAI 호환 게이트웨이) 연결: 가짜 fetch로만 본다 (바깥으로 안 나감, 돈 안 듦).
// 1) 출력 같음: 키가 있어도 기본 사슬(ROUTES·PROFILES)의 모델, 차례, 다른 회사로 가는 몸통이 그대로다. og: 모델은 MEETY_ROUTE_<이름>으로 고를 때만 부른다
// 2) 연결부: 주소, 인증 머리, 모델 이름, 몸통에 OpenRouter 전용 칸이 없음
// 3) 429(동시 요청 한도)와 529(과부하)에서 라우터의 있는 길(다음 줄로, 잠깐 쉬기, 마지막 줄만 다시 보내기)을 탄다
// 4) 값 계산
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { costOf, MODELS } from "../../src/lib/ai/catalog";
import { classifyError } from "../../src/lib/ai/errors";
import { baseUrlOf, buildBody, openaiCompatStream } from "../../src/lib/ai/openai-compat";
import { coolingDown, resetCooldown, runChain, setStreamForTest } from "../../src/lib/ai/router";
import { hasKeyFor, PROFILES, PROVIDERS, routeOf, ROUTES, usableChain, type RouteProfile } from "../../src/lib/ai/routes";
import type { Chunk, ModelSpec, Route, RouteName, StreamFn, StreamReq } from "../../src/lib/ai/types";
import { hasModelName, MODEL_NAMES_EN } from "../../src/lib/guard/words";
import { direct } from "../../src/lib/live/llm";
import { ROLE_MODELS } from "../../src/lib/live/models";

const OG_IDS = ["og:deepseek-v4.1-flash-ultrafast", "og:deepseek-v4.1-flash-eco", "og:sonnet-5.5", "og:haiku-5.5"];
const UF = MODELS["og:deepseek-v4.1-flash-ultrafast"];
const ECO = MODELS["og:deepseek-v4.1-flash-eco"];
const OS = MODELS["og:sonnet-5.5"];
const OH = MODELS["og:haiku-5.5"];
const req = (o: Partial<StreamReq> = {}): StreamReq => ({ system: ["고정 지시", "회의 맥락"], user: "이번 말", maxTokens: 100, timeoutMs: 2000, maxRetries: 0, ...o });
const ROUTE_NAMES = Object.keys(ROUTES) as RouteName[];
const PROFILE_NAMES = Object.keys(PROFILES) as RouteProfile[];
const ENV_KEYS = ["OPENGATEWAY_API_KEY", "OPENROUTER_API_KEY", "MEETY_BASE_URL_OPENGATEWAY", "MEETY_BASE_URL_OPENROUTER", "MEETY_ROUTE_PROFILE", "MEETY_ROUTE_WATCH"];
const saved: Record<string, string | undefined> = {};

// ── 가짜 fetch: 주소마다 다음 대답을 정한다 ──
type Reply = { status?: number; retryAfter?: string; error?: string; text?: string; usage?: Record<string, unknown> };
const replies = new Map<string, Reply[]>(); // 열쇠: 회사 주소의 앞부분 ("og" | "or")
const sent: { url: string; headers: Record<string, string>; body: Record<string, unknown> }[] = [];
const hostOf = (url: string) => (url.startsWith("https://apis.opengateway.ai/") ? "og" : url.startsWith("https://openrouter.ai/") ? "or" : "other");
const sseOf = (text: string, usage: Record<string, unknown>) =>
  [{ choices: [{ delta: { content: text }, finish_reason: null }] }, { choices: [{ delta: {}, finish_reason: "stop" }] }, { choices: [], usage }].map((p) => `data: ${JSON.stringify(p)}\n\n`).join("") + "data: [DONE]\n\n";
const fakeFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input);
  sent.push({ url, headers: { ...(init?.headers as Record<string, string>) }, body: JSON.parse(String(init?.body ?? "{}")) });
  const r = replies.get(hostOf(url))?.shift() ?? {};
  if (r.status && r.status >= 400) return new Response(JSON.stringify({ error: { code: r.error ?? "x", message: `fake ${r.status}` } }), { status: r.status, headers: r.retryAfter ? { "retry-after": r.retryAfter } : {} });
  return new Response(sseOf(r.text ?? "ok", r.usage ?? { prompt_tokens: 100, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 60 } }), { status: 200, headers: { "content-type": "text/event-stream" } });
});

beforeAll(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
});
afterAll(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});
beforeEach(() => {
  for (const k of ENV_KEYS) delete process.env[k];
  resetCooldown();
  replies.clear();
  sent.length = 0;
  fakeFetch.mockClear();
  vi.stubGlobal("fetch", fakeFetch);
});
afterEach(() => {
  vi.unstubAllGlobals();
  setStreamForTest(null);
  resetCooldown();
});

describe("회사와 카탈로그", () => {
  it("opengateway: 키 OPENGATEWAY_API_KEY, 주소 https://apis.opengateway.ai/v1, 키가 없으면 그 회사 모델은 사슬에서 빠진다", () => {
    expect(PROVIDERS.opengateway).toEqual({ key: "OPENGATEWAY_API_KEY", baseUrl: "https://apis.opengateway.ai/v1" });
    expect(hasKeyFor("opengateway")).toBe(false);
    const r: Route = { chain: [UF.id, "haiku-5.5"], timeoutMs: 1000, hedge: "off", maxRetries: 0 };
    expect(usableChain(r).map((s) => s.id)).toEqual(["haiku-5.5"]);
    process.env.OPENGATEWAY_API_KEY = "test-og";
    expect(hasKeyFor("opengateway")).toBe(true);
    expect(usableChain(r).map((s) => s.id)).toEqual([UF.id, "haiku-5.5"]);
  });

  it("og: 넷은 모두 opengateway 회사, 회사에 보내는 이름은 만든 회사 접두어를 붙인 꼴", () => {
    expect(OG_IDS.map((id) => MODELS[id]?.model)).toEqual(["deepseek/deepseek-v4.1-flash-ultrafast", "deepseek/deepseek-v4.1-flash-eco", "anthropic/claude-sonnet-5-5", "anthropic/claude-haiku-5-5"]);
    for (const m of Object.values(MODELS)) expect(m.id.startsWith("og:")).toBe(m.provider === "opengateway");
    // OpenRouter에만 있는 칸은 없다 (orProvider, OpenRouter식 reasoning 묶음)
    for (const id of OG_IDS) {
      expect(MODELS[id].orProvider).toBeUndefined();
      expect(MODELS[id].body?.reasoning).toBeUndefined();
      expect(MODELS[id].cache).toBe("auto"); // 회사가 알아서 캐시 (5분)
    }
  });

  it("MEETY_ROUTE_<이름>으로만 고른다: 고르면 그 차례대로, 키가 없으면 og:는 빠진다", () => {
    process.env.MEETY_ROUTE_WATCH = "og:deepseek-v4.1-flash-ultrafast,haiku-5.5";
    expect(routeOf("watch")).toMatchObject({ ...ROUTES.watch, chain: ["og:deepseek-v4.1-flash-ultrafast", "haiku-5.5"] });
    expect(usableChain(routeOf("watch")).map((s) => s.id)).toEqual(["haiku-5.5"]);
    process.env.OPENGATEWAY_API_KEY = "test-og";
    expect(usableChain(routeOf("watch")).map((s) => s.id)).toEqual(["og:deepseek-v4.1-flash-ultrafast", "haiku-5.5"]);
  });
});

describe("출력 같음: 키가 있어도 기본 배치는 그대로", () => {
  const snapshot = () =>
    Object.fromEntries(
      PROFILE_NAMES.flatMap((p) => {
        if (p === "fast") delete process.env.MEETY_ROUTE_PROFILE;
        else process.env.MEETY_ROUTE_PROFILE = p;
        const out = ROUTE_NAMES.map((n) => [`${p}/${n}`, { route: routeOf(n), usable: usableChain(routeOf(n)).map((s) => s.id) }] as const);
        delete process.env.MEETY_ROUTE_PROFILE;
        return out;
      }),
    );

  it("ROUTES·PROFILES 사슬에 og: 모델이 없다", () => {
    const chains = [...Object.values(ROUTES), ...PROFILE_NAMES.flatMap((p) => Object.values(PROFILES[p]))].flatMap((r) => r!.chain);
    expect(chains.length).toBeGreaterThan(20);
    expect(chains.filter((id) => id.startsWith("og:") || MODELS[id]?.provider === "opengateway")).toEqual([]);
  });

  it("모든 모드 × 모든 줄: OPENGATEWAY_API_KEY를 넣어도 경로와 쓸 수 있는 사슬(모델, 차례)이 같다 (OpenRouter 키가 있을 때와 없을 때 둘 다)", () => {
    for (const orKey of [undefined, "test-or"]) {
      if (orKey) process.env.OPENROUTER_API_KEY = orKey;
      else delete process.env.OPENROUTER_API_KEY;
      delete process.env.OPENGATEWAY_API_KEY;
      const before = snapshot();
      const watchBefore = { ...ROLE_MODELS.watch };
      process.env.OPENGATEWAY_API_KEY = "test-og";
      expect(snapshot()).toEqual(before);
      expect({ ...ROLE_MODELS.watch }).toEqual(watchBefore);
      for (const v of Object.values(before)) expect(v.usable.some((id) => id.startsWith("og:"))).toBe(false);
    }
  });

  it("다른 회사로 가는 요청 몸통에 새 칸이 안 생긴다 (reasoning_effort도, OpenRouter 칸도 원래 있던 곳에만)", () => {
    const structured = { jsonSchema: { type: "object" }, zod: z.object({}) };
    const base = new Set(["model", "messages", "stream", "stream_options", "max_tokens", "max_completion_tokens", "response_format"]);
    const others = Object.values(MODELS).filter((m) => m.provider !== "opengateway" && m.provider !== "anthropic");
    expect(others.length).toBeGreaterThan(30);
    for (const spec of others) {
      for (const r of [req(), req({ structured })]) {
        delete process.env.OPENGATEWAY_API_KEY;
        const off = buildBody(spec, r);
        process.env.OPENGATEWAY_API_KEY = "test-og";
        const on = buildBody(spec, r);
        expect(on).toEqual(off);
        const allowed = new Set([...base, ...Object.keys(spec.body ?? {}), ...(spec.provider === "openrouter" ? ["provider", "usage"] : [])]);
        expect(Object.keys(on).filter((k) => !allowed.has(k))).toEqual([]);
      }
    }
  });

  it("방어 낱말 목록이 그대로다: og: 이름 끝(ultrafast, eco)은 모델 이름으로 안 잡는다", () => {
    expect(MODEL_NAMES_EN).not.toContain("eco");
    expect(MODEL_NAMES_EN).not.toContain("ultrafast");
    expect(hasModelName("eco-friendly 포장으로 바꾸자")).toBe(false);
    expect(hasModelName("ultrafast 배송 옵션")).toBe(false);
    expect(hasModelName("deepseek 써?")).toBe(true); // 원래 잡던 것은 그대로
  });
});

describe("OpenGateway 연결부 (가짜 fetch)", () => {
  beforeEach(() => {
    process.env.OPENGATEWAY_API_KEY = "test-og";
  });

  async function collect(spec: ModelSpec, r: StreamReq): Promise<Chunk[]> {
    const out: Chunk[] = [];
    for await (const c of openaiCompatStream(spec, r, new AbortController().signal)) out.push(c);
    return out;
  }

  it("POST https://apis.opengateway.ai/v1/chat/completions, Authorization: Bearer <키>, OpenRouter 머리(x-title)는 없다", async () => {
    const cs = await collect(UF, req());
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe("https://apis.opengateway.ai/v1/chat/completions");
    expect(fakeFetch.mock.calls[0][1]?.method).toBe("POST");
    expect(sent[0].headers).toEqual({ "content-type": "application/json", authorization: "Bearer test-og" });
    expect(sent[0].body.model).toBe("deepseek/deepseek-v4.1-flash-ultrafast");
    // 생각을 끈다. 안 끄면 생각 토큰이 max_tokens를 다 써서 빈 답이 온다 (12/9 실제 호출)
    expect(sent[0].body.reasoning_effort).toBe("none");
    expect(buildBody(ECO, req()).reasoning_effort).toBe("none");
    // 흐름을 글과 끝으로. 회사가 값을 안 알려 주면 costUsd 없이 (라우터가 카탈로그 값으로 센다)
    expect(cs.filter((c) => c.type === "text").map((c) => (c as { delta: string }).delta).join("")).toBe("ok");
    expect(cs.at(-1)).toEqual({ type: "done", stop: "end", usage: { input: 40, output: 5, cacheRead: 60, cacheWrite: 0 } });
  });

  it("MEETY_BASE_URL_OPENGATEWAY로 주소를 덮을 수 있다 (다른 회사와 같은 길)", () => {
    expect(baseUrlOf(UF)).toBe("https://apis.opengateway.ai/v1");
    process.env.MEETY_BASE_URL_OPENGATEWAY = "http://127.0.0.1:9/v1/";
    expect(baseUrlOf(UF)).toBe("http://127.0.0.1:9/v1");
  });

  it("몸통: OpenRouter 칸(provider, usage, reasoning)이 없고, system은 한 덩어리(cache_control 없음)", () => {
    for (const spec of [UF, ECO, OS, OH]) {
      const b = buildBody(spec, req());
      expect(b.provider).toBeUndefined();
      expect(b.usage).toBeUndefined();
      expect(b.reasoning).toBeUndefined();
      expect(b.stream).toBe(true);
      expect(b.stream_options).toEqual({ include_usage: true });
      expect((b.messages as { role: string; content: unknown }[])[0]).toEqual({ role: "system", content: "고정 지시\n\n회의 맥락" });
      expect(JSON.stringify(b)).not.toContain("cache_control");
    }
    // DeepSeek 둘은 생각을 끄는 칸 하나만 더 (reasoning_effort), max_tokens 그대로
    expect(Object.keys(buildBody(UF, req())).sort()).toEqual(["max_tokens", "messages", "model", "reasoning_effort", "stream", "stream_options"]);
    expect(buildBody(ECO, req()).max_tokens).toBe(100);
    // Claude: Haiku는 생각 끔, Sonnet은 low + 생각 토큰 자리 400
    expect(buildBody(OH, req())).toMatchObject({ model: "anthropic/claude-haiku-5-5", reasoning_effort: "none", max_tokens: 100 });
    expect(buildBody(OS, req())).toMatchObject({ model: "anthropic/claude-sonnet-5-5", reasoning_effort: "low", max_tokens: 500 });
  });

  it("구조화 출력: DeepSeek은 json_object와 JSON 말 덧붙임, Claude는 json_schema (같은 모델의 or: 항목 꼴)", () => {
    const structured = { jsonSchema: { type: "object" }, zod: z.object({}) };
    const d = buildBody(UF, req({ structured }));
    expect(d.response_format).toEqual({ type: "json_object" });
    expect(JSON.stringify(d.messages)).toContain("Answer in JSON.");
    expect(buildBody(OH, req({ structured })).response_format).toEqual({ type: "json_schema", json_schema: { name: "out", strict: true, schema: { type: "object" } } });
    expect(MODELS["og:deepseek-v4.1-flash-ultrafast"].json).toBe(MODELS["or:deepseek-v4.1-flash"].json);
    expect(MODELS["og:haiku-5.5"].json).toBe(MODELS["or:haiku-5.5"].json);
    expect(MODELS["og:sonnet-5.5"].json).toBe(MODELS["or:sonnet-5.5"].json);
  });

  it("429 concurrency_limit_exceeded는 retry-after를 가진 rate_limit, 529 overloaded는 overloaded로 읽힌다", async () => {
    replies.set("og", [{ status: 429, retryAfter: "2", error: "concurrency_limit_exceeded" }, { status: 529, error: "overloaded" }]);
    expect(classifyError(await collect(UF, req()).catch((x) => x))).toEqual({ kind: "rate_limit", retryAfterMs: 2000 });
    expect(classifyError(await collect(UF, req()).catch((x) => x))).toEqual({ kind: "overloaded" });
    expect(sent).toHaveLength(2); // maxRetries 0이면 다시 안 보낸다
  });
});

describe("429·529에서 라우터의 있는 길 (실제 연결부 + 가짜 fetch)", () => {
  beforeEach(() => {
    process.env.OPENGATEWAY_API_KEY = "test-og";
    process.env.OPENROUTER_API_KEY = "test-or";
  });
  const OR = MODELS["or:deepseek-v4.1-flash@value"];
  const route = (o: Partial<Route> = {}): Route => ({ chain: [UF.id, OR.id], timeoutMs: 3000, firstTokenMs: 900, hedge: "next", maxRetries: 1, ...o });

  it("UltraFast가 429(동시 요청 한도)면 기다리지 않고 다음 줄로, retry-after 동안 쉬고, 다음 부름은 다음 줄부터", async () => {
    replies.set("og", [{ status: 429, retryAfter: "2", error: "concurrency_limit_exceeded" }]);
    replies.set("or", [{ text: "or1" }, { text: "or2" }]);
    const t0 = Date.now();
    const r = await runChain("watch", [UF, OR], route(), { system: ["s"], user: "u" });
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(r.text).toBe("or1");
    expect(r.stat.fallback).toEqual({ from: UF.id, kind: "rate_limit" });
    expect(sent.map((s) => hostOf(s.url))).toEqual(["og", "or"]); // 예비가 있으니 og에 다시 안 보냄
    expect(coolingDown(UF.id)).toBe(true);
    expect(coolingDown(UF.id, Date.now() + 2100)).toBe(false);
    sent.length = 0;
    const r2 = await runChain("watch", [UF, OR], route(), { system: ["s"], user: "u" });
    expect(r2.text).toBe("or2");
    expect(sent.map((s) => hostOf(s.url))).toEqual(["or"]);
  });

  it("529(과부하)면 다음 줄로 넘어가고 30초 쉰다", async () => {
    replies.set("og", [{ status: 529, error: "overloaded" }]);
    replies.set("or", [{ text: "or" }]);
    const r = await runChain("watch", [UF, OR], route(), { system: ["s"], user: "u" });
    expect(r.stat.fallback).toEqual({ from: UF.id, kind: "overloaded" });
    expect(coolingDown(UF.id)).toBe(true);
    expect(coolingDown(UF.id, Date.now() + 31_000)).toBe(false);
  });

  it("마지막 줄이면 경로의 maxRetries만큼 연결부 안에서 다시 보낸다 (429·529 모두 다시 보내는 상태)", async () => {
    replies.set("og", [{ status: 529, error: "overloaded" }, { status: 429, retryAfter: "0" }, { text: "드디어" }]);
    const r = await runChain("watch", [UF], route({ chain: [UF.id], maxRetries: 2, hedge: "off" }), { system: ["s"], user: "u" });
    expect(r.text).toBe("드디어");
    expect(sent).toHaveLength(3);
    expect(r.stat.fallback).toBeUndefined();
  });

  it("값: 회사가 값을 안 알려 주면 카탈로그 값 (캐시 읽기 몫 포함)", async () => {
    replies.set("og", [{ text: "{}", usage: { prompt_tokens: 1_000_000, completion_tokens: 1_000_000, prompt_tokens_details: { cached_tokens: 400_000 } } }]);
    const r = await runChain("watch", [ECO], route({ chain: [ECO.id] }), { system: ["s"], user: "u" });
    expect(r.stat).toMatchObject({ provider: "opengateway", modelId: ECO.id, model: "deepseek/deepseek-v4.1-flash-eco", input: 600_000, cacheRead: 400_000, output: 1_000_000 });
    expect(r.stat.cost).toBeCloseTo(0.6 * 0.03 + 0.4 * 0.0006 + 1 * 0.12, 9);
  });
});

describe("값 (100만 토큰당 달러)", () => {
  const M = 1_000_000;
  const only = (k: "input" | "output" | "cacheRead" | "cacheWrite") => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, [k]: M });
  it("UltraFast는 정가 (시간대 할인은 돈 한도에 안 넣는다), Eco는 지금 청구 값", () => {
    expect([costOf(UF.id, only("input")), costOf(UF.id, only("output")), costOf(UF.id, only("cacheRead"))]).toEqual([0.3, 1.2, 0.006]);
    expect([costOf(ECO.id, only("input")), costOf(ECO.id, only("output")), costOf(ECO.id, only("cacheRead"))].map((x) => +x.toFixed(6))).toEqual([0.03, 0.12, 0.0006]);
    // 캐시 쓰기 값이 따로 없으면 입력 값 (덜 잡히지 않게)
    expect(costOf(UF.id, only("cacheWrite"))).toBe(0.3);
  });
  it("Claude는 직접 연결과 같은 값 (캐시 쓰기 1.25배)", () => {
    for (const [og, direct] of [["og:sonnet-5.5", "sonnet-5.5"], ["og:haiku-5.5", "haiku-5.5"]]) expect(MODELS[og].price).toEqual(MODELS[direct].price);
    expect(costOf(OS.id, { input: M, output: M, cacheRead: M, cacheWrite: M })).toBeCloseTo(2 + 10 + 0.1 + 2.5, 9);
    expect(costOf(OH.id, { input: M, output: M, cacheRead: M, cacheWrite: M })).toBeCloseTo(0.1 + 0.5 + 0.01 + 0.125, 9);
  });
  it("회사 이름(model)으로 찾아도 og: 값 (OpenRouter·Anthropic 이름과 안 겹친다)", () => {
    expect(costOf("deepseek/deepseek-v4.1-flash-eco", only("input"))).toBeCloseTo(0.03, 9);
    expect(costOf("claude-haiku-5-5", only("cacheWrite"))).toBeCloseTo(0.125, 9); // 원래대로 Anthropic 직접
  });
});

describe("고른 길로 부르기 (direct, 가짜 흐름)", () => {
  const fake: StreamFn = async function* (spec): AsyncGenerator<Chunk> {
    yield { type: "text", delta: spec.id };
    yield { type: "done", stop: "end", usage: { input: 1000, output: 10, cacheRead: 0, cacheWrite: 0 } };
  };
  it("MEETY_ROUTE_WATCH로 og:를 고르고 키가 있으면 그 모델이 받는다. 키가 없으면 예전 줄", async () => {
    setStreamForTest(fake);
    process.env.MEETY_ROUTE_WATCH = "og:deepseek-v4.1-flash-ultrafast,haiku-5.5";
    const off = await direct("watch", { system: [], user: "x" });
    expect(off.stat.modelId).toBe("haiku-5.5");
    process.env.OPENGATEWAY_API_KEY = "test-og";
    const on = await direct("watch", { system: [], user: "x" });
    expect(on.stat).toMatchObject({ role: "watch", modelId: UF.id, provider: "opengateway" });
    expect(on.stat.cost).toBeCloseTo((1000 * 0.3 + 10 * 1.2) / 1e6, 12);
  });
});
