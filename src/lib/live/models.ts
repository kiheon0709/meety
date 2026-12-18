// 역할 → 모델. 실제 표는 src/lib/ai/routes.ts (역할마다 주 모델과 예비), 가격은 src/lib/ai/catalog.ts.
// 이 파일은 예전 이름(ROLE_MODELS, PRICES, costOf, ModelChoice)을 그대로 쓰는 코드를 위한 얇은 겹이다.
import { findModel, MODELS, costOf as catalogCost } from "../ai/catalog";
import { PROVIDERS, routeOf, usableChain } from "../ai/routes";
import type { ModelSpec, Price, Provider } from "../ai/types";
import type { ModelRole } from "./contract";

export type { Provider };

export interface ModelChoice {
  provider: Provider;
  model: string;
  id?: string; // catalog id (있으면 이걸로 찾는다)
  // 회의 중엔 빨라야 해서 생각(thinking)을 끈다. Haiku 5.5는 "disabled", Sonnet 5.5는 "between_tools".
  thinkingOff?: "disabled" | "between_tools";
  effort?: "low" | "medium" | "high";
  // 첫 토큰이 이 시간(ms) 안에 안 오면 같은 요청을 하나 더 보낸다 (지연 꼬리 자르기)
  hedgeMs?: number;
}

export function choiceOf(spec: ModelSpec, hedgeMs?: number): ModelChoice {
  return { provider: spec.provider, model: spec.model, id: spec.id, thinkingOff: spec.thinkingOff, effort: spec.effort, ...(hedgeMs ? { hedgeMs } : {}) };
}

// 객체로 고른 모델을 catalog 모양으로. 생각 끄기와 effort는 고른 쪽 값을 그대로 따른다 (안 적었으면 켠 것)
export function specOfChoice(c: ModelChoice | string): ModelSpec {
  if (typeof c === "string") {
    const s = MODELS[c];
    if (!s) throw new Error(`모르는 모델 id: ${c}`);
    return s;
  }
  const base = (c.id && MODELS[c.id]) || [findModel(c.model)].find((s) => s?.provider === c.provider);
  const fallback: ModelSpec = {
    id: c.id ?? `${c.provider}:${c.model}`,
    provider: c.provider,
    model: c.model,
    price: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    json: c.provider === "anthropic" ? "schema" : "object",
    cache: c.provider === "anthropic" ? "explicit" : "auto",
  };
  return { ...(base ?? fallback), thinkingOff: c.thinkingOff, effort: c.effort };
}

// 대입으로 덮은 역할 (scripts/live-eval.ts --watch). 덮으면 그 역할은 그 모델 하나로만 부른다.
export const roleOverride: Partial<Record<ModelRole, ModelChoice>> = {};

function primary(role: ModelRole): ModelChoice {
  const route = routeOf(role);
  const spec = usableChain(route)[0] ?? MODELS[route.chain[0]];
  return choiceOf(spec, route.hedge === "off" ? undefined : route.firstTokenMs);
}

// 역할별 주 모델 (보기용). 읽으면 routes.ts 표의 첫 모델(키 있는 것), 대입하면 그 역할을 덮는다.
export const ROLE_MODELS = {} as Record<ModelRole, ModelChoice>;
for (const role of ["watch", "speak", "verify", "summarize", "extract"] as const)
  Object.defineProperty(ROLE_MODELS, role, {
    enumerable: true,
    get: () => roleOverride[role] ?? primary(role),
    set: (v: ModelChoice) => {
      roleOverride[role] = v;
    },
  });

// 회사별 키 환경변수 (예전 이름)
export const PROVIDER_ENV: Record<Provider, { key: string }> = Object.fromEntries(Object.entries(PROVIDERS).map(([k, v]) => [k, { key: v.key }])) as Record<Provider, { key: string }>;

// $/MTok. id와 회사에 보내는 이름 둘 다로 찾을 수 있다 (예: "haiku-5.5", "claude-haiku-5-5")
export const PRICES: Record<string, Price> = {};
for (const s of Object.values(MODELS)) {
  PRICES[s.id] = s.price;
  PRICES[s.model] ??= s.price;
}

export function costOf(model: string, u: { input: number; output: number; cacheRead: number; cacheWrite: number }): number {
  return catalogCost(model, u);
}

// 부름·1:1 대답 모델 (기본은 역할 표의 speak). LIVE_ANSWER_MODEL=haiku면 Haiku — 첫 소리 빠르기 실험
export const ANSWER_MODEL: ModelChoice | undefined = process.env.LIVE_ANSWER_MODEL === "haiku" ? choiceOf(MODELS["haiku-5.5"], routeOf("watch").firstTokenMs) : undefined;
