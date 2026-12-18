// 모델 목록과 가격. 가격은 이 파일 한 곳에만 둔다 (live/models.ts, agent.ts, ingest/config.ts가 여기서 읽는다).
// OpenRouter 이름과 값은 2026-11-10 https://openrouter.ai/api/v1/models 와 /endpoints 에서 읽었다.
// Groq·Cerebras·Gemini·OpenAI 직접 연결의 모델 이름은 키가 없어 아직 불러 보지 못했다.
import type { ModelSpec, Price, Usage } from "./types";

const p = (input: number, output: number, cacheRead: number, cacheWrite = input): Price => ({ input, output, cacheRead, cacheWrite });

// 오픈 모델은 생각을 끈다. gpt-oss는 끌 수 없어 가장 낮게.
const NO_THINK = { reasoning: { enabled: false } };
const LOW_THINK = { reasoning: { effort: "low" } };

const LIST: ModelSpec[] = [
  // ── Anthropic 직접 ── 캐시 쓰기는 입력의 1.25배, 읽기는 Haiku 0.1배, Sonnet·Opus 0.05배
  { id: "haiku-5.5", provider: "anthropic", model: "claude-haiku-5-5", price: p(0.1, 0.5, 0.01, 0.125), json: "schema", cache: "explicit", thinkingOff: "disabled", effort: "low" },
  { id: "sonnet-5.5", provider: "anthropic", model: "claude-sonnet-5-5", price: p(2, 10, 0.1, 2.5), json: "schema", cache: "explicit", thinkingOff: "between_tools", effort: "low" },
  { id: "opus-5.5", provider: "anthropic", model: "claude-opus-5-5", price: p(4, 20, 0.2, 5), json: "schema", cache: "explicit" },

  // ── OpenRouter ── 모든 요청에 zdr: true, data_collection: deny (openai-compat.ts).
  // ZDR 엔드포인트(/api/v1/endpoints/zdr, 11/10)가 있는 회사로만 묶는다. 값은 그 회사 값.
  // 생각(reasoning)을 끌 수 없는 모델은 reasoningPad만큼 max_tokens를 더 준다 (생각 토큰이 답 자리를 먹지 않게)
  // 닫힌 모델
  { id: "or:haiku-5.5", provider: "openrouter", model: "anthropic/claude-haiku-5.5", price: p(0.1, 0.5, 0.01, 0.125), json: "schema", cache: "explicit", body: NO_THINK, orProvider: { only: ["google-vertex", "amazon-bedrock"] } },
  { id: "or:haiku-5.5@vertex", provider: "openrouter", model: "anthropic/claude-haiku-5.5", price: p(0.1, 0.5, 0.01, 0.125), json: "schema", cache: "explicit", body: NO_THINK, orProvider: { only: ["google-vertex"], allow_fallbacks: false } },
  { id: "or:haiku-5.5@bedrock", provider: "openrouter", model: "anthropic/claude-haiku-5.5", price: p(0.1, 0.5, 0.01, 0.125), json: "schema", cache: "explicit", body: NO_THINK, orProvider: { only: ["amazon-bedrock"], allow_fallbacks: false } },
  // Sonnet 5.5는 OpenRouter(Vertex, Bedrock)에서 생각을 끌 수 없다: enabled:false면 400 "Reasoning is mandatory" (11/14, 말하기 경로 예비가 늘 실패했다)
  { id: "or:sonnet-5.5", provider: "openrouter", model: "anthropic/claude-sonnet-5.5", price: p(2, 10, 0.1, 2.5), json: "schema", cache: "explicit", body: { reasoning: { effort: "minimal" } }, reasoningPad: 400, orProvider: { only: ["google-vertex", "amazon-bedrock"] } },
  { id: "or:gpt-6-luna", provider: "openrouter", model: "openai/gpt-6-luna", price: p(0.1, 0.5, 0.01), json: "schema", cache: "auto", body: { reasoning: { effort: "minimal" } }, reasoningPad: 400, orProvider: { only: ["azure"] } },
  { id: "or:gpt-6.1-terra", provider: "openrouter", model: "openai/gpt-6.1-terra", price: p(1, 5, 0.05), json: "schema", cache: "auto", body: { reasoning: { effort: "minimal" } }, reasoningPad: 400, orProvider: { only: ["azure"] } },
  { id: "or:gemini-3.8-flash", provider: "openrouter", model: "google/gemini-3.8-flash", price: p(0.75, 3.75, 0.075), json: "schema", cache: "auto", body: { reasoning: { effort: "minimal" } }, reasoningPad: 400, orProvider: { only: ["google-vertex"] } },
  { id: "or:gemini-3.5-flash-lite", provider: "openrouter", model: "google/gemini-3.5-flash-lite", price: p(0.3, 2.5, 0.03), json: "schema", cache: "auto", body: { reasoning: { effort: "minimal" } }, reasoningPad: 400, orProvider: { only: ["google-vertex"] } },
  { id: "or:gemini-3.1-flash-lite", provider: "openrouter", model: "google/gemini-3.1-flash-lite", price: p(0.25, 1.5, 0.025), json: "schema", cache: "auto", body: NO_THINK, orProvider: { only: ["google-vertex"] } },
  { id: "or:grok-4.3", provider: "openrouter", model: "x-ai/grok-4.3", price: p(1.25, 2.5, 0.31), json: "schema", cache: "auto", body: NO_THINK, reasoningPad: 400, orProvider: { only: ["xai"] } },
  { id: "or:solar-mini4", provider: "openrouter", model: "upstage/solar-mini4", price: p(0.05, 0.2, 0.005), json: "schema", cache: "auto", orProvider: { only: ["upstage"] } },
  { id: "or:solar-pro4", provider: "openrouter", model: "upstage/solar-pro4", price: p(0.15, 0.6, 0.03), json: "schema", cache: "auto", body: NO_THINK, orProvider: { only: ["upstage"] } },
  { id: "or:mistral-small-2603", provider: "openrouter", model: "mistralai/mistral-small-2603", price: p(0.15, 0.6, 0.015), json: "schema", cache: "auto", orProvider: { only: ["mistral"] } },
  { id: "or:ministral-8b", provider: "openrouter", model: "mistralai/ministral-8b-2512", price: p(0.15, 0.15, 0.015), json: "schema", cache: "auto", orProvider: { only: ["mistral"] } },
  // 오픈 모델, 회사별
  { id: "or:gpt-oss-120b", provider: "openrouter", model: "openai/gpt-oss-120b", price: p(0.15, 0.6, 0.075), json: "schema", cache: "auto", body: LOW_THINK, reasoningPad: 300, orProvider: { sort: "latency" } },
  { id: "or:gpt-oss-120b@cerebras", provider: "openrouter", model: "openai/gpt-oss-120b", price: p(0.35, 0.75, 0.35), json: "schema", cache: "auto", body: LOW_THINK, reasoningPad: 300, orProvider: { only: ["cerebras"], allow_fallbacks: false } },
  { id: "or:gpt-oss-120b@groq", provider: "openrouter", model: "openai/gpt-oss-120b", price: p(0.15, 0.6, 0.075), json: "schema", cache: "auto", body: LOW_THINK, reasoningPad: 300, orProvider: { only: ["groq"], allow_fallbacks: false } },
  { id: "or:gpt-oss-120b@sambanova", provider: "openrouter", model: "openai/gpt-oss-120b", price: p(0.14, 0.95, 0.14), json: "schema", cache: "auto", body: LOW_THINK, reasoningPad: 300, orProvider: { only: ["sambanova"], allow_fallbacks: false } },
  { id: "or:gpt-oss-20b@groq", provider: "openrouter", model: "openai/gpt-oss-20b", price: p(0.075, 0.3, 0.037), json: "schema", cache: "auto", body: LOW_THINK, reasoningPad: 300, orProvider: { only: ["groq"], allow_fallbacks: false } },
  { id: "or:qwen3.8-27b@cerebras", provider: "openrouter", model: "qwen/qwen3.8-27b", price: p(0.99, 1.49, 0.99), json: "schema", cache: "auto", body: NO_THINK, reasoningPad: 300, orProvider: { only: ["cerebras"], allow_fallbacks: false } },
  { id: "or:qwen3.6-35b-a3b", provider: "openrouter", model: "qwen/qwen3.6-35b-a3b", price: p(0.1, 0.9, 0.025), json: "object", cache: "auto", body: NO_THINK, orProvider: { only: ["deepinfra", "parasail", "coreweave"], sort: "latency" } },
  { id: "or:llama-3.3-70b@groq", provider: "openrouter", model: "meta-llama/llama-3.3-70b-instruct", price: p(0.59, 0.79, 0.59), json: "object", cache: "none", orProvider: { only: ["groq"], allow_fallbacks: false } },
  { id: "or:llama-3.1-8b@groq", provider: "openrouter", model: "meta-llama/llama-3.1-8b-instruct", price: p(0.05, 0.08, 0.05), json: "object", cache: "none", orProvider: { only: ["groq"], allow_fallbacks: false } },
  { id: "or:deepseek-v4-flash@fireworks", provider: "openrouter", model: "deepseek/deepseek-v4-flash", price: p(0.105, 0.21, 0.105), json: "object", cache: "auto", body: NO_THINK, orProvider: { only: ["fireworks"], allow_fallbacks: false } },
  // 같은 모델을 다른 회사로 받는 예비: Together(가장 빠름)가 429·5xx면 OpenRouter가 Fireworks, Cohere, Baseten 차례로 넘긴다.
  // 11/10 낮 lead 회사별 측정(lead-hosts): 첫 토큰 p50 Together 0.41초, Fireworks 0.57초(p90 0.60초로 가장 고름), Cohere 0.51초, Baseten 0.63초(캐시 빌 때 1.4초).
  // Nebius는 ZDR 목록에서 빠져 뺐다
  { id: "or:deepseek-v4.1-flash", provider: "openrouter", model: "deepseek/deepseek-v4.1-flash", price: p(0.3, 1.2, 0.006), json: "object", cache: "auto", body: NO_THINK, orProvider: { only: ["together", "fireworks", "cohere", "baseten"], order: ["together", "fireworks", "cohere", "baseten"], allow_fallbacks: true } },
  { id: "or:deepseek-v4.1-flash@fireworks", provider: "openrouter", model: "deepseek/deepseek-v4.1-flash", price: p(0.3, 1.2, 0.006), json: "object", cache: "auto", body: NO_THINK, orProvider: { only: ["fireworks"], allow_fallbacks: false } },
  // 값 우선 순서: Cohere(fp8) 먼저. 11/10 아침 회사별 측정에서 watch 68개 판단이 Together와 똑같고(어긋남 6/6, 헛어긋남 0, 합의 7/7),
  // 요약은 Haiku에 10승 1패. 캐시 적중 97~99%, 호출당 값은 Together의 약 1/3. 대신 watch 전체가 0.84초로 Together(0.59~0.72초)보다 느리다.
  // 그래서 watch와 summarize만 이걸 쓰고, 빠르기가 급한 lead와 decide는 위 Together 먼저인 것을 쓴다
  { id: "or:deepseek-v4.1-flash@value", provider: "openrouter", model: "deepseek/deepseek-v4.1-flash", price: p(0.195, 0.66, 0.003), json: "object", cache: "auto", body: NO_THINK, orProvider: { only: ["cohere", "together", "fireworks", "baseten"], order: ["cohere", "together", "fireworks", "baseten"], allow_fallbacks: true } },
  // DeepSeek V4.1 Flash를 회사 하나로 묶은 것 (회사별 캐시·값 비교, 11/10 아침). 값은 ZDR 엔드포인트 목록 값, 실제 값은 OpenRouter가 알려 준다
  { id: "or:deepseek-v4.1-flash@together", provider: "openrouter", model: "deepseek/deepseek-v4.1-flash", price: p(0.3, 1.2, 0.006), json: "object", cache: "auto", body: NO_THINK, orProvider: { only: ["together"], allow_fallbacks: false } },
  { id: "or:deepseek-v4.1-flash@baseten", provider: "openrouter", model: "deepseek/deepseek-v4.1-flash", price: p(0.3, 1.2, 0.007), json: "object", cache: "auto", body: NO_THINK, orProvider: { only: ["baseten"], allow_fallbacks: false } },
  { id: "or:deepseek-v4.1-flash@deepinfra", provider: "openrouter", model: "deepseek/deepseek-v4.1-flash", price: p(0.14, 0.42, 0.0042), json: "object", cache: "auto", body: NO_THINK, orProvider: { only: ["deepinfra"], allow_fallbacks: false } },
  { id: "or:deepseek-v4.1-flash@coreweave", provider: "openrouter", model: "deepseek/deepseek-v4.1-flash", price: p(0.13, 0.65, 0.002), json: "object", cache: "auto", body: NO_THINK, orProvider: { only: ["coreweave"], allow_fallbacks: false } },
  { id: "or:deepseek-v4.1-flash@inference-net", provider: "openrouter", model: "deepseek/deepseek-v4.1-flash", price: p(0.103, 0.6, 0.008), json: "object", cache: "auto", body: NO_THINK, orProvider: { only: ["inference-net"], allow_fallbacks: false } },
  { id: "or:deepseek-v4.1-flash@morph", provider: "openrouter", model: "deepseek/deepseek-v4.1-flash", price: p(0.022, 0.4, 0.004), json: "object", cache: "auto", body: NO_THINK, orProvider: { only: ["morph"], allow_fallbacks: false } },
  { id: "or:deepseek-v4.1-flash@relace", provider: "openrouter", model: "deepseek/deepseek-v4.1-flash", price: p(0.006, 0.5, 0.005), json: "object", cache: "auto", body: NO_THINK, orProvider: { only: ["relace"], allow_fallbacks: false } },
  { id: "or:deepseek-v4.1-flash@cohere", provider: "openrouter", model: "deepseek/deepseek-v4.1-flash", price: p(0.195, 0.66, 0.003), json: "object", cache: "auto", body: NO_THINK, orProvider: { only: ["cohere"], allow_fallbacks: false } },
  { id: "or:minimax-m3.1-flash@sambanova", provider: "openrouter", model: "minimax/minimax-m3.1-flash", price: p(0.15, 0.6, 0.015), json: "object", cache: "auto", body: { reasoning: { effort: "minimal" } }, reasoningPad: 300, orProvider: { only: ["sambanova"], allow_fallbacks: false } },
  { id: "or:minimax-m3.1-flash@fireworks", provider: "openrouter", model: "minimax/minimax-m3.1-flash", price: p(0.15, 0.6, 0.015), json: "object", cache: "auto", body: { reasoning: { effort: "minimal" } }, reasoningPad: 300, orProvider: { only: ["fireworks"], allow_fallbacks: false } },
  { id: "or:glm-5.3-flash@fireworks", provider: "openrouter", model: "z-ai/glm-5.3-flash", price: p(0.15, 0.5, 0.03), json: "object", cache: "auto", body: { reasoning: { effort: "minimal" } }, reasoningPad: 300, orProvider: { only: ["fireworks"], allow_fallbacks: false } },
  { id: "or:gemma-4-31b@sambanova", provider: "openrouter", model: "google/gemma-4-31b-it", price: p(0.38, 1.15, 0.38), json: "object", cache: "none", orProvider: { only: ["sambanova"], allow_fallbacks: false } },
  { id: "or:gemma-4-26b-a4b", provider: "openrouter", model: "google/gemma-4-26b-a4b-it", price: p(0.1, 0.3, 0.1), json: "object", cache: "auto", orProvider: { only: ["deepinfra", "coreweave", "cloudflare"], sort: "latency" } },
  { id: "or:kimi-k2.6", provider: "openrouter", model: "moonshotai/kimi-k2.6", price: p(0.95, 4, 0.16), json: "object", cache: "auto", body: NO_THINK, reasoningPad: 300, orProvider: { only: ["moonshotai"] } },
  { id: "or:nemotron-3.5-lightning@fireworks", provider: "openrouter", model: "nvidia/nemotron-3.5-lightning", price: p(0.05, 0.2, 0.05), json: "object", cache: "auto", body: NO_THINK, orProvider: { only: ["fireworks"], allow_fallbacks: false } },

  // ── 이 맥의 작은 모델 (mlx_lm.server, scripts/model-bench/local.sh로 하나씩 띄운다). 값은 0 (전기·장비 값 빼고)
  { id: "local:qwen3.5-4b", provider: "local", model: "mlx-community/Qwen3.5-4B-MLX-4bit", price: p(0, 0, 0), json: "prompt", cache: "auto" },
  { id: "local:qwen3.5-9b", provider: "local", model: "mlx-community/Qwen3.5-9B-MLX-4bit", price: p(0, 0, 0), json: "prompt", cache: "auto" },
  { id: "local:gemma-4-e4b", provider: "local", model: "mlx-community/gemma-4-e4b-it-4bit", price: p(0, 0, 0), json: "prompt", cache: "auto" },
  { id: "local:kanana-2-3b", provider: "local", model: "mlx-community/kanana-2-3b-instruct-4bit", price: p(0, 0, 0), json: "prompt", cache: "auto" },
  { id: "local:ministral-3-8b", provider: "local", model: "mlx-community/Ministral-3-8B-Instruct-2512-4bit", price: p(0, 0, 0), json: "prompt", cache: "auto" },
  { id: "local:exaone-4.0-1.2b", provider: "local", model: "mlx-community/exaone-4.0-1.2b-4bit", price: p(0, 0, 0), json: "prompt", cache: "auto" },

  // ── 직접 연결 (키가 들어오면 이름부터 확인) ──
  { id: "groq:gpt-oss-120b", provider: "groq", model: "openai/gpt-oss-120b", price: p(0.15, 0.6, 0.075), json: "schema", cache: "auto", body: { reasoning_effort: "low" } },
  { id: "groq:gpt-oss-20b", provider: "groq", model: "openai/gpt-oss-20b", price: p(0.075, 0.3, 0.037), json: "schema", cache: "auto", body: { reasoning_effort: "low" } },
  { id: "cerebras:gpt-oss-120b", provider: "cerebras", model: "gpt-oss-120b", price: p(0.35, 0.75, 0.35), json: "schema", cache: "auto", body: { reasoning_effort: "low" } },
  { id: "gemini:gemini-3.8-flash", provider: "gemini", model: "gemini-3.8-flash", price: p(0.75, 3.75, 0.075), json: "schema", cache: "auto", body: { reasoning_effort: "none" } },
  { id: "openai:gpt-6-luna", provider: "openai", model: "gpt-6-luna", price: p(0.1, 0.5, 0.01), json: "schema", cache: "auto", body: { reasoning_effort: "none" } },

  // ── OpenGateway (OpenAI 호환 게이트웨이) ── 기본 사슬(routes.ts ROUTES·PROFILES)에는 없다. MEETY_ROUTE_<이름>으로만 고른다.
  // 모델 이름과 값은 2026-12-09 공개 목록 https://apis.opengateway.ai/v1/models 에서 읽었다. 프롬프트 캐시는 회사가 알아서 (5분).
  // OpenRouter 칸(provider, usage, reasoning 묶음)은 안 보낸다. 생각 조절은 문서대로 reasoning_effort 하나.
  // 구조화 출력(response_format)을 어디까지 받는지는 문서로 확인 못 해 같은 모델의 or: 항목 꼴을 따랐다 (견주기에서 400이 나면 "prompt"로 내린다)
  // DeepSeek 둘: 생각 칸을 안 보내면 둘 다 생각부터 해서 짧은 max_tokens를 다 쓰고 빈 답을 준다 (12/9 실제 호출로 확인). reasoning_effort: "none"으로 끈다
  // UltraFast는 열쇠마다 동시 요청 한도가 있어 넘으면 429(Retry-After), 과부하면 529를 준다. 라우터의 있는 길(다음 줄로 넘기고 잠깐 쉬기)을 탄다
  // UltraFast 값은 시간대마다 30~70% 깎이지만 돈 한도가 덜 잡히지 않게 정가로 둔다
  { id: "og:deepseek-v4.1-flash-ultrafast", provider: "opengateway", model: "deepseek/deepseek-v4.1-flash-ultrafast", price: p(0.3, 1.2, 0.006), json: "object", cache: "auto", body: { reasoning_effort: "none" } },
  // Eco는 상시 90% 할인이라 지금 청구 값으로 둔다 (정가 0.3 / 1.2 / 0.006). 할인이 끝나면 정가로 고친다
  { id: "og:deepseek-v4.1-flash-eco", provider: "opengateway", model: "deepseek/deepseek-v4.1-flash-eco", price: p(0.03, 0.12, 0.0006), json: "object", cache: "auto", body: { reasoning_effort: "none" } },
  // Claude: 캐시 쓰기는 입력의 1.25배 (공개 목록 input_cache_write). Haiku는 생각을 끈다(none).
  // Sonnet 5.5는 OpenRouter에서 생각을 끌 수 없었으니(or:sonnet-5.5) low로 낮추고 생각 토큰 자리를 더 준다
  { id: "og:sonnet-5.5", provider: "opengateway", model: "anthropic/claude-sonnet-5-5", price: p(2, 10, 0.1, 2.5), json: "schema", cache: "auto", body: { reasoning_effort: "low" }, reasoningPad: 400 },
  { id: "og:haiku-5.5", provider: "opengateway", model: "anthropic/claude-haiku-5-5", price: p(0.1, 0.5, 0.01, 0.125), json: "schema", cache: "auto", body: { reasoning_effort: "none" } },
];

export const MODELS: Record<string, ModelSpec> = Object.fromEntries(LIST.map((m) => [m.id, m]));

// 회사에 보내는 이름으로도 찾는다 (예전 코드가 "claude-haiku-5-5"로 값을 찾는다). 같은 이름이면 앞의 것.
const BY_MODEL = new Map<string, ModelSpec>();
for (const m of LIST) if (!BY_MODEL.has(m.model)) BY_MODEL.set(m.model, m);

export function findModel(idOrModel: string): ModelSpec | undefined {
  return MODELS[idOrModel] ?? BY_MODEL.get(idOrModel);
}

export function priceOf(idOrModel: string): Price | undefined {
  return findModel(idOrModel)?.price;
}

// 값이 없는 모델이면 0 (모르는 걸 지어내지 않는다)
export function costOf(idOrModel: string, u: Usage): number {
  const pr = priceOf(idOrModel);
  if (!pr) return 0;
  return (u.input * pr.input + u.output * pr.output + u.cacheRead * pr.cacheRead + u.cacheWrite * pr.cacheWrite) / 1_000_000;
}
