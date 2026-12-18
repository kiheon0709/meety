// 역할 → [주 모델, 예비 ...]. 모델을 바꾸려면 이 표의 chain만 고친다.
// 배포 때는 MEETY_ROUTE_<이름>="모델id,모델id" 로 코드 없이 덮는다 (예: MEETY_ROUTE_WATCH="haiku-5.5,or:gpt-6-luna").
import { MODELS } from "./catalog";
import { leanSites } from "./lean";
import type { BaseRouteName, LeanRouteName, ModelSpec, Provider, Route, RouteName } from "./types";

// 회사별 키와 주소. 키가 없으면 그 회사 모델은 chain에서 빠진다.
export const PROVIDERS: Record<Provider, { key: string; baseUrl: string; baseUrlEnv?: string }> = {
  anthropic: { key: "ANTHROPIC_API_KEY", baseUrl: "" },
  openrouter: { key: "OPENROUTER_API_KEY", baseUrl: "https://openrouter.ai/api/v1" },
  groq: { key: "GROQ_API_KEY", baseUrl: "https://api.groq.com/openai/v1" },
  cerebras: { key: "CEREBRAS_API_KEY", baseUrl: "https://api.cerebras.ai/v1" },
  gemini: { key: "GEMINI_API_KEY", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai" },
  openai: { key: "OPENAI_API_KEY", baseUrl: "https://api.openai.com/v1", baseUrlEnv: "OPENAI_BASE_URL" },
  // OpenAI 호환 게이트웨이. 아래 ROUTES·PROFILES에는 안 넣었다: 키가 있어도 MEETY_ROUTE_<이름>="og:..."로 고를 때만 부른다
  opengateway: { key: "OPENGATEWAY_API_KEY", baseUrl: "https://apis.opengateway.ai/v1" },
  // 이 맥(또는 음성 서버 옆)에서 도는 mlx_lm.server 같은 OpenAI 호환 서버. 키 대신 MEETY_LOCAL_LLM=1로 켠다
  local: { key: "MEETY_LOCAL_LLM", baseUrl: "http://127.0.0.1:8790/v1", baseUrlEnv: "MEETY_BASE_URL_LOCAL" },
};

export function hasKeyFor(provider: Provider): boolean {
  return !!process.env[PROVIDERS[provider].key];
}

// 근거: docs/plan/routing-results.md (11/10 측정). 품질이 Claude와 같거나 나은 역할만 바꿨다.
// OpenRouter 키가 없으면 or: 모델이 빠져서 예전과 똑같이 Haiku·Sonnet만 쓴다.
// - watch: DeepSeek V4.1 Flash. 대본 watch 68개에서 어긋남 6/6·헛어긋남 0(Haiku 6/6·1), 합의 7/7 같음. 첫 토큰 0.40초(Haiku 0.91초)
//   첫 토큰이 0.9초 안에 안 오면 Haiku로 헤지(p90 0.53초라 드묾). 실패하면 바로 Haiku (재시도로 시간 안 씀)
// - summarize: DeepSeek V4.1 Flash. 이름 가린 비교 채점 10승 1패, 지어냄 0(Haiku 7), 전체 0.79초(Haiku 1.75초)
// - decide: DeepSeek V4.1 Flash. 대본 67줄 놓침 0, 실제 회의 27% 건너뜀, 결정 p50 0.34초
// - watch, summarize는 같은 모델을 Cohere 먼저 받는다(or:deepseek-v4.1-flash@value): 판단 같고 값은 약 1/3, watch 전체 0.84초 (11/10 아침)
// - lead: DeepSeek V4.1 Flash. 실제 lead 입력 19개 × 2, "기록에 있는 사실만" 지시를 붙인 상태로 지어냄 5/38 (Haiku 6/38), 답이 됨 34/38 (33/38),
//   첫 줄 p50 0.51초 (Haiku 1.10초). 지시 없이는 7개 중 4개에서 지어내서 처음엔 안 바꿨다
// - extract는 Haiku, speak, verify는 Sonnet 그대로 (부름 뒤 대답은 Sonnet이 모든 후보를 이겼다)
// 싼 모델 하네스 줄(LEAN_ROUTES)은 MEETY_LEAN으로 켠 자리만 이 표에 붙는다 (아래). 꺼져 있으면 이 표의 이름과 값이 바꾸기 전과 같다
export const ROUTES: Record<BaseRouteName, Route> & Partial<Record<LeanRouteName, Route>> = {
  watch: { chain: ["or:deepseek-v4.1-flash@value", "haiku-5.5", "or:haiku-5.5"], timeoutMs: 8_000, firstTokenMs: 900, hedge: "next", maxRetries: 0 },
  speak: { chain: ["sonnet-5.5", "or:sonnet-5.5", "haiku-5.5"], timeoutMs: 20_000, firstTokenMs: 1800, hedge: "same", maxRetries: 1 },
  verify: { chain: ["sonnet-5.5", "or:sonnet-5.5"], timeoutMs: 10_000, firstTokenMs: 1800, hedge: "same", maxRetries: 1 },
  // 역할별 줄 (11/10 역할별 근거, scripts/model-bench/role-speak.ts). 리서치·제안·갈등 구조는 DeepSeek 먼저, 1.5초에 첫 토큰이 없으면 Haiku도 같이,
  // 둘 다 실패하면 Sonnet. MEETY_ROUTE_PROFILE=sonnet이면 예전처럼 Sonnet (PROFILES.sonnet). 표본이 역할마다 6개, 채점은 AI 하나다.
  // 같은 입력 6개씩 이름 가린 채점에서 DeepSeek V4.1 Flash가 Sonnet과 같거나 나았다 (지어냄 0): 리서치 4.83 대 4.67, 갈등 구조 4.83 대 4.83, 제안 4.33 대 3.67.
  // 피드백(3.33 대 4.50)과 먼저 꺼내기(3.75 대 4.50)는 Sonnet이 나아서 speak·verify 줄 그대로다. 전체 시간은 0.6~1.1초 줄었다
  research: { chain: ["or:deepseek-v4.1-flash@value", "haiku-5.5", "sonnet-5.5", "or:sonnet-5.5"], timeoutMs: 20_000, firstTokenMs: 1500, hedge: "next", maxRetries: 0 },
  suggest: { chain: ["or:deepseek-v4.1-flash@value", "haiku-5.5", "sonnet-5.5", "or:sonnet-5.5"], timeoutMs: 20_000, firstTokenMs: 1500, hedge: "next", maxRetries: 0 },
  structure: { chain: ["or:deepseek-v4.1-flash@value", "haiku-5.5", "sonnet-5.5", "or:sonnet-5.5"], timeoutMs: 10_000, firstTokenMs: 1500, hedge: "next", maxRetries: 0 },
  // summarize는 Relace(fp4) 먼저 (11/10 낮): 요약 Haiku에 11승 0패·지어냄 0, 입력 값이 거의 0이라 1시간 약 $0.015 (Cohere $0.043).
  // JSON이 깨지면(30번 중 2번) 라우터가 bad_output으로 보고 다음 줄(Cohere 먼저인 같은 모델)로 한 번 다시 보낸다. 늦어도 되는 역할이라 헤지는 3초
  summarize: { chain: ["or:deepseek-v4.1-flash@relace", "or:deepseek-v4.1-flash@value", "haiku-5.5", "or:haiku-5.5"], timeoutMs: 20_000, firstTokenMs: 3000, hedge: "next", maxRetries: 0 },
  // 회의 끝 검수(agent.ts verifyCommits). 11/10 저녁 Sonnet으로 되돌림 (지휘): 대본 10개 검수 비교에서 DeepSeek은 변경 39개 중 20개를 버렸고(Sonnet 2),
  // 둘이 다르게 본 18개 중 맞은 건 Sonnet 17, DeepSeek 1이다 (verify-commits-2026-11-10-05-06). 틀리면 팀 기록이 틀린다. 값 차이는 회의 한 번 약 $0.03.
  // 긴 녹취라 첫 토큰이 늦어도 두 번 보내지 않게 헤지는 끈다. DeepSeek으로: MEETY_ROUTE_POST_VERIFY=or:deepseek-v4.1-flash@value,haiku-5.5
  post_verify: { chain: ["sonnet-5.5", "or:sonnet-5.5"], timeoutMs: 60_000, hedge: "off", maxRetries: 1 },
  // 회의 중 상태 메모(memory.ts updateState, 대답·먼저 꺼내기·여는 말이 읽음). Relace는 1분 요약으로만 재 봐서, 재 본 Cohere 먼저로 둔다
  // (11/10 7차: 상태 메모 한 번 값은 Relace $0.00011, Cohere $0.00012로 같다)
  state: { chain: ["or:deepseek-v4.1-flash@value", "haiku-5.5", "or:haiku-5.5"], timeoutMs: 20_000, firstTokenMs: 1200, hedge: "next", maxRetries: 0 },
  extract: { chain: ["haiku-5.5", "or:haiku-5.5"], timeoutMs: 60_000, hedge: "off", maxRetries: 2 },
  // 부름 대답의 첫 문장만. 두뇌가 "기록에 있는 사실만" 지시(FACT_ONLY_LEAD)를 붙인 뒤로 DeepSeek이 Haiku보다 덜 지어낸다 (11/10 lead-check)
  // 11/10 낮: Together 첫 토큰이 판마다 흔들려(통합 측정 +300~600ms) 처음부터 Fireworks에도 같이 보내고 먼저 온 쪽을 쓴다.
  // Fireworks 자체 첫 토큰이 0.57초(p90 0.60)라 0.5초 뒤에 헤지하면 1.07초에야 와서 0.75~1.05초 흔들림을 못 줄인다. lead는 1시간에 몇 번뿐이라 두 번 값이 작다
  lead: { chain: ["or:deepseek-v4.1-flash", "or:deepseek-v4.1-flash@fireworks", "haiku-5.5", "or:haiku-5.5"], timeoutMs: 8_000, firstTokenMs: 0, hedge: "next", maxRetries: 0 },
  // 앞단 결정 라우터 (decide.ts). 늦으면 escalate로 넘기니 헤지·재시도 없이 짧게
  decide: { chain: ["or:deepseek-v4.1-flash", "haiku-5.5"], timeoutMs: 1_000, hedge: "off", maxRetries: 0 },
};

// 싼 모델 하네스 줄 (docs/pipeline/design/lean-models.md 4절, 12/9 단계 0). 기본은 꺼져 있다: MEETY_LEAN에 적은 자리만 이 줄로 간다 (lean.ts).
// 헤지는 같은 모델 다른 회사로 둔다 (3절 원칙 5): 질이 걸린 자리에서 Haiku로 헤지하면 늦은 판에 Haiku 답이 그대로 나간다.
// og(OpenGateway)는 회의 글을 보내지 않는다는 결정(D30, H5) 때문에 넣지 않았다. 아무것도 아직 재지 않았다 (단계 1, 2에서 잰다)
// - answer_rest (S8 부름 이어 말하기): lead와 같은 회사 차례(Together 먼저, Fireworks)라 같은 system의 캐시를 이어 쓴다.
//   0.9초에 첫 토큰이 없으면 Fireworks도 같이. 둘 다 실패해야 Haiku (OpenRouter가 죽어도 대답이 멈추지 않게, a2 4절)
// - conflict_speak (S4 어긋남 짚는 말): 확인(verify, Sonnet)과 나란히 돌아 지연은 둘 중 긴 쪽이라 값 먼저(Cohere). 둘 다 실패하면 지금 줄(Sonnet)
// - plan (S1 먼저 꺼내기): Sonnet으로 올리지 않는다 (올려도 4~6초 뒤라 stale_think로 접힌다, a2 2절). 실패하면 이번 판단을 안 낸다 (sideline 호출이라 회의 건강에 안 센다)
export const LEAN_ROUTES: Record<LeanRouteName, Route> = {
  answer_rest: { chain: ["or:deepseek-v4.1-flash", "or:deepseek-v4.1-flash@fireworks", "haiku-5.5"], timeoutMs: 8_000, firstTokenMs: 900, hedge: "next", maxRetries: 0 },
  conflict_speak: { chain: ["or:deepseek-v4.1-flash@value", "or:deepseek-v4.1-flash@fireworks", "sonnet-5.5", "or:sonnet-5.5"], timeoutMs: 10_000, firstTokenMs: 1200, hedge: "next", maxRetries: 0 },
  plan: { chain: ["or:deepseek-v4.1-flash@value", "or:deepseek-v4.1-flash@fireworks"], timeoutMs: 20_000, firstTokenMs: 1200, hedge: "next", maxRetries: 0 },
};
// 켠 자리만 ROUTES에 붙인다 (모듈을 읽을 때 한 번). 채점(live-eval.ts)이 결과 JSON의 routes 칸을 ROUTES 이름으로 적으므로,
// 켠 판은 그 칸이 달라져 기준선과 섞이지 않고(compare.ts routes_differ, merge.ts), 끈 판은 바꾸기 전과 글자 그대로 같다
for (const site of leanSites()) ROUTES[site] = LEAN_ROUTES[site];

// 빠름과 쌈 두 모드 (MEETY_ROUTE_PROFILE=fast|cheap, 기본 fast = 위 표). sonnet은 위 표에서 리서치·제안·갈등 구조만 예전 Sonnet으로.
// cheap은 watch와 summarize를 11/9까지의 Haiku로 돌린다. 1시간 값과 첫 토큰은 docs/plan/routing-results.md "빠름과 쌈"
export type RouteProfile = "fast" | "cheap" | "sonnet";
export const PROFILES: Record<RouteProfile, Partial<Record<RouteName, Route>>> = {
  fast: {},
  cheap: {
    watch: { chain: ["haiku-5.5", "or:haiku-5.5"], timeoutMs: 8_000, firstTokenMs: 1300, hedge: "same", maxRetries: 1 },
    summarize: { chain: ["haiku-5.5", "or:haiku-5.5"], timeoutMs: 20_000, firstTokenMs: 1300, hedge: "same", maxRetries: 1 },
    state: { chain: ["haiku-5.5", "or:haiku-5.5"], timeoutMs: 20_000, firstTokenMs: 1300, hedge: "same", maxRetries: 1 },
  },
  // 리서치 카드, 제안 카드, 두 입장 정리를 예전 Sonnet으로 (11/10 오후까지의 기본). 활발한 회의(어림 리서치 3, 제안 3, 갈등 구조 2번)에서 1시간 약 +$0.04
  sonnet: {
    research: { chain: ["sonnet-5.5", "or:sonnet-5.5", "haiku-5.5"], timeoutMs: 20_000, firstTokenMs: 1800, hedge: "same", maxRetries: 1 },
    suggest: { chain: ["sonnet-5.5", "or:sonnet-5.5", "haiku-5.5"], timeoutMs: 20_000, firstTokenMs: 1800, hedge: "same", maxRetries: 1 },
    structure: { chain: ["sonnet-5.5", "or:sonnet-5.5"], timeoutMs: 10_000, firstTokenMs: 1800, hedge: "same", maxRetries: 1 },
  },
};

export function routeProfile(): RouteProfile {
  const p = process.env.MEETY_ROUTE_PROFILE;
  return p === "cheap" || p === "sonnet" ? p : "fast";
}

// 고르는 차례: MEETY_ROUTE_<이름>(chain만) > 모드(MEETY_ROUTE_PROFILE) > ROUTES. 모르는 id는 버린다
export function routeOf(name: RouteName): Route {
  // 하네스 줄은 ROUTES에 안 붙어 있어도(스위치를 읽은 뒤에 켠 시험 등) LEAN_ROUTES에서 찾는다
  const base = PROFILES[routeProfile()][name] ?? ROUTES[name] ?? LEAN_ROUTES[name as LeanRouteName];
  const env = process.env[`MEETY_ROUTE_${name.toUpperCase()}`];
  if (!env) return base;
  const chain = env.split(",").map((s) => s.trim()).filter((id) => MODELS[id]);
  return chain.length ? { ...base, chain } : base;
}

// 키가 있는 모델만, chain 순서대로
export function usableChain(route: Route): ModelSpec[] {
  return route.chain.map((id) => MODELS[id]).filter((m): m is ModelSpec => !!m && hasKeyFor(m.provider));
}
