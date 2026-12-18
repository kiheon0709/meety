// 역할 하나로 모델을 부른다. 어떤 회사 어떤 모델인지는 src/lib/ai/routes.ts 라우팅 표가 정하고,
// 헤지·예비 모델·회사별 차이는 src/lib/ai/router.ts가 감춘다. 설계: docs/plan/routing-interface.md
// 매 호출의 첫 토큰 시간·전체 시간·토큰·비용을 남긴다.
import type { z } from "zod";
import { MODELS } from "../ai/catalog";
import { classifyError, NoKeyError, parseJsonText, type FailKind } from "../ai/errors";
import { runChain } from "../ai/router";
import { noteUsage, type UsageTag } from "../ai/usage";
import { hasKeyFor, PROVIDERS, routeOf, usableChain } from "../ai/routes";
import type { ModelSpec, Provider, Route, RouteName } from "../ai/types";
import type { ModelRole, RoleKind } from "./contract";
import { roleOverride, specOfChoice, type ModelChoice } from "./models";
import { guardInput } from "../guard/fence";

// 이 호출이 미티의 어느 일 몫인지 적는 표시. 비용을 역할마다 나눠 보는 데만 쓴다 (개선 루프 H8).
//   역할 일곱(RoleKind) / answer: 부르면 답하기 / checklist: 회의 끝 체크리스트 / summary: 회의 뒤 정리
//   shared: 여러 역할이 같이 쓰는 판단과 메모 (watch, 앞단 결정, 상태 메모, 1분 요약)
// 역할 빈칸(owner_gap)과 조용한 멤버(quiet_member)는 코드 규칙과 watch 판단만 쓰고 따로 부르는 모델이 없어서, 지금은 이 표시가 달린 호출이 없다 (몫은 shared 안에 있다)
export type MeetyTag = RoleKind | "answer" | "checklist" | "summary" | "shared";
const TAG_NAMES: Record<MeetyTag, true> = { conflict: true, owner_gap: true, research: true, feedback: true, structure: true, quiet_member: true, suggest: true, answer: true, checklist: true, summary: true, shared: true };
export const MEETY_TAGS = Object.keys(TAG_NAMES) as MeetyTag[];

export interface CallInput<T extends z.ZodType> {
  // 고정 층: 역할 지시 + 회의 맥락 묶음. 마지막 블록에 캐시를 건다.
  system: string[];
  // 굴러가는 층: 최근 발화·요약·이번 발화
  user: string;
  // 있으면 출력 JSON을 이 모양으로 읽는다. strict면 API 구조화 출력(느림, 첫 토큰 +1초 안팎),
  // 아니면 글로 받은 JSON을 직접 읽는다(회의 중 판단용).
  schema?: T;
  strict?: boolean;
  maxTokens?: number;
  // 이 부름만 이 모델 하나로 (예비 없음). catalog id 글자("haiku-5.5")나 ModelChoice
  choice?: ModelChoice | string;
  // 역할 이름은 그대로 두고 라우팅 표의 다른 줄을 쓴다 ("lead" 부름 첫 문장, "decide" 앞단 결정)
  route?: RouteName;
  // 팀 사용량에 남긴다 (Postgres 저장소일 때 usage_events, src/lib/ai/usage.ts). 회의 중 두뇌는 { teamId: m.spaceId, meetingId: m.id }
  usage?: UsageTag;
  // 글이 흘러오는 동안 지금까지 받은 전체 글로 불린다 (앞부분만 보고 먼저 움직일 때)
  onText?: (soFar: string) => void;
  // max_tokens에서 잘려도 받은 데까지 쓴다 (요약처럼 잘려도 쓸모 있는 글)
  allowTruncated?: boolean;
  // 이 호출만 시간 상한을 바꾼다 (회의 시작 때 미리 만드는 말처럼 긴 것)
  timeoutMs?: number;
  // 이 호출만 다시 보내기 횟수를 바꾼다 (늦은 판단을 다시 볼 땐 0 — 한 번에 끝내고 다음 수로)
  maxRetries?: number;
  // Claude API 웹 검색 도구(서버 도구)를 붙인다. maxUses = 이 요청 안에서 검색할 수 있는 횟수
  webSearch?: { maxUses: number };
  // 미티 역할 표시. 기록(CallStat.meety)에만 남는다. 보내는 글, 모델 고르기, 캐시 열쇠에는 안 쓴다 (call이 떼고 넘긴다)
  meety?: MeetyTag;
}

// 웹 검색을 붙인 호출의 결과: 실제로 한 검색 수(비용), 출처(인용한 것 먼저, 없으면 결과 앞쪽), 검색 도구 오류 코드.
// 웹 검색은 Anthropic 서버 도구라 Anthropic 모델에서만 된다 (다른 회사 모델은 chain에서 빠진다)
export { WEB_SEARCH_TOOL, webResultOf, type WebResult } from "../ai/anthropic";
import type { WebResult } from "../ai/anthropic";
// 검색 한 번 $10/1000 (토큰 값과 따로)
export const WEB_SEARCH_COST = 0.01;

// 장애 분류·JSON 읽기는 src/lib/ai/errors.ts (예전 이름 그대로 내보낸다)
export { classifyError, NoKeyError, parseJsonText, type FailKind };

export interface CallStat {
  role: ModelRole;
  route?: RouteName; // 라우팅 줄을 따로 골랐으면 그 이름 (research, suggest, structure, lead, decide, state). 사용량을 미티 역할로 나눌 때 쓴다
  meety?: MeetyTag; // 부른 쪽이 단 미티 역할 표시 (CallInput.meety). 사용량을 미티 역할로 나눌 때 route보다 먼저 본다 (src/server/usage.ts meetyRoleOf)
  model: string; // 회사에 보낸 이름 (예: claude-haiku-5-5)
  modelId?: string; // catalog id (예: haiku-5.5, or:gpt-oss-120b@cerebras)
  provider?: Provider;
  fallback?: { from: string; kind: FailKind }; // 예비 모델로 넘어갔으면 원래 모델과 이유
  servedBy?: string; // OpenRouter가 실제로 보낸 회사
  text?: string; // 모델이 낸 글 앞 800자. MEETY_STATS_TEXT로 켠 역할만 (판단 이유를 나중에 보려고. 회의 내용이 기록에 남으니 기본은 끔)
  ms: number;
  firstTokenMs?: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
  hedged?: boolean; // 늦어서 한 번 더 보냈음 (진 쪽 비용은 cost에 없고 abandoned에 어림으로)
  abandoned?: { modelId: string; estCostUsd: number }[]; // 헤지에서 져서 끊은 것 (router.ts RunStat)
}

export interface CallResult<T> {
  text: string;
  out: T;
  stat: CallStat;
  web?: WebResult;
}

export type LlmFn = <T extends z.ZodType>(role: ModelRole, input: CallInput<T>) => Promise<CallResult<z.infer<T>>>;

export function hasKey(choice: ModelChoice): boolean {
  return hasKeyFor(choice.provider);
}

// 이 부름에 쓸 모델들과 규칙. choice가 있으면 그 모델 하나(예비 없음), 역할을 대입으로 덮었으면 그것, 아니면 라우팅 표.
// 싼 모델 하네스 줄(plan, answer_rest, conflict_speak, MEETY_LEAN으로 켠 자리만)도 speak를 나눈 것이라 같이 둔다 (lean-models.md 4절, a2 F3)
const ROLE_SPLIT = new Set<RouteName>(["research", "suggest", "structure", "plan", "answer_rest", "conflict_speak"]);
function plan(role: ModelRole, input: CallInput<z.ZodType>): { chain: ModelSpec[]; route: Route; label: string } {
  const base = routeOf(input.route ?? role);
  // 역할별 줄(research·suggest·structure)은 speak·verify를 나눈 것이라, 역할 전체를 덮는 설정(roleOverride)은 그대로 따른다
  const pick = input.choice ?? (input.route && !ROLE_SPLIT.has(input.route) ? undefined : roleOverride[role]);
  if (pick) {
    const spec = specOfChoice(pick);
    const hedgeMs = typeof pick === "string" ? (base.hedge === "off" ? undefined : base.firstTokenMs) : pick.hedgeMs;
    const chain = hasKeyFor(spec.provider) && (!input.webSearch || spec.provider === "anthropic") ? [spec] : [];
    return { chain, route: { ...base, chain: [spec.id], hedge: hedgeMs ? "same" : "off", firstTokenMs: hedgeMs }, label: spec.id };
  }
  const chain = usableChain(base).filter((s) => !input.webSearch || s.provider === "anthropic");
  return { chain, route: base, label: base.chain.join(",") };
}

// 시험에서 가짜 모델로 갈아 끼울 수 있게 한 겹 둔다.
let override: LlmFn | null = null;
// 회의를 열 때 모델을 쓸 수 있는지 (가짜를 끼웠으면 늘 된다)
export function llmReady(): boolean {
  return !!override || usableChain(routeOf("watch")).length > 0 || (!!roleOverride.watch && hasKey(roleOverride.watch));
}

export function setLlm(fn: LlmFn | null) {
  override = fn;
}

// 바꿔 끼운 것 없이 실제 모델을 부른다 (캐시 같은 겹을 씌울 때 안쪽에서 쓴다)
export const direct: LlmFn = async (role, input) => {
  const { chain, route, label } = plan(role, input);
  if (!chain.length) {
    const keys = [...new Set(route.chain.map((id) => MODELS[id]?.provider).filter(Boolean))].map((p) => PROVIDERS[p!].key);
    throw new NoKeyError(`${keys.join(", ")}가 없어서 ${role} 역할(${label})을 쓸 수 없습니다`);
  }
  const r = await runChain(role, chain, route, input);
  const web = input.webSearch ? (r.extra as WebResult | undefined) : undefined;
  const stat: CallStat = { role, ...r.stat, cost: r.stat.cost + (web ? web.searches * WEB_SEARCH_COST : 0) };
  return { text: r.text, out: r.out as z.infer<NonNullable<typeof input.schema>>, stat, ...(web ? { web } : {}) };
};

// MEETY_STATS_TEXT=watch 또는 watch,summarize 또는 all: 그 역할의 출력 글을 stat.text에 남긴다
export function statsTextOn(role: ModelRole): boolean {
  const v = (process.env.MEETY_STATS_TEXT ?? "").split(",").map((x) => x.trim());
  return v.includes("all") || v.includes(role);
}

export const call: LlmFn = async (role, input) => {
  // 역할 표시(meety)는 기록에만 남긴다. 모델 쪽(바꿔 끼운 가짜와 캐시 겹, 방어 겹, 라우터)에는 표시를 뗀 입력을 넘겨서 보내는 글과 캐시 열쇠가 표시를 달기 전과 같다
  const { meety, ...bare } = input;
  const sent: typeof input = meety ? bare : input;
  // 진짜 모델에 보내기 직전 방어 겹 2 (지시문 뒤 규칙·표지, 자료 칸 울타리 — src/lib/guard/fence.ts). 가짜 모델 시험은 지시문 상수와 견주므로 그대로 받는다
  const r = await (override ? override(role, sent) : direct(role, guardInput(sent)));
  if (statsTextOn(role)) r.stat.text = r.text.slice(0, 800);
  if (input.route) r.stat.route = input.route;
  if (meety) r.stat.meety = meety;
  if (input.usage) noteUsage(input.usage, r.stat);
  // 싼 모델 하네스 입력 다시 모으기 (MEETY_LEAN_CAPTURE=<파일>, 기본 끔). 꺼져 있으면 모듈도 안 읽는다. 보내는 글과 결과는 그대로
  if (process.env.MEETY_LEAN_CAPTURE) {
    const got = { ...r, stat: { ...r.stat } };
    void import("./lean-capture").then((c) => c.capture(role, input, got)).catch(() => {});
  }
  return r;
};

// 대략적인 토큰 수 (로그용). 한글은 글자당 1토큰 남짓.
export function roughTokens(s: string): number {
  let n = 0;
  for (const ch of s) n += /[가-힣]/.test(ch) ? 1 : 0.3;
  return Math.round(n);
}
