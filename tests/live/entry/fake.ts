// 입구 시험의 가짜 모델. 돈 0. 종류마다 읽을 수 있는 짧은 답을 고정으로 낸다.
// 부름에는 짧게 대답한다 (그래야 미티가 말한 뒤의 물음, 1:1 같은 갈래가 실제로 돈다). 일곱 역할의 카드 모델은 "NONE"이다.
// 부른 내용(역할, 줄, system, user)을 모두 적어 둔다: 스위치를 껐을 때와 그림자일 때 모델에 보낸 것이 같은지 견준다
import type { z } from "zod";
import type { ModelRole } from "../../../src/lib/live/contract";
import type { CallInput, LlmFn } from "../../../src/lib/live/llm";
import { AGREE_SYSTEM, ANSWER_SYSTEM, CHECKLIST_SYSTEM, FEEDBACK_SYSTEM, PLAN_SYSTEM, SECOND_SYSTEM, SOLO_SYSTEM, STATE_SYSTEM, STRUCTURE_SYSTEM, SUGGEST_SYSTEM, TEMPLATE_SYSTEM, VERIFY_SYSTEM, WATCH_SYSTEM, WEB_SYSTEM } from "../../../src/lib/live/prompts";
import { DECIDE_SYSTEM } from "../../../src/lib/ai/decide";
import { CLASSIFY_SYSTEM } from "../../../src/lib/guard/inbound";

export type ModelCall = { role: string; route?: string; system: string[]; user: string };
export const calls: ModelCall[] = [];

const WATCH_NONE = JSON.stringify({
  conflict: { found: false, node_ids: [], fact_ids: [], said: "", against: "" },
  agreement: { found: false, title: "", from: null, to: "", utt_ids: [] },
  call: { addressed: false, want: "none", question: "" },
  resolved: [],
  roles: [],
});
const stat = (role: string) => ({ role, model: "fake", ms: 1, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 });

function textFor(input: CallInput<z.ZodType>): string {
  const s = input.system[0];
  if (s === WATCH_SYSTEM) return WATCH_NONE;
  if (s === ANSWER_SYSTEM || s === SOLO_SYSTEM) return "네, 기록에는 그렇게 정해져 있어요.\n근거:";
  if (s === VERIFY_SYSTEM || s === SECOND_SYSTEM) return "NO\n아님\n근거:";
  if (s === STATE_SYSTEM) return JSON.stringify({ topic: "회의", decided: [], open: [], todos: [] });
  if (s === AGREE_SYSTEM) return JSON.stringify({ found: false, title: "", from: null, to: "" });
  if (s === DECIDE_SYSTEM) return "watch";
  if (s === CLASSIFY_SYSTEM) return "OK";
  if (s === WEB_SYSTEM) return "찾아봤는데 확실한 자료가 없어요.";
  if (s === TEMPLATE_SYSTEM) return "";
  if (s === FEEDBACK_SYSTEM || s === STRUCTURE_SYSTEM || s === SUGGEST_SYSTEM || s === PLAN_SYSTEM) return "NONE";
  if (s.startsWith("회의 중간 요약")) return "요약";
  return "NONE";
}

export const fakeLlm = (async (role: ModelRole, input: CallInput<z.ZodType>) => {
  calls.push({ role, ...(input.route ? { route: input.route } : {}), system: [...input.system], user: input.user });
  // 진짜 모델처럼 한 번 쉬고 글을 흘린다. 같은 틱에 글이 오면 부른 쪽 함수가 끝나기 전에 미티가 말해 버려서 실제로는 없는 순서가 생긴다
  await new Promise((r) => setImmediate(r));
  const text = textFor(input);
  let out: unknown = text;
  if (input.system[0] === CHECKLIST_SYSTEM) out = { items: [] };
  else if (input.schema) {
    try {
      out = input.strict ? { items: [] } : input.schema.parse(JSON.parse(text));
    } catch {
      out = input.schema.safeParse({ items: [] }).success ? { items: [] } : text;
    }
  }
  input.onText?.(text);
  const web = input.system[0] === WEB_SYSTEM ? { web: { searches: 1, sources: [] } } : {};
  return { text, out, stat: stat(role), ...web };
}) as LlmFn;
