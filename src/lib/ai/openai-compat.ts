// OpenAI 호환 연결부: OpenRouter, Groq, Cerebras, Gemini(호환 주소), OpenAI, OpenGateway가 같이 쓴다. 주소와 키만 다르다.
// SDK 없이 fetch + SSE로 읽는다. 에러는 status·headers를 가진 객체로 던져 llm.ts classifyError가 그대로 읽게 한다.
import { PROVIDERS } from "./routes";
import type { Chunk, ModelSpec, StopReason, StreamFn, StreamReq } from "./types";

export class HttpError extends Error {
  status: number;
  headers: Headers;
  constructor(status: number, headers: Headers, body: string) {
    super(`${status} ${body.slice(0, 300)}`);
    this.name = "HttpError";
    this.status = status;
    this.headers = headers;
  }
}

class ConnError extends Error {
  constructor(msg: string, name: "APIConnectionError" | "APIConnectionTimeoutError") {
    super(msg);
    this.name = name;
  }
}

// OpenRouter 기본값: 데이터를 남기지 않는 곳만, 학습에 안 쓰는 곳만. 끄는 길은 두지 않는다.
export const OPENROUTER_PRIVACY = { zdr: true, data_collection: "deny" } as const;

export function baseUrlOf(spec: ModelSpec): string {
  const p = PROVIDERS[spec.provider];
  return ((p.baseUrlEnv && process.env[p.baseUrlEnv]) || process.env[`MEETY_BASE_URL_${spec.provider.toUpperCase()}`] || p.baseUrl).replace(/\/$/, "");
}

export function buildBody(spec: ModelSpec, req: StreamReq): Record<string, unknown> {
  let system = req.system;
  // json_object는 지시문에 "JSON"이 있어야 받는 회사가 있다
  if (req.structured && spec.json === "object" && !system.some((s) => /json/i.test(s))) system = [...system, "Answer in JSON."];
  const sysContent =
    spec.cache === "explicit"
      ? system.map((text, i) => ({ type: "text", text, ...(i >= system.length - 3 ? { cache_control: { type: "ephemeral" } } : {}) }))
      : system.join("\n\n");
  const body: Record<string, unknown> = {
    model: spec.model,
    messages: [...(system.length ? [{ role: "system", content: sysContent }] : []), { role: "user", content: req.user }],
    stream: true,
    stream_options: { include_usage: true },
    ...(spec.provider === "openai" ? { max_completion_tokens: req.maxTokens + (spec.reasoningPad ?? 0) } : { max_tokens: req.maxTokens + (spec.reasoningPad ?? 0) }),
    ...spec.body,
  };
  if (req.structured && spec.json === "schema") body.response_format = { type: "json_schema", json_schema: { name: "out", strict: true, schema: req.structured.jsonSchema } };
  else if (req.structured && spec.json === "object") body.response_format = { type: "json_object" };
  if (spec.provider === "openrouter") {
    const { only, order, allow_fallbacks, sort } = spec.orProvider ?? {};
    body.provider = { ...OPENROUTER_PRIVACY, ...(only ? { only } : {}), ...(order ? { order } : {}), ...(allow_fallbacks !== undefined ? { allow_fallbacks } : {}), ...(sort ? { sort } : {}) };
    body.usage = { include: true }; // 마지막 조각에 실제 값(cost)
  }
  return body;
}

const STOP: Record<string, StopReason> = { stop: "end", length: "max_tokens", content_filter: "refusal" };
const RETRY_STATUS = new Set([408, 409, 429, 500, 502, 503, 504, 529]);

async function open(spec: ModelSpec, req: StreamReq, signal: AbortSignal): Promise<Response> {
  const key = process.env[PROVIDERS[spec.provider].key] ?? "";
  const body = JSON.stringify(buildBody(spec, req));
  const deadline = AbortSignal.timeout(req.timeoutMs);
  const both = AbortSignal.any([signal, deadline]);
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await fetch(`${baseUrlOf(spec)}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${key}`, ...(spec.provider === "openrouter" ? { "x-title": "Meety" } : {}) },
        body,
        signal: both,
      });
    } catch (e) {
      if (signal.aborted) throw e;
      if (deadline.aborted) throw new ConnError(`${spec.id}: request timed out`, "APIConnectionTimeoutError");
      if (attempt < req.maxRetries) continue;
      throw new ConnError(`${spec.id}: ${e instanceof Error ? e.message : String(e)}`, "APIConnectionError");
    }
    if (res.ok) return res;
    const text = await res.text().catch(() => "");
    if (attempt < req.maxRetries && RETRY_STATUS.has(res.status)) {
      const ra = Number(res.headers.get("retry-after"));
      await new Promise((r) => setTimeout(r, Math.min(2000, Number.isFinite(ra) && ra > 0 ? ra * 1000 : 300 * 2 ** attempt)));
      continue;
    }
    throw new HttpError(res.status, res.headers, text);
  }
}

interface SseUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number };
  prompt_cache_hit_tokens?: number; // DeepSeek
  cost?: number; // OpenRouter
}

export const openaiCompatStream: StreamFn = async function* (spec, req, signal): AsyncGenerator<Chunk> {
  const res = await open(spec, req, signal);
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let buf = "";
  let usage: SseUsage | undefined;
  let finish: string | undefined;
  let servedBy: string | undefined;
  // 연결 뒤 흐름이 멈춰도 시간 상한에서 끊는다
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    reader.cancel().catch(() => {});
  }, req.timeoutMs);
  const onAbort = () => reader.cancel().catch(() => {});
  signal.addEventListener("abort", onAbort);
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line.startsWith("data:")) continue; // ": OPENROUTER PROCESSING" 같은 주석, event: 줄
        const data = line.slice(5).trim();
        if (data === "[DONE]") continue;
        let j: { provider?: string; error?: { code?: number; message?: string }; choices?: { delta?: { content?: string | null }; finish_reason?: string | null }[]; usage?: SseUsage };
        try {
          j = JSON.parse(data);
        } catch {
          continue;
        }
        if (j.error) throw new HttpError(typeof j.error.code === "number" ? j.error.code : 500, new Headers(), j.error.message ?? "stream error");
        if (j.provider) servedBy = j.provider;
        const c = j.choices?.[0];
        const delta = c?.delta?.content;
        if (delta) yield { type: "text", delta };
        if (c?.finish_reason) finish = c.finish_reason;
        if (j.usage) usage = j.usage;
      }
    }
  } catch (e) {
    if (signal.aborted) throw e;
    if (timedOut) throw new ConnError(`${spec.id}: stream timed out`, "APIConnectionTimeoutError");
    throw e;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
  }
  if (signal.aborted) throw new Error(`${spec.id}: aborted`);
  if (timedOut) throw new ConnError(`${spec.id}: stream timed out`, "APIConnectionTimeoutError");
  const prompt = usage?.prompt_tokens ?? 0;
  const cached = usage?.prompt_tokens_details?.cached_tokens ?? usage?.prompt_cache_hit_tokens ?? 0;
  const written = usage?.prompt_tokens_details?.cache_write_tokens ?? 0;
  yield {
    type: "done",
    stop: STOP[finish ?? ""] ?? (finish ? "other" : "end"),
    usage: { input: Math.max(0, prompt - cached - written), output: usage?.completion_tokens ?? 0, cacheRead: cached, cacheWrite: written },
    ...(typeof usage?.cost === "number" ? { costUsd: usage.cost } : {}),
    ...(servedBy ? { servedBy } : {}),
  };
};
