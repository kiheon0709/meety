// 싼 모델 하네스 입력 다시 모으기 (docs/pipeline/design/lean-models.md 6절 재생기, 7절 단계 0 "입력 다시 모으기").
//   MEETY_LEAN_CAPTURE=<파일.jsonl>이면 모델 호출마다 한 줄을 덧붙인다: 자리 이름, 역할, 줄, 미티 역할 표시, 보낸 입력(방어 겹 2를 씌우기 전),
//   받은 글, 그리고 기록(CallStat)의 모델 id, 헤지, 헤지에서 진 쪽, 예비로 넘어감, 실제로 보낸 회사, 토큰, 값.
// 재생기(scripts/model-bench/harness-replay.ts)가 이 파일을 읽어 같은 입력을 다른 모델에 다시 보낸다. 자리별 수와 값 표(scripts/model-bench/lean-sites.ts --capture)도 이 파일로 낸다.
// 기본 끔. 켜도 모델에 보내는 글과 내보내는 사건은 그대로다 (프롬프트 표면 시험의 FREE). 회의 글이 파일에 남으므로
// 대본 판과 오프라인 일에만 쓴다. MEETY_EPHEMERAL=1(끝나면 지우기)에서는 켜지지 않는다 (지우기 훑기가 이 파일을 모른다).
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { CallInput, CallResult, CallStat } from "./llm";
import type { ModelRole } from "./contract";
import * as P from "./prompts";

export const CAPTURE_SCHEMA = "meety.lean.capture.v1";

export interface CaptureRow {
  schema: typeof CAPTURE_SCHEMA;
  at: string;
  site: string; // siteOf: 설계의 자리 이름 (plan, conflict_verify, answer_rest …). 모르면 역할[/줄]
  role: ModelRole;
  route?: string;
  meety?: string;
  input: {
    system: string[];
    user: string;
    maxTokens?: number;
    strict?: boolean;
    allowTruncated?: boolean;
    timeoutMs?: number;
    maxRetries?: number;
    webSearch?: { maxUses: number };
    choice?: unknown;
    schema?: unknown; // 출력 모양 (JSON Schema). 재생기는 글로 받고 JSON인지만 본다
  };
  out: { text: string };
  stat: Omit<CallStat, "text">;
  size: { systemChars: number[]; userChars: number };
}

export function captureFile(env: NodeJS.ProcessEnv = process.env): string | null {
  const f = env.MEETY_LEAN_CAPTURE;
  if (!f || env.MEETY_EPHEMERAL === "1") return null;
  return path.resolve(f);
}

// 설계(lean-models.md 2절, u1 지도)의 자리 이름. 줄을 따로 골랐으면 그 이름, 아니면 지시문(system[0])이 어느 상수인지로 가른다.
// 같은 ANSWER_SYSTEM을 쓰는 자리는 user 글과 미티 역할 표시로 가른다 (두뇌 코드는 안 고친다)
export function siteOf(role: ModelRole, input: Pick<CallInput<z.ZodType>, "system" | "user" | "route" | "meety" | "webSearch">): string {
  if (input.route) return input.route;
  const s0 = input.system[0] ?? "";
  if (s0 === P.PLAN_SYSTEM) return "plan"; // S1 먼저 꺼내기 (여는 말 판단 포함)
  if (s0 === P.SPEAK_SYSTEM) return "conflict_speak"; // S4
  if (s0 === P.VERIFY_SYSTEM) return "conflict_verify"; // S3
  if (s0 === P.SECOND_SYSTEM) return "second_look"; // S5
  if (s0 === P.TEMPLATE_SYSTEM) return "templates"; // S6
  if (s0 === P.FEEDBACK_SYSTEM) return "feedback"; // S7
  if (s0 === P.WEB_SYSTEM || input.webSearch) return "web"; // S10
  if (s0 === P.ANSWER_SYSTEM || s0 === P.SOLO_SYSTEM) {
    if (input.user.includes("## 미티가 방금 한 첫 문장")) return "answer_rest"; // S8
    if (input.meety === "research") return "lookup"; // S2 (web.ts lookup, 미티가 스스로 찾아봄)
    return "answer_full"; // S9, S11
  }
  if (s0 === P.ONE_LINE_FIX_SYSTEM) return "one_line_fix"; // S12
  if (s0 === P.SUMMARY_SYSTEM) return "summarize";
  if (s0 === P.STATE_SYSTEM) return "state";
  if (s0 === P.CHECKLIST_SYSTEM) return "checklist";
  if (s0 === P.WATCH_SYSTEM || s0.startsWith(P.WATCH_SYSTEM.slice(0, 60))) return "watch";
  return role;
}

function schemaOf(schema: z.ZodType | undefined): unknown {
  if (!schema) return undefined;
  try {
    return z.toJSONSchema(schema, { io: "input", unrepresentable: "any" });
  } catch {
    return "unrepresentable";
  }
}

export function captureRow(role: ModelRole, input: CallInput<z.ZodType>, r: CallResult<unknown>, at = new Date()): CaptureRow {
  const { text: _t, ...stat } = r.stat;
  void _t;
  return {
    schema: CAPTURE_SCHEMA,
    at: at.toISOString(),
    site: siteOf(role, input),
    role,
    ...(input.route ? { route: input.route } : {}),
    ...(input.meety ? { meety: input.meety } : {}),
    input: {
      system: input.system,
      user: input.user,
      ...(input.maxTokens !== undefined ? { maxTokens: input.maxTokens } : {}),
      ...(input.strict ? { strict: true } : {}),
      ...(input.allowTruncated ? { allowTruncated: true } : {}),
      ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
      ...(input.maxRetries !== undefined ? { maxRetries: input.maxRetries } : {}),
      ...(input.webSearch ? { webSearch: input.webSearch } : {}),
      ...(input.choice ? { choice: input.choice } : {}),
      ...(input.schema ? { schema: schemaOf(input.schema) } : {}),
    },
    out: { text: r.text },
    stat,
    size: { systemChars: input.system.map((x) => x.length), userChars: input.user.length },
  };
}

// llm.ts call()이 결과를 받은 뒤 부른다. 쓰기 실패는 회의를 막지 않는다 (한 번만 알린다)
let warned = false;
export function capture(role: ModelRole, input: CallInput<z.ZodType>, r: CallResult<unknown>, file = captureFile()): void {
  if (!file) return;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, JSON.stringify(captureRow(role, input, r)) + "\n", { mode: 0o600 });
  } catch (e) {
    if (!warned) console.warn(`[lean-capture] 입력을 못 적었다: ${(e as NodeJS.ErrnoException).code ?? String(e)}`);
    warned = true;
  }
}

export function readCapture(file: string): CaptureRow[] {
  return fs
    .readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((x) => JSON.parse(x) as CaptureRow)
    .filter((x) => x.schema === CAPTURE_SCHEMA);
}
