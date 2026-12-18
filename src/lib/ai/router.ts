// chain을 따라 부른다: 첫 토큰이 늦으면 헤지, 첫 토큰 전에 실패하면 다음 모델, 자주 실패하는 모델은 잠깐 건너뛴다.
// 규칙: docs/plan/routing-interface.md 4번
import { z } from "zod";
import { anthropicStream } from "./anthropic";
import { costOf } from "./catalog";
import { classifyError, parseJsonText, type FailKind } from "./errors";
import { openaiCompatStream } from "./openai-compat";
import type { Chunk, ModelSpec, Provider, Route, StreamFn, StreamReq, Usage } from "./types";

export interface RunInput {
  system: string[];
  user: string;
  schema?: z.ZodType;
  strict?: boolean;
  maxTokens?: number;
  onText?: (soFar: string) => void;
  allowTruncated?: boolean;
  timeoutMs?: number;
  maxRetries?: number;
  webSearch?: { maxUses: number };
}

export interface RunStat extends Usage {
  model: string; // 회사에 보낸 이름 (예전 값과 같게)
  modelId: string; // 우리 id
  provider: Provider;
  ms: number;
  firstTokenMs?: number;
  cost: number;
  hedged?: boolean;
  fallback?: { from: string; kind: FailKind };
  servedBy?: string; // OpenRouter가 실제로 보낸 회사
  // 헤지에서 진 쪽. 첫 토큰 전에 끊어서 회사가 알려 준 값이 없다. 이긴 쪽 입력 토큰(캐시 몫 그대로) × 진 쪽 값표, 출력 0으로 어림한 위쪽 값
  abandoned?: { modelId: string; estCostUsd: number }[];
}

export interface RunResult {
  text: string;
  out: unknown;
  stat: RunStat;
  extra?: unknown;
}

const STREAMS: Record<Provider, StreamFn> = {
  anthropic: anthropicStream,
  openrouter: openaiCompatStream,
  groq: openaiCompatStream,
  cerebras: openaiCompatStream,
  gemini: openaiCompatStream,
  openai: openaiCompatStream,
  opengateway: openaiCompatStream,
  local: openaiCompatStream,
};

// 시험에서 회사 연결부를 가짜로 바꿀 수 있게
let streamOverride: StreamFn | null = null;
export function setStreamForTest(fn: StreamFn | null) {
  streamOverride = fn;
}

// ── 잠깐 쉬기: 서버 전체에서 공유 ──
const COOL_MS = 30_000;
const coolUntil = new Map<string, number>();
export function coolingDown(id: string, now = Date.now()): boolean {
  return (coolUntil.get(id) ?? 0) > now;
}
export function resetCooldown() {
  coolUntil.clear();
}
function noteFail(id: string, kind: FailKind, retryAfterMs?: number) {
  if (kind === "rate_limit" || kind === "overloaded" || kind === "auth") coolUntil.set(id, Date.now() + Math.min(120_000, retryAfterMs ?? COOL_MS));
}

// 쉬는 모델은 뒤로 (다 쉬면 그래도 원래 순서로 부른다)
export function orderChain(specs: ModelSpec[], now = Date.now()): ModelSpec[] {
  const ok = specs.filter((s) => !coolingDown(s.id, now));
  const cool = specs.filter((s) => coolingDown(s.id, now));
  return [...ok, ...cool];
}

const MIN_FALLBACK_MS = 400; // 남은 시간이 이보다 적으면 예비를 띄우지 않는다

export async function runChain(role: string, chain: ModelSpec[], route: Route, input: RunInput): Promise<RunResult> {
  if (!chain.length) throw new Error(`${role}: 부를 모델이 없습니다`);
  const specs = orderChain(chain);
  const t0 = Date.now();
  const total = input.timeoutMs ?? route.timeoutMs;
  const deadline = t0 + total;
  const maxRetries = input.maxRetries ?? route.maxRetries;
  const jsonSchema = input.schema && input.strict ? (z.toJSONSchema(input.schema, { target: "draft-7" }) as Record<string, unknown>) : undefined;

  interface Run {
    spec: ModelSpec;
    ctrl: AbortController;
    text: string;
    spoke: boolean; // onText로 글을 내보냈음
  }

  return new Promise<RunResult>((resolve, reject) => {
    let next = 0; // 다음에 띄울 chain 자리
    let settled = false;
    let leader: Run | null = null;
    let firstTokenMs: number | undefined;
    let hedged = false;
    let fallback: RunStat["fallback"];
    const runs = new Set<Run>();
    const abandoned = new Set<ModelSpec>(); // 헤지에서 져서 끊은 것

    const finish = (err: unknown, res?: RunResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(hedgeTimer);
      clearTimeout(allTimer);
      for (const r of runs) r.ctrl.abort();
      if (res) resolve(res);
      else reject(err);
    };

    const launchNext = (): boolean => {
      if (next >= specs.length) return false;
      if (next > 0 && deadline - Date.now() < MIN_FALLBACK_MS) return false;
      launch(specs[next++]);
      return true;
    };

    const failed = (run: Run, e: unknown) => {
      runs.delete(run);
      if (settled) return;
      const { kind, retryAfterMs } = classifyError(e);
      noteFail(run.spec.id, kind, retryAfterMs);
      // 이미 말을 내보냈으면 다른 모델로 이어 붙일 수 없다
      if (run.spoke) return finish(e);
      if (leader === run) leader = null;
      if (runs.size > 0) return; // 헤지 짝이 아직 돈다
      fallback ??= { from: run.spec.id, kind };
      if (!launchNext()) finish(e);
    };

    const launch = (spec: ModelSpec) => {
      const run: Run = { spec, ctrl: new AbortController(), text: "", spoke: false };
      runs.add(run);
      const req: StreamReq = {
        system: input.system,
        user: input.user,
        maxTokens: input.maxTokens ?? 1000,
        ...(jsonSchema && input.schema ? { structured: { jsonSchema, zod: input.schema } } : {}),
        ...(input.webSearch ? { webSearch: input.webSearch } : {}),
        timeoutMs: Math.max(1, deadline - Date.now()),
        // 뒤에 예비 모델이 있으면 SDK·연결부 안에서 다시 보내지 않는다 (11/14): 429에 retry-after만큼 기다리느라 첫 소리가 늦던 것.
        // 실패는 곧바로 failed()로 와서 예비로 넘어가고, 이 모델은 noteFail로 잠깐 쉰다. 마지막 모델만 경로의 maxRetries를 쓴다
        maxRetries: specs.indexOf(spec) < specs.length - 1 ? 0 : maxRetries,
      };
      const stream = streamOverride ?? STREAMS[spec.provider];
      (async () => {
        let done: Extract<Chunk, { type: "done" }> | undefined;
        for await (const ch of stream(spec, req, run.ctrl.signal)) {
          if (settled) return;
          if (ch.type === "done") {
            done = ch;
            continue;
          }
          if (leader && leader !== run) {
            run.ctrl.abort(); // 진 쪽
            runs.delete(run);
            return;
          }
          if (!leader) {
            leader = run;
            firstTokenMs ??= Date.now() - t0;
            clearTimeout(hedgeTimer);
            for (const r of runs)
              if (r !== run) {
                r.ctrl.abort();
                abandoned.add(r.spec);
              }
          }
          run.text += ch.delta;
          if (input.onText) {
            run.spoke = true;
            input.onText(run.text);
          }
        }
        if (settled) return;
        if (leader && leader !== run) return;
        if (!done) throw new Error(`${spec.id}: 흐름이 끝 표시 없이 끝났습니다`);
        const text = done.text ?? run.text;
        if (done.stop === "refusal") throw new Error(`${role}: 모델이 응답을 거부했습니다`);
        if (done.stop === "max_tokens" && !input.allowTruncated) throw new Error(`${role}: 출력이 max_tokens에 잘렸습니다`);
        let out: unknown = text;
        if (input.schema) {
          if (input.strict && done.parsed != null) out = done.parsed;
          else {
            try {
              out = parseJsonText(text, input.schema);
            } catch (e) {
              throw new Error(`${role}: 구조화 출력 파싱 실패 (${spec.id}) ${e instanceof Error ? e.message : String(e)}`);
            }
          }
        }
        const cost = done.costUsd ?? costOf(spec.id, done.usage);
        finish(null, {
          text,
          out,
          extra: done.extra,
          stat: {
            model: spec.model,
            modelId: spec.id,
            provider: spec.provider,
            ms: Date.now() - t0,
            firstTokenMs,
            ...done.usage,
            cost,
            hedged,
            ...(fallback ? { fallback } : {}),
            ...(done.servedBy ? { servedBy: done.servedBy } : {}),
            ...(abandoned.size ? { abandoned: [...abandoned].map((s) => ({ modelId: s.id, estCostUsd: costOf(s.id, { ...done!.usage, output: 0 }) })) } : {}),
          },
        });
      })().catch((e) => failed(run, e));
    };

    // 첫 토큰이 늦으면 하나 더 (웹 검색은 검색 값이 두 번이라 안 한다)
    const hedgeAt = input.webSearch || route.hedge === "off" ? undefined : route.firstTokenMs;
    const hedge = () => {
      if (settled || leader || firstTokenMs !== undefined) return;
      hedged = true;
      if (route.hedge === "next" && next < specs.length) launch(specs[next++]);
      else launch(specs[Math.max(0, next - 1)]);
    };
    // 0이면 처음부터 둘을 같이 보낸다 (먼저 온 쪽을 쓰고 늦은 쪽은 끊는다). 타이머(0ms)로 띄우면 바쁠 때 첫째의 429가 먼저 와서
    // 예비로 둘째를 띄운 뒤 타이머가 셋째까지 띄웠다 (11/10 통합 전체 시험에서 한 번 깨짐) — 그래서 같은 자리에서 바로 띄운다
    const hedgeTimer = hedgeAt ? setTimeout(hedge, hedgeAt) : undefined;
    const allTimer = setTimeout(() => {
      finish(Object.assign(new Error(`${role}: request timed out (${total}ms)`), { name: "APIConnectionTimeoutError" }));
    }, total + 50);

    launchNext();
    if (hedgeAt === 0) hedge();
  });
}
