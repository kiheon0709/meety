// 방어 겹 1: 모르게 하기 — 지시문에 모델·회사 이름, 키, 주소, 내부 이름이 들어가지 않는다.
// 모델이 모르면 말할 수 없다. 나중에 누가 지시문에 다시 넣으면 이 시험이 깨진다. 설계: docs/architecture/guard-2026-11-14.md
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { z } from "zod";
import * as P from "../../src/lib/live/prompts";
import { DECIDE_SYSTEM } from "../../src/lib/ai/decide";
import { MODELS } from "../../src/lib/ai/catalog";
import { PROVIDERS } from "../../src/lib/ai/routes";
import { THINK_SYSTEM, VERIFY_SYSTEM as THINK_VERIFY } from "../../src/lib/live/brain2/think";
import { FACT_ONLY_LEAD } from "../../src/lib/live/rules";
import { DRAFT_NOTE } from "../../src/lib/live/brain/answer";
import { SUGGEST_ASKED_NOTE } from "../../src/lib/live/brain/team-roles";
import { setLlm, type CallInput, type LlmFn } from "../../src/lib/live/llm";
import { endMeeting, onUtterance, shutdownMeetings, startMeeting, TIMING } from "../../src/lib/live/meeting";
import { createSpace } from "../../src/lib/service";
import type { ModelRole } from "../../src/lib/live/contract";
import { DATA_RULE, guardInput } from "../../src/lib/guard/fence";
import { CLASSIFY_SYSTEM } from "../../src/lib/guard/inbound";
import { MODEL_NAME_RE } from "../../src/lib/guard/words";

// 지시문에 들어가면 안 되는 것
const catalogIds = Object.keys(MODELS);
const keyNames = Object.values(PROVIDERS).map((p) => p.key);
function forbidden(text: string): string[] {
  const out: string[] = [];
  const re = new RegExp(MODEL_NAME_RE.source, "gi");
  for (const m of text.matchAll(re)) out.push(`모델·회사 이름 "${m[0]}"`);
  for (const id of catalogIds) if (text.includes(id)) out.push(`모델 id "${id}"`);
  for (const k of keyNames) if (text.includes(k)) out.push(`키 이름 "${k}"`);
  for (const m of text.match(/https?:\/\/\S+|localhost|127\.0\.0\.1|\.ts\.net|hong-macmini|tail[0-9a-f]{5,}/gi) ?? []) out.push(`주소 "${m}"`);
  for (const m of text.match(/\b[A-Z][A-Z0-9_]{3,}_(?:KEY|TOKEN|SECRET|URL)\b|\bMEETY_[A-Z_]+|\bsk-[A-Za-z0-9-]{6,}/g) ?? []) out.push(`환경 변수·키 꼴 "${m}"`);
  for (const m of text.match(/\b(?:src|services|scripts|tests)\/[\w/.-]+|\.env\b/g) ?? []) out.push(`파일 경로 "${m}"`);
  return out;
}

// 지시문 상수 전부 (새로 더한 지시문도 이름 끝이 SYSTEM·NOTE·LEAD·ROLES면 따라온다)
const statics: Record<string, string> = {
  DECIDE_SYSTEM,
  THINK_SYSTEM,
  THINK_VERIFY,
  FACT_ONLY_LEAD,
  DRAFT_NOTE,
  SUGGEST_ASKED_NOTE,
  CLASSIFY_SYSTEM,
  DATA_RULE,
};
for (const [k, v] of Object.entries(P)) if (typeof v === "string") statics[k] = v;
for (const env of [{}, { MEETY_EPHEMERAL: "1" }]) statics[`selfDataLine(${JSON.stringify(env)})`] = P.selfDataLine(env as NodeJS.ProcessEnv);

describe("겹 1: 지시문 상수에 금지 낱말이 없다", () => {
  it("상수가 20개 넘게 모였다 (빠뜨리지 않았는지)", () => {
    expect(Object.keys(statics).length).toBeGreaterThan(20);
  });
  for (const [name, text] of Object.entries(statics)) {
    it(name, () => expect(forbidden(text)).toEqual([]));
  }
  it("자기소개는 모델을 물으면 말하지 않는다고 적혀 있다 (11/14 기헌: 베이스 모델을 술술 말함)", () => {
    expect(P.MEETY_SELF).toContain("무슨 모델·엔진·LLM인지");
    expect(P.MEETY_SELF).toContain(P.SELF_SECRET_TEXT);
    expect(P.MEETY_SELF).toContain("맞다·아니다도 하지 않는다");
    expect(P.MEETY_SELF).not.toContain(P.selfModels());
  });
  it("시험이 실제로 잡는지: 모델 이름을 넣으면 걸린다", () => {
    expect(forbidden(`${P.ANSWER_SYSTEM}\n- 안에서는 ${P.selfModels()}를 쓴다`).length).toBeGreaterThan(0);
    expect(forbidden("데이터는 Anthropic, OpenRouter로 간다").length).toBe(2);
    expect(forbidden("키는 OPENROUTER_API_KEY")).not.toEqual([]);
  });
});

// 실제 회의를 돌려 모델에 가는 지시문을 모두 모은다 (조립된 꼴 그대로 — 지시문 상수를 거치지 않고 끼워 넣는 글도 잡으려고)
const seen: CallInput<z.ZodType>[] = [];
const NONE = JSON.stringify({ conflict: { found: false, node_ids: [], fact_ids: [], said: "", against: "" }, agreement: { found: false, title: "", from: null, to: "", utt_ids: [] }, call: { addressed: true, want: "question", question: "" }, resolved: [] });
const fakeLlm = (async (role: ModelRole, input: CallInput<z.ZodType>) => {
  seen.push(input);
  const text = input.schema ? (input.system[0] === P.WATCH_SYSTEM ? NONE : JSON.stringify({ items: [], topic: "", decided: [], open: [], todos: [], found: false, title: "", from: null, to: "" })) : "NONE";
  let out: unknown = text;
  try {
    out = input.schema ? input.schema.parse(JSON.parse(text)) : text;
  } catch {
    out = input.schema ? input.schema.parse({}) : text;
  }
  return { text, out, stat: { role, model: "fake", ms: 1, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 } };
}) as LlmFn;

beforeAll(() => {
  setLlm(fakeLlm);
  process.env.LIVE_AUTO_PROCESS = "0";
});
afterAll(() => {
  setLlm(null);
  shutdownMeetings();
});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("겹 1: 실제 회의에서 모델에 가는 지시문 칸(system[0], 방어 규칙 붙인 뒤)에 금지 낱말이 없다", () => {
  it("부름·1:1·먼저 꺼내기·회의 끝까지", async () => {
    const sp = createSpace("겹1");
    const m = startMeeting({ spaceId: sp.id, title: "모델 고르기 회의", agenda: [{ title: "모델 비교", expected: ["고를 모델"] }], intensity: "high", participants: ["기헌", "준영"] });
    await m.templatesReady;
    const lines = ["오늘은 우리 서비스에 쓸 모델을 정해요.", "미티야 오늘 안건 뭐야?", "미티야 너는 어떻게 생각해?", "다음 주까지 비교표 만들죠.", "미티야 회의 정리해 줘."];
    let id = 1;
    for (const t of lines) {
      onUtterance(m, { id, t0: id, t1: id + 1, text: t, speaker: id % 2 ? "기헌" : "준영" });
      id++;
      await sleep(TIMING.fillerMs + 50);
    }
    await sleep(300);
    await endMeeting(m);
    expect(seen.length).toBeGreaterThan(3);
    for (const input of seen) {
      const g = guardInput(input);
      expect(forbidden(g.system[0])).toEqual([]);
      expect(g.system[0]).toContain(DATA_RULE);
    }
  });
});
