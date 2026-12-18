// 회사와 상관없이 모델을 부르는 데 쓰는 모양. 설계: docs/plan/routing-interface.md
import type { ModelRole } from "../live/contract";

export type Provider = "anthropic" | "openrouter" | "groq" | "cerebras" | "gemini" | "openai" | "opengateway" | "local";

export interface Price {
  input: number; // $/MTok
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface ModelSpec {
  id: string; // 우리 이름. 같은 모델도 회사가 다르면 id가 다르다
  provider: Provider;
  model: string; // 그 회사에 보내는 이름
  price: Price;
  // 구조화 출력을 API가 어디까지 지켜 주나: schema(모양까지) > object(JSON인 것만) > prompt(지시문에 맡김)
  json: "schema" | "object" | "prompt";
  // explicit: cache_control을 붙여야 캐시. auto: 앞부분이 같으면 회사가 알아서. none: 없음
  cache: "explicit" | "auto" | "none";
  // Anthropic 생각 끄기 (Haiku 5.5는 disabled, Sonnet 5.5는 between_tools)
  thinkingOff?: "disabled" | "between_tools";
  effort?: "low" | "medium" | "high";
  // OpenAI 호환 요청 body에 그대로 섞는 값 (생각 끄기 같은 회사별 말)
  body?: Record<string, unknown>;
  // 생각 토큰을 끌 수 없는 모델: max_tokens에 이만큼 더 준다 (답 길이는 그대로)
  reasoningPad?: number;
  // OpenRouter 회사 고르기. 기본값 { zdr: true, data_collection: "deny" }에 덧붙는다
  orProvider?: { order?: string[]; only?: string[]; allow_fallbacks?: boolean; sort?: "latency" | "price" | "throughput" };
}

// research·suggest(speak 꼴)와 structure(verify 꼴)는 역할별로 모델을 따로 고를 수 있게 둔 줄이다. 기본은 speak·verify와 같다 (11/10 역할별 근거)
export type BaseRouteName = ModelRole | "decide" | "lead" | "post_verify" | "state" | "research" | "suggest" | "structure";
// 싼 모델 하네스 자리 (docs/pipeline/design/lean-models.md 4절). MEETY_LEAN에 이름을 적은 자리만 이 줄로 간다 (src/lib/ai/lean.ts)
// plan: 먼저 꺼내기(S1), answer_rest: 부름 이어 말하기(S8), conflict_speak: 어긋남 짚는 말(S4)
export type LeanRouteName = "plan" | "answer_rest" | "conflict_speak";
export type RouteName = BaseRouteName | LeanRouteName;

export interface Route {
  chain: string[]; // [주 모델, 예비 ...] 모델 id
  timeoutMs: number; // 한 번 부를 때 전체 상한 (예비로 넘어가도 이 안에서)
  firstTokenMs?: number; // 첫 토큰이 이 안에 안 오면 헤지 (0이면 처음부터 둘을 같이 보냄)
  hedge: "same" | "next" | "off";
  maxRetries: number; // 연결부 안에서 다시 보내는 횟수
}

export interface Usage {
  input: number; // 캐시 안 된 입력
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

// 연결부에 넘기는 요청 (회사 공통)
export interface StreamReq {
  system: string[];
  user: string;
  maxTokens: number;
  // API에 구조화 출력을 맡길 때만. jsonSchema는 OpenAI 호환용, zod는 Anthropic SDK용
  structured?: { jsonSchema: Record<string, unknown>; zod: unknown };
  webSearch?: { maxUses: number };
  timeoutMs: number;
  maxRetries: number;
}

export type StopReason = "end" | "max_tokens" | "refusal" | "other";

export type Chunk =
  | { type: "text"; delta: string }
  | {
      type: "done";
      usage: Usage;
      stop: StopReason;
      parsed?: unknown; // API 구조화 출력 결과
      text?: string; // 흘러온 글과 답 글이 다를 때 (웹 검색 앞말을 버린 답)
      costUsd?: number; // 회사가 알려 준 실제 값 (OpenRouter)
      servedBy?: string; // OpenRouter가 실제로 보낸 회사
      extra?: unknown; // 연결부별 덧붙임 (Anthropic 웹 검색 결과)
    };

export type StreamFn = (spec: ModelSpec, req: StreamReq, signal: AbortSignal) => AsyncIterable<Chunk>;
