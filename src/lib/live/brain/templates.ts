// 미티 두뇌: templates (11/10 meeting.ts에서 나눔, 동작은 그대로 — docs/plan/brain-structure.md)
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { dataDir } from "../../ingest/config";
import { isConfirmed } from "../context";
import { ROLE_MODELS } from "../models";
import { parseTemplates, TEMPLATE_SYSTEM } from "../prompts";
import { CONFLICT_ASKS, stripOpener } from "../rules";
import { TEMPLATE_MAX, voiceOut } from "./state";
import type { Meeting } from "./state";
import { ask, fail, record } from "./runtime";
import { conflictSpeech } from "./speak";

// 확정된 결정·자료 사실마다 "어긋날 때 할 말"을 미리 만들고, 화면이 목소리를 미리 굽게 prepare로 한 번에 보낸다.
// 한 번에 많이 주면 모델이 목록이 이상하다며 일부만 쓰는 일이 있어서, 15개씩 나눠 동시에 부르고 빠진 건 한 번 더 부른다.
export const TEMPLATE_BATCH = 15;
// 회의 간 캐시: 같은 모델·지시문·항목 내용이면 다시 만들지 않는다 (두 번째 회의부터 거의 0초·$0).
// 메모리 + 파일(data/ingest/live-templates.json). 항목이 바뀌면 열쇠가 달라져 새로 만든다.
declare global {
  var __liveTemplateCache: Map<string, string> | undefined;
}
export const templateFile = () => path.join(dataDir(), "live-templates.json");
export function templateCache(): Map<string, string> {
  if (globalThis.__liveTemplateCache) return globalThis.__liveTemplateCache;
  let saved: Record<string, string> = {};
  try {
    if (ephemeral()) throw new Error("베타 판은 파일 캐시를 안 쓴다");
    saved = JSON.parse(fs.readFileSync(templateFile(), "utf8")) as Record<string, string>;
  } catch {
    // 처음
  }
  return (globalThis.__liveTemplateCache = new Map(Object.entries(saved)));
}
// 베타 판(MEETY_EPHEMERAL=1): 자료 사실로 만든 말이 들어 있어 파일로 남기지 않는다 (메모리만)
const ephemeral = () => process.env.MEETY_EPHEMERAL === "1";
export function saveTemplateCache() {
  if (ephemeral()) return;
  try {
    fs.mkdirSync(path.dirname(templateFile()), { recursive: true });
    const tmp = `${templateFile()}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(templateCache())));
    fs.renameSync(tmp, templateFile());
  } catch {
    // 캐시는 못 써도 회의엔 지장 없음
  }
}
export function resetTemplateCache() {
  globalThis.__liveTemplateCache = new Map();
}
export const templateKey = (line: string) => crypto.createHash("sha256").update(`${ROLE_MODELS.speak.model}\n${TEMPLATE_SYSTEM}\n${line}`).digest("hex").slice(0, 32);

export async function prepareTemplates(m: Meeting): Promise<void> {
  const t0 = Date.now();
  const cost0 = m.stats.reduce((a, x) => a + x.cost, 0);
  const decisions = [...m.ctx.nodes.values()].filter(isConfirmed).sort((a, b) => (b.heldAt ?? "").localeCompare(a.heldAt ?? "")); // 최근 결정부터
  // 자료는 결정·계획·숫자 사실을 먼저 (어긋남이 잘 나는 것)
  const rank = { decision: 0, number: 1, plan: 2, claim: 3 } as const;
  const facts = [...m.ctx.facts.values()].sort((a, b) => rank[a.kind] - rank[b.kind]);
  const targets = [
    ...decisions.map((n) => ({ id: n.id, line: `${n.id} | ${n.heldAt ?? ""} 회의에서 정함: ${n.title}${n.due ? ` (기한 ${n.due})` : ""} — ${n.body}` })),
    ...facts.map((f) => ({ id: f.id, line: `${f.id} | 자료 "${m.ctx.docTitles.get(f.docId) ?? "자료"}" ${f.loc}: ${f.text}` })),
  ].slice(0, TEMPLATE_MAX);
  if (!targets.length) {
    voiceOut(m, { type: "prepare", actionId: "templates", kind: "conflict", sentences: CONFLICT_ASKS });
    return;
  }
  const cache = templateCache();
  for (const t of targets) {
    const hit = cache.get(templateKey(t.line));
    if (hit) m.templates.set(t.id, stripOpener(hit));
  }
  const cached = m.templates.size;
  const askBatch = async (items: typeof targets) => {
    const { text, stat } = await ask(m, "speak", {
      system: [TEMPLATE_SYSTEM, m.ctx.text],
      user: `아래 ${items.length}개 항목마다 한 줄씩, 빠짐없이 전부 써라.\n\n${items.map((t) => t.line).join("\n")}`,
      maxTokens: 2000,
      meety: "conflict", // 어긋날 때 할 말을 미리 만든다
    });
    record(m, stat);
    for (const [id, raw] of parseTemplates(text)) {
      const t = items.find((x) => x.id === id);
      const line = stripOpener(raw);
      if (!t || !line) continue;
      m.templates.set(id, line);
      cache.set(templateKey(t.line), line);
    }
  };
  const todo = targets.filter((t) => !m.templates.has(t.id));
  const batches: (typeof targets)[] = [];
  for (let i = 0; i < todo.length; i += TEMPLATE_BATCH) batches.push(todo.slice(i, i + TEMPLATE_BATCH));
  await Promise.all(batches.map((b) => askBatch(b).catch((e) => fail(m, "templates", e))));
  const missing = targets.filter((t) => !m.templates.has(t.id));
  if (missing.length && m.health.state !== "down") await askBatch(missing).catch((e) => fail(m, "templates", e));
  if (m.templates.size > cached) saveTemplateCache();
  m.templateStats = { targets: targets.length, cached, made: m.templates.size - cached, ms: Date.now() - t0, cost: m.stats.reduce((a, x) => a + x.cost, 0) - cost0 };
  // 되묻는 말과, 첫 번째로 짚을 때 쓸 꼴(여는 말 붙인 첫 문장)로 구워 두게 — 다 보내면(60여 줄) 목소리 작업자가 붙잡혀 지금 말할 문장이 3.7초 기다린다(S6).
  // 앞쪽(최근 결정·결정·숫자 사실)만 PREBAKE_MAX줄. 나머지는 쓸 때(또는 partial로 미리 찾았을 때) 굽는다
  const firsts = targets.map((t) => m.templates.get(t.id)).filter((x): x is string => !!x).slice(0, PREBAKE_MAX).map((x) => conflictSpeech(m, [x])[0]);
  const sentences = [...CONFLICT_ASKS, ...firsts];
  voiceOut(m, { type: "prepare", actionId: "templates", kind: "conflict", sentences });
}

export const PREBAKE_MAX = 12;
