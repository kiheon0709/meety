// Anthropic 직접 연결부. 흐름을 회사 공통 Chunk로 바꿔 낸다.
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { z } from "zod";
import type { Chunk, StopReason, StreamFn } from "./types";

// 동적 거르기가 없는 기본판 — 거르기(20260209)는 코드 실행이 끼어 회의 중엔 느리다
export const WEB_SEARCH_TOOL = "web_search_20250305" as const;

let _client: Anthropic | null = null;
const client = () => (_client ??= new Anthropic());

export interface WebResult {
  searches: number;
  sources: { title: string; url: string }[];
  error?: string;
}

export function webResultOf(msg: Pick<Anthropic.Message, "content" | "usage">): WebResult {
  const seen = new Map<string, string>();
  let error: string | undefined;
  for (const b of msg.content)
    if (b.type === "text") for (const c of b.citations ?? []) if (c.type === "web_search_result_location" && !seen.has(c.url)) seen.set(c.url, c.title ?? c.url);
  const results: { title: string; url: string }[] = [];
  for (const b of msg.content)
    if (b.type === "web_search_tool_result") {
      if (Array.isArray(b.content)) results.push(...b.content.map((r) => ({ title: r.title, url: r.url })));
      else error = b.content.error_code;
    }
  const cited = [...seen].map(([url, title]) => ({ title, url }));
  const rest = results.filter((r) => !seen.has(r.url));
  const sources = [...cited, ...rest].slice(0, 3);
  if (citedWanted()) keepCitedText(msg, sources); // 근거 검사 그림자에서만: 돌려주는 객체는 그대로 두고 옆 표에만 적는다
  return { searches: msg.usage.server_tool_use?.web_search_requests ?? 0, sources, ...(error ? { error } : {}) };
}

// ── 웹 근거의 원문 (근거 검사 그림자 MEETY_GROUND=shadow 전용, docs/pipeline/target.md 9절 "근거 없는 말 금지") ──
// 웹 검색 결과의 페이지 글은 암호화되어 와서 우리가 읽을 수 있는 원문은 모델 답의 인용(citations)에 붙은 cited_text뿐이다.
// 그 글을 찾은 곳 객체(sources의 원소)를 열쇠로 한 옆 표(WeakMap)에만 적는다. 찾은 곳 객체에 칸을 더하지 않으니
// JSON, 펼침, Object.keys, structuredClone, 웹 로그, 카드, 모델에 보내는 글 어디에도 안 실리고, 객체가 버려지면 표에서도 사라진다.
// 그림자가 켜졌는지는 이 모듈이 모른다 (두뇌 층을 가져오지 않으려고). 그림자 모듈(ground-shadow.ts)이 묻는 함수를 달고, 안 달았으면 늘 꺼짐이다.
// 꺼짐이면 표를 건드리지도 인용을 다시 훑지도 않는다. 던지지 않는다.
export const WEB_CITED_MAX = 2000; // 찾은 곳 하나의 원문 상한 (글자)
const citedText = new WeakMap<object, string>();
let citedAsk: () => boolean = () => false;
export function keepWebCitedTextWhen(ask: () => boolean): void {
  citedAsk = ask;
}
export function webCitedTextOf(source: unknown): string | undefined {
  return source && typeof source === "object" ? citedText.get(source) : undefined;
}
function citedWanted(): boolean {
  try {
    return citedAsk() === true;
  } catch {
    return false;
  }
}
// 주소마다 인용 글을 나온 차례대로, 같은 글은 한 번만, 상한까지 이어 붙인다
function keepCitedText(msg: Pick<Anthropic.Message, "content">, sources: readonly { url: string }[]): void {
  try {
    const byUrl = new Map<string, string[]>();
    for (const b of msg.content) {
      if (b.type !== "text") continue;
      for (const c of b.citations ?? []) {
        if (c.type !== "web_search_result_location" || typeof c.cited_text !== "string" || !c.cited_text.trim()) continue;
        const list = byUrl.get(c.url) ?? [];
        if (!list.includes(c.cited_text)) list.push(c.cited_text);
        byUrl.set(c.url, list);
      }
    }
    for (const s of sources) {
      const list = byUrl.get(s.url);
      if (list?.length) citedText.set(s, list.join(" ").slice(0, WEB_CITED_MAX));
    }
  } catch {
    /* 그림자는 답 길로 안 던진다 */
  }
}

const STOP: Record<string, StopReason> = { end_turn: "end", stop_sequence: "end", max_tokens: "max_tokens", refusal: "refusal" };

export const anthropicStream: StreamFn = async function* (spec, req, signal): AsyncGenerator<Chunk> {
  // 시스템 블록마다 캐시 지점 (최대 4개 가운데 3개까지): 고정 층 뒤, 그리고 1분마다 바뀌는 요약 뒤 (cost-design ③)
  const system = req.system.map((text, i) => ({
    type: "text" as const,
    text,
    ...(i >= req.system.length - 3 ? { cache_control: { type: "ephemeral" as const } } : {}),
  }));
  const params = {
    model: spec.model,
    max_tokens: req.maxTokens,
    output_config: { ...(req.structured ? { format: zodOutputFormat(req.structured.zod as z.ZodType) } : {}), ...(spec.effort ? { effort: spec.effort } : {}) },
    ...(spec.thinkingOff ? { thinking: { type: spec.thinkingOff } } : {}),
    system,
    messages: [{ role: "user" as const, content: req.user }],
    ...(req.webSearch ? { tools: [{ type: WEB_SEARCH_TOOL, name: "web_search" as const, max_uses: req.webSearch.maxUses }] } : {}),
  };
  const st = client().messages.stream(params as Parameters<Anthropic["messages"]["stream"]>[0], { timeout: req.timeoutMs, maxRetries: req.maxRetries, signal });
  for await (const ev of st) if (ev.type === "content_block_delta" && ev.delta.type === "text_delta") yield { type: "text", delta: ev.delta.text };
  const msg = (await st.finalMessage()) as Anthropic.Message & { parsed_output?: unknown };
  // 웹 검색을 했으면 마지막 검색 결과 뒤의 글만 답이다 (앞의 "찾아볼게요" 같은 말은 버린다)
  const lastResult = msg.content.map((b) => b.type).lastIndexOf("web_search_tool_result");
  const text = msg.content
    .slice(lastResult + 1)
    .filter((b): b is Anthropic.TextBlock => b.type === "text")
    .map((b) => b.text)
    .join("");
  yield {
    type: "done",
    stop: STOP[msg.stop_reason ?? ""] ?? "other",
    usage: {
      input: msg.usage.input_tokens,
      output: msg.usage.output_tokens,
      cacheRead: msg.usage.cache_read_input_tokens ?? 0,
      cacheWrite: msg.usage.cache_creation_input_tokens ?? 0,
    },
    text,
    ...(req.structured ? { parsed: msg.parsed_output } : {}),
    ...(req.webSearch ? { extra: webResultOf(msg) } : {}),
  };
};
