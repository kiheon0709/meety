// 장애 견디기: 가짜 OpenAI 호환 서버(OpenRouter 자리)가 429, 5xx, 멈춤을 낼 때 라우터가 예비 모델로 넘어가고,
// 실패한 모델은 잠깐 쉬었다가 다시 살아나면 돌아오는지 본다. 실제 연결부(openai-compat.ts)를 그대로 쓴다.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { MODELS } from "../../src/lib/ai/catalog";
import { buildBody } from "../../src/lib/ai/openai-compat";
import { coolingDown, resetCooldown, runChain } from "../../src/lib/ai/router";
import type { Route } from "../../src/lib/ai/types";
import { classifyError } from "../../src/lib/ai/errors";
import { ROUTES } from "../../src/lib/ai/routes";
import { z } from "zod";

// 모델 이름마다 다음 대답을 정한다
type Plan = { status?: number; retryAfter?: string; hang?: boolean; text?: string; delayMs?: number };
const plans = new Map<string, Plan[]>();
const seen: string[] = [];
const cut: string[] = []; // 끝까지 받기 전에 우리 쪽이 끊은 요청
let server: http.Server;

beforeAll(async () => {
  server = http.createServer((rq, res) => {
    let raw = "";
    rq.on("data", (c) => (raw += c));
    rq.on("end", () => {
      const body = JSON.parse(raw);
      // 회사 하나로 묶은 것(only 하나)은 "모델@회사"로 따로 정할 수 있다
      const one = body.provider?.only?.length === 1 ? `${body.model}@${body.provider.only[0]}` : "";
      seen.push(one || body.model);
      const p = (plans.get(one)?.length ? plans.get(one) : plans.get(body.model))?.shift() ?? {};
      res.on("close", () => {
        if (!res.writableEnded) cut.push(one || body.model);
      });
      const go = () => {
        if (p.hang) return; // 아무것도 안 보냄
        if (p.status) {
          res.writeHead(p.status, p.retryAfter ? { "retry-after": p.retryAfter } : {});
          return res.end(JSON.stringify({ error: { message: `fake ${p.status}` } }));
        }
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(`data: ${JSON.stringify({ provider: "Fake", choices: [{ delta: { content: p.text ?? "ok" } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 1, cost: 0.00001 } })}\n\n`);
        res.end("data: [DONE]\n\n");
      };
      if (p.delayMs) setTimeout(go, p.delayMs);
      else go();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  process.env.MEETY_BASE_URL_OPENROUTER = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.OPENROUTER_API_KEY = "test-or";
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
  delete process.env.MEETY_BASE_URL_OPENROUTER;
  delete process.env.OPENROUTER_API_KEY;
});
beforeEach(() => {
  plans.clear();
  seen.length = 0;
  cut.length = 0;
  resetCooldown();
});

const DS = MODELS["or:deepseek-v4.1-flash"];
const HK = MODELS["or:haiku-5.5"];
const watch = (o: Partial<Route> = {}): Route => ({ chain: [DS.id, HK.id], timeoutMs: 3000, firstTokenMs: 900, hedge: "next", maxRetries: 0, ...o });
const run = (route = watch()) => runChain("watch", [DS, HK], route, { system: ["s"], user: "u" });

describe("장애 견디기 (가짜 OpenRouter)", () => {
  it("DeepSeek이 429면 예비(Haiku)가 받고, DeepSeek은 retry-after 동안 쉰다", async () => {
    plans.set(DS.model, [{ status: 429, retryAfter: "1" }]);
    plans.set(HK.model, [{ text: "haiku" }, { text: "haiku2" }]);
    const r = await run();
    expect(r.text).toBe("haiku");
    expect(r.stat.fallback).toEqual({ from: DS.id, kind: "rate_limit" });
    expect(coolingDown(DS.id)).toBe(true);
    // 쉬는 동안은 DeepSeek을 건너뛰고 바로 Haiku
    seen.length = 0;
    const r2 = await run();
    expect(r2.text).toBe("haiku2");
    expect(seen).toEqual([HK.model]);
  });

  it("쉬는 시간이 끝나면 다시 DeepSeek이 먼저 받는다 (다시 살아남)", async () => {
    plans.set(DS.model, [{ status: 429, retryAfter: "1" }, { text: "ds-back" }]);
    plans.set(HK.model, [{ text: "haiku" }]);
    await run();
    await new Promise((r) => setTimeout(r, 1100));
    expect(coolingDown(DS.id)).toBe(false);
    seen.length = 0;
    const r = await run();
    expect(r.text).toBe("ds-back");
    expect(seen).toEqual([DS.model]);
  });

  it("5xx면 예비로 넘어가고 30초 쉰다", async () => {
    plans.set(DS.model, [{ status: 503 }]);
    plans.set(HK.model, [{ text: "haiku" }]);
    const r = await run();
    expect(r.stat.fallback?.kind).toBe("overloaded");
    expect(coolingDown(DS.id)).toBe(true);
    expect(coolingDown(DS.id, Date.now() + 31_000)).toBe(false);
  });

  it("첫 토큰이 안 오고 멈추면 0.9초에 예비로 헤지해서 받는다", async () => {
    plans.set(DS.model, [{ hang: true }]);
    plans.set(HK.model, [{ text: "haiku" }]);
    const t0 = Date.now();
    const r = await run();
    expect(r.text).toBe("haiku");
    expect(r.stat.hedged).toBe(true);
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  it("헤지가 없는 줄(decide 같은)은 멈추면 시간 상한에서 timeout으로 끝난다", async () => {
    plans.set(DS.model, [{ hang: true }]);
    const e = await run(watch({ hedge: "off", timeoutMs: 500 })).catch((x) => x);
    expect(classifyError(e).kind).toBe("timeout");
  });

  it("둘 다 막히면 마지막 에러를 그대로 (회의는 classifyError로 버틸 방법을 정함)", async () => {
    plans.set(DS.model, [{ status: 429 }]);
    plans.set(HK.model, [{ status: 502 }]);
    const e = await run().catch((x) => x);
    expect(classifyError(e).kind).toBe("overloaded");
    expect(coolingDown(DS.id) && coolingDown(HK.id)).toBe(true);
  });

  it("둘 다 쉬는 중이면 그래도 원래 순서로 부른다 (아무것도 안 부르진 않음)", async () => {
    plans.set(DS.model, [{ status: 429 }, { text: "ds" }]);
    plans.set(HK.model, [{ status: 429 }]);
    await run().catch(() => {});
    seen.length = 0;
    const r = await run();
    expect(r.text).toBe("ds");
    expect(seen[0]).toBe(DS.model);
  });
});

describe("같은 모델을 다른 회사로 받는 예비", () => {
  it("값 우선(watch, summarize)은 Cohere 먼저, 빠름 우선(lead, decide)은 Together 먼저 (ZDR, 학습 금지 그대로)", () => {
    const v = buildBody(MODELS["or:deepseek-v4.1-flash@value"], { system: [], user: "x", maxTokens: 10, timeoutMs: 1000, maxRetries: 0 });
    expect(v.provider).toEqual({ zdr: true, data_collection: "deny", only: ["cohere", "together", "fireworks", "baseten"], order: ["cohere", "together", "fireworks", "baseten"], allow_fallbacks: true });
    const b = buildBody(DS, { system: [], user: "x", maxTokens: 10, timeoutMs: 1000, maxRetries: 0 });
    expect(b.provider).toEqual({ zdr: true, data_collection: "deny", only: ["together", "fireworks", "cohere", "baseten"], order: ["together", "fireworks", "cohere", "baseten"], allow_fallbacks: true });
  });
});

describe("summarize: Relace가 JSON을 깨뜨리면 다음 회사(Cohere 먼저)로 한 번 다시", () => {
  const RL = MODELS["or:deepseek-v4.1-flash@relace"];
  const VAL = MODELS["or:deepseek-v4.1-flash@value"];
  const Out = z.object({ summary: z.string() });
  const sum = () => runChain("summarize", [RL, VAL], ROUTES.summarize, { system: ["s"], user: "u", schema: Out });

  it("깨진 JSON이면 같은 모델을 Cohere 먼저 줄로 다시 보내 받고, Relace는 쉬지 않는다", async () => {
    plans.set(`${RL.model}@relace`, [{ text: '{"summary": 3' }, { text: '{"summary":"다음"}' }]);
    plans.set(VAL.model, [{ text: '{"summary":"코히어"}' }]);
    const r = await sum();
    expect(r.out).toEqual({ summary: "코히어" });
    expect(r.stat.fallback).toEqual({ from: RL.id, kind: "bad_output" });
    expect(seen).toEqual([`${RL.model}@relace`, VAL.model]);
    // 모양이 한 번 틀린 건 회사 고장이 아니라서 다음 요약은 다시 Relace가 먼저 받는다
    expect(coolingDown(RL.id)).toBe(false);
    seen.length = 0;
    const r2 = await sum();
    expect(r2.out).toEqual({ summary: "다음" });
    expect(seen).toEqual([`${RL.model}@relace`]);
  });

  it("Relace가 429면 Cohere 먼저 줄이 받고 Relace는 잠깐 쉰다", async () => {
    plans.set(`${RL.model}@relace`, [{ status: 429, retryAfter: "1" }]);
    plans.set(VAL.model, [{ text: '{"summary":"코히어"}' }]);
    const r = await sum();
    expect(r.out).toEqual({ summary: "코히어" });
    expect(coolingDown(RL.id)).toBe(true);
  });
});

describe("lead: Together와 Fireworks에 같이 보내 먼저 온 쪽 (11/10 낮)", () => {
  const FW = MODELS["or:deepseek-v4.1-flash@fireworks"];
  const lead = () => runChain("lead", [DS, FW, HK], ROUTES.lead, { system: ["s"], user: "u", onText: () => {} });

  it("lead 줄은 처음부터 둘을 같이 보낸다 (헤지 0초, 둘째가 Fireworks)", () => {
    expect(ROUTES.lead).toMatchObject({ chain: [DS.id, FW.id, "haiku-5.5", "or:haiku-5.5"], firstTokenMs: 0, hedge: "next" });
  });

  it("Together가 늦으면 Fireworks가 이기고, Together는 끊고, 진 쪽 값은 abandoned에 어림으로 남는다", async () => {
    plans.set(DS.model, [{ delayMs: 600, text: "together" }]);
    plans.set(`${FW.model}@fireworks`, [{ delayMs: 50, text: "fireworks" }]);
    const t0 = Date.now();
    const r = await lead();
    expect(r.text).toBe("fireworks");
    expect(r.stat).toMatchObject({ modelId: FW.id, hedged: true });
    expect(Date.now() - t0).toBeLessThan(500);
    expect(seen.sort()).toEqual([DS.model, `${FW.model}@fireworks`].sort());
    await new Promise((x) => setTimeout(x, 50));
    expect(cut).toEqual([DS.model]);
    // 가짜 서버 usage: 입력 10토큰 → Together 값표 $0.3/100만 × 10, 출력 0
    expect(r.stat.abandoned).toEqual([{ modelId: DS.id, estCostUsd: (10 * 0.3) / 1e6 }]);
    expect(r.stat.cost).toBe(0.00001); // 이긴 쪽은 회사가 알려 준 값
  });

  it("Together가 빠르면 Together가 이기고 Fireworks를 끊는다", async () => {
    plans.set(DS.model, [{ delayMs: 20, text: "together" }]);
    plans.set(`${FW.model}@fireworks`, [{ delayMs: 600, text: "fireworks" }]);
    const r = await lead();
    expect(r.text).toBe("together");
    expect(r.stat.abandoned?.map((x) => x.modelId)).toEqual([FW.id]);
    await new Promise((x) => setTimeout(x, 50));
    expect(cut).toEqual([`${FW.model}@fireworks`]);
  });

  it("Together가 429면 같이 보낸 Fireworks가 받고 Haiku까지 안 간다", async () => {
    plans.set(DS.model, [{ status: 429 }]);
    plans.set(`${FW.model}@fireworks`, [{ delayMs: 100, text: "fireworks" }]);
    const r = await lead();
    expect(r.text).toBe("fireworks");
    expect(seen).not.toContain(HK.model);
    expect(r.stat.abandoned).toBeUndefined(); // 끊은 게 아니라 실패한 것
  });
});

