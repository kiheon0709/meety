// 데모용 가짜 모델 서버. 돈을 쓰지 않고 데모 흐름이 끝까지 도는지 볼 때 쓴다.
//   OpenAI 호환 채팅 API와 Anthropic /v1/messages를 받기만 한다 (밖으로 나가는 호출 없음). 둘 다 흘려 보내기(stream)로 답한다.
//   DEMO_FAKE_MODELS=1 npm run demo 가 이것을 띄우고 모든 회사 주소를 여기로 돌린다 (scripts/demo.sh).
// 답:
//   - 구조화 출력(OpenAI response_format json_schema, Anthropic output_config.format)이면 그 스키마에 맞는 가장 작은 값 (빈 목록, 첫 선택지, 짧은 글)
//   - 지시문에 JSON이 있으면 "{}"
//   - 아니면 짧은 한 문장
// 그래서 미티는 거의 말하지 않고(판단 출력이 맞지 않음), 회의 뒤 정리는 결정 0개로 끝난다. 품질이 아니라 길이 이어지는지만 본다.
import http from "node:http";

const PORT = Number(process.env.FAKE_LLM_PORT ?? 8791);
type Schema = Record<string, unknown>;

// draft-7 스키마(zod toJSONSchema)에서 가장 작은 값
export function minimal(s: Schema, root: Schema = s, depth = 0): unknown {
  if (depth > 20) return null;
  if (typeof s.$ref === "string") {
    const path = s.$ref.replace(/^#\//, "").split("/");
    let t: unknown = root;
    for (const p of path) t = (t as Record<string, unknown>)?.[p];
    return minimal((t ?? {}) as Schema, root, depth + 1);
  }
  if ("const" in s) return s.const;
  if (Array.isArray(s.enum)) return s.enum[0];
  for (const k of ["anyOf", "oneOf"] as const) {
    const xs = s[k] as Schema[] | undefined;
    if (xs?.length) return minimal(xs.find((x) => x.type !== "null") ?? xs[0], root, depth + 1);
  }
  if (Array.isArray(s.allOf) && s.allOf.length) return minimal(s.allOf[0] as Schema, root, depth + 1);
  const type = Array.isArray(s.type) ? (s.type.find((t) => t !== "null") ?? s.type[0]) : s.type;
  switch (type) {
    case "object": {
      const props = (s.properties ?? {}) as Record<string, Schema>;
      return Object.fromEntries(Object.entries(props).map(([k, v]) => [k, minimal(v, root, depth + 1)]));
    }
    case "array": {
      const n = typeof s.minItems === "number" ? s.minItems : 0;
      return Array.from({ length: n }, () => minimal((s.items ?? {}) as Schema, root, depth + 1));
    }
    case "string": {
      const min = typeof s.minLength === "number" ? s.minLength : 0;
      const max = typeof s.maxLength === "number" ? s.maxLength : 200;
      return "가짜 모델".padEnd(Math.max(min, 5), ".").slice(0, max);
    }
    case "integer":
    case "number":
      return typeof s.minimum === "number" ? s.minimum : 0;
    case "boolean":
      return false;
    case "null":
      return null;
    default:
      return null;
  }
}

type Body = {
  model?: string;
  messages?: { role: string; content: unknown }[];
  system?: unknown;
  response_format?: { type: string; json_schema?: { schema: Schema } };
  output_config?: { format?: { schema?: Schema } };
};

function answer(body: Body): string {
  const schema = body.response_format?.json_schema?.schema ?? body.output_config?.format?.schema;
  if (schema) return JSON.stringify(minimal(schema));
  const system = [
    ...(body.messages ?? []).filter((m) => m.role === "system").map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content))),
    body.system ? JSON.stringify(body.system) : "",
  ].join("\n");
  if (/json/i.test(system) || body.response_format?.type === "json_object") return "{}";
  return "가짜 모델이에요. 지금은 데모 흐름만 보고 있어요.";
}

let n = 0;
const server = http.createServer((req, res) => {
  if (req.method === "GET" && req.url === "/health") return void res.end("ok");
  const anthropic = !!req.url?.endsWith("/v1/messages");
  if (req.method !== "POST" || !(anthropic || /\/chat\/completions$/.test(req.url ?? ""))) {
    res.statusCode = 404;
    return void res.end();
  }
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    let body: Body;
    try {
      body = JSON.parse(raw);
    } catch {
      res.statusCode = 400;
      return void res.end();
    }
    const text = answer(body);
    n++;
    console.log(JSON.stringify({ n, api: anthropic ? "anthropic" : "openai", model: body.model, schema: !!(body.response_format?.json_schema ?? body.output_config?.format), chars: text.length }));
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    const inTok = Math.ceil(raw.length / 4);
    const outTok = Math.ceil(text.length / 2);
    if (anthropic) {
      const ev = (type: string, o: Record<string, unknown>) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...o })}\n\n`);
      ev("message_start", { message: { id: `msg_fake_${n}`, type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: inTok, output_tokens: 1 } } });
      ev("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
      ev("content_block_delta", { index: 0, delta: { type: "text_delta", text } });
      ev("content_block_stop", { index: 0 });
      ev("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: outTok } });
      ev("message_stop", {});
      return void res.end();
    }
    const send = (o: unknown) => res.write(`data: ${JSON.stringify(o)}\n\n`);
    send({ choices: [{ delta: { content: text }, finish_reason: null }] });
    send({ choices: [{ delta: {}, finish_reason: "stop" }] });
    send({ choices: [], usage: { prompt_tokens: inTok, completion_tokens: outTok, cost: 0 } });
    res.end("data: [DONE]\n\n");
  });
});

if (process.argv[1]?.endsWith("fake-llm.ts")) server.listen(PORT, "127.0.0.1", () => console.log(`가짜 모델 서버 http://127.0.0.1:${PORT}/v1`));
