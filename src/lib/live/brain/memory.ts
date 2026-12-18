// 미티 두뇌: memory (11/10 meeting.ts에서 나눔, 동작은 그대로 — docs/plan/brain-structure.md)
import { factLine, splitRecent, uttLine, type Utt } from "../context";
import { FIXED_FACTS_MAX, searchFacts } from "../docs";
import { roughTokens } from "../llm";
import { STATE_SYSTEM, StateOut, SUMMARY_SYSTEM } from "../prompts";
import { isBackchannel, overlap } from "../rules";
import type { Meeting } from "./state";
import { neutralizeData } from "../../guard/fence";
import { ask, canThink, fail, record, track } from "./runtime";

// ── 굴러가는 층 ─────────────────────────────────────────────
// 요약을 시스템 블록으로 따로 내면(watch) 1분 동안 캐시를 읽는다 → splitSummary면 text에서 요약을 빼고 summaryBlock으로 준다
export function rolling(m: Meeting, uptoId: number, opts: { splitSummary?: boolean } = {}): { text: string; recentTokens: number; summaryBlock?: string } {
  const utts = m.utts.filter((u) => u.id <= uptoId && !u.echo);
  const { recent } = splitRecent(utts, m.summarizedUpTo);
  const recentText = recent.map(uttLine).join("\n");
  const parts = [];
  const summaryBlock = m.summary ? `## 앞부분 요약\n${m.summary}` : undefined;
  if (summaryBlock && !opts.splitSummary) parts.push(summaryBlock);
  parts.push(`## 최근 발화\n${recentText || "(없음)"}`);
  // 자료 사실이 많은 회의(80개 넘음)에선 이번 말과 가까운 사실 다섯을 따로 앞에 둔다. 11차부터 200개까지는 고정 칸에도 다 들어가지만,
  // 이 칸이 빠지자 1:1 대답이 긴 목록에서 "미티 전용 대화 화면" 사실을 못 찾고 "기록엔 따로 없는데"라고 했다 (12차 측정 o1, 고치기 전엔 이 칸으로 찾았다)
  if (m.ctx.searchFacts || (m.ctx.facts?.size ?? 0) > FIXED_FACTS_MAX) {
    const last = utts[utts.length - 1];
    const hits = last ? searchFacts(last.text, m.docIds, 5) : [];
    if (hits.length) parts.push(`## 관련 자료 사실 (이번 말과 가까운 것)\n${hits.map((f) => factLine(f, m.ctx.docTitles)).join("\n")}`);
  }
  if (m.spoken.length) parts.push(`## 미티가 이미 한 말\n${m.spoken.slice(-3).map((s) => `- ${s.text}`).join("\n")}`);
  const raised = m.cands.filter((c) => c.state === "raised");
  if (raised.length) parts.push(`## 미티가 화면에 손든 것 (아직 말 안 함)\n${raised.map((c) => `- ${c.actionId}: ${c.said} ↔ ${c.against}`).join("\n")}`);
  return { text: parts.join("\n\n"), recentTokens: roughTokens(recentText), ...(opts.splitSummary && summaryBlock ? { summaryBlock } : {}) };
}

export function latestId(m: Meeting): number {
  return m.utts.length ? m.utts[m.utts.length - 1].id : 0;
}

// 맞장구("네", "음")를 건너뛴 가장 최근 말 — 맞장구는 자리를 메운 게 아니라 침묵을 깨지 않는다 (02 §5-1, brain-design §4 ①)
export function latestReal(m: Meeting): Utt | undefined {
  for (let i = m.utts.length - 1; i >= 0; i--) if (!isBackchannel(m.utts[i].text)) return m.utts[i];
  return undefined;
}
export function latestRealId(m: Meeting): number {
  return latestReal(m)?.id ?? 0;
}

export const realCount = (m: Meeting) => m.utts.filter((x) => !x.echo && !isBackchannel(x.text)).length;

// 자료 사실 전부 (사실이 FIXED_FACTS_WATCH_MAX(200)를 넘어 ctx.text에 안 넣고 말마다 글자 검색하는 회의에서만. 11차부터 200개까지는 ctx.text에 다 들어간다).
// 드물게 도는 Sonnet 판단(먼저 꺼내기·리서치·제안)에 캐시되는 system 칸으로 붙인다. 11/10 10차 측정 구간: 자료 153개라 검색 방식이었는데,
// 먼저 꺼내기가 자료를 못 보고 meety-plan에 있는 수익 모델을 "비어 있다"고, pivot 메모의 "범위 좁히기는 잘못 동의, 넓게 간다"와 반대로 "하나로 잡을까요?"라고 손들었다.
// 글자 검색은 "돈 벌거리"↔"수익", "특장점 하나"↔"범위 좁히기"를 못 잇는다. watch(발화마다)엔 안 넣는다 — 1시간 값이 몇 달러 는다
export function allFactsBlock(m: Meeting): string[] {
  if (!m.ctx.searchFacts || !m.ctx.facts.size) return [];
  const byDoc = new Map<string, string[]>();
  for (const f of m.ctx.facts.values()) {
    const rows = byDoc.get(f.docId) ?? [];
    rows.push(`- [${f.id}] ${neutralizeData(f.text)}`); // 방어 겹 2
    byDoc.set(f.docId, rows);
  }
  return [`## 자료에 적힌 사실 (전부 — 기록과 같이 확인된 것으로 본다)\n${[...byDoc].map(([id, rows]) => `### ${m.ctx.docTitles.get(id) ?? id}\n${rows.join("\n")}`).join("\n\n")}`];
}

export function stateBlock(m: Meeting): string[] {
  return m.stateText ? [`## 미티 메모 (지금 회의 상태 — 몇 마디마다 갱신)\n${m.stateText}`] : [];
}

// 해야 할 일 재료: 기록의 열린 할 일(담당·기한), 날짜가 적힌 자료 사실(마감·제출)
export function todoMaterial(m: Meeting): string {
  const acts = [...m.ctx.nodes.values()].filter((n) => n.type === "action" && n.status !== "done" && n.status !== "rejected").slice(0, 8);
  const dated = [...m.ctx.facts.values()].filter((f) => /\d{1,2}\s*월\s*\d{1,2}\s*일|\d{1,2}\/\d{1,2}|마감|제출|기한/.test(f.text)).slice(0, 8);
  return [
    ...acts.map((n) => `- ${n.id}: 할 일 ${n.title}${n.owner ? ` (담당 ${n.owner})` : " (담당 없음)"}${n.due ? ` 기한 ${n.due}` : ""}`),
    ...dated.map((f) => `- ${f.id}: 자료 ${f.text.slice(0, 80)}`),
  ].join("\n") || "(없음)";
}

export async function updateState(m: Meeting, why: string): Promise<void> {
  if (m.stateBusy || m.ended || !canThink(m)) return;
  m.stateBusy = true;
  const at = realCount(m);
  try {
    const recent = m.utts.filter((x) => !x.echo).slice(-12).map(uttLine).join("\n") || "(아직 아무도 말 안 함)";
    const agenda = m.agenda.map((a) => `- ${a.title}${a.expected.length ? ` (기대: ${a.expected.join(", ")})` : ""}`).join("\n") || "(없음)";
    const r = await ask(m, "summarize", {
      system: [STATE_SYSTEM, m.ctx.text],
      user: `## 이전 메모\n${m.stateText || "(없음)"}\n\n## 오늘 안건\n${agenda}\n\n## 오늘 합의 카드\n${m.cards.map((c) => `- ${c.title}`).join("\n") || "(없음)"}\n\n## 해야 할 일 재료\n${todoMaterial(m)}\n\n## 최근 발화 (${why})\n${recent}`,
      schema: StateOut,
      maxTokens: 1000,
      route: "state", // 1분 요약(summarize 줄, Relace 먼저)과 따로: 상태 메모는 재 본 Cohere 먼저 (11/10 7차)
      meety: "shared",
    }, true);
    record(m, r.stat);
    const prevTopic = m.state?.topic ?? "";
    m.state = r.out;
    m.stateAtReal = at;
    m.stateText = [
      `주제: ${r.out.topic || "-"}`,
      `정한 것: ${r.out.decided.join(" / ") || "-"}`,
      `빈 것: ${r.out.open.join(" / ") || "-"}`,
      `할 일: ${r.out.todos.map((t) => `${t.text}${t.ids.length ? ` [${t.ids.join(",")}]` : ""}`).join(" / ") || "-"}`,
    ].join("\n");
    // 주제 경계: 다음 긴 침묵에 먼저 꺼내기를 본다
    if (prevTopic && r.out.topic && overlap(prevTopic, r.out.topic) < 0.3 && m.utts.length) m.planDue = "주제가 바뀜";
  } finally {
    m.stateBusy = false;
  }
}

// ── 1분 요약 ───────────────────────────────────────────────
export function maybeSummarize(m: Meeting) {
  if (m.summarizing || !m.utts.length) return;
  const nowT = m.utts[m.utts.length - 1].t1;
  if (nowT - m.lastSummaryT < (m.health.budgetHit ? 180 : 60) || !canThink(m)) return;
  // 한 번에 많이 넘기면 요약이 길어져 잘린다 → 40마디씩
  const toSummarize = splitRecent(
    m.utts.filter((u) => !u.echo),
    m.summarizedUpTo,
  ).toSummarize.slice(0, 40);
  if (!toSummarize.length) return;
  m.summarizing = true;
  void track(
    m,
    ask(m, "summarize", {
      system: [SUMMARY_SYSTEM],
      user: `## 이전 요약\n${m.summary || "(없음)"}\n\n## 그 뒤 발화\n${toSummarize.map(uttLine).join("\n")}`,
      maxTokens: 1000,
      allowTruncated: true,
      meety: "shared",
    }),
  )
    .then(({ text, stat }) => {
      record(m, stat);
      m.summary = text.trim();
      m.summarizedUpTo = toSummarize[toSummarize.length - 1].id;
      m.lastSummaryT = nowT;
    })
    .catch((e) => fail(m, "summarize", e))
    .finally(() => (m.summarizing = false));
}
