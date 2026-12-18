// 맥락 층. 고정 층(회의 시작 때 한 번 만드는 묶음, 캐시됨)과 굴러가는 층(최근 발화 + 그 이전 요약).
import { compactHead } from "../head";
import { contextData } from "../../server/live-store";
import { STATUS_LABEL, TYPE_LABEL, type HeadNode } from "../types";
import type { AgendaItem, DocFact, Evidence, MeetingVenue } from "./contract";
import type { Entry } from "./entry";
import { venueText } from "./venue";
import { FIXED_FACTS_MAX, FIXED_FACTS_WATCH_MAX, docTitles as titlesOf, factsFor } from "./docs";
import { neutralizeData as D, neutralizeLine as L } from "../guard/fence";

export interface NodeRef {
  id: string;
  type: HeadNode["type"];
  status: string;
  topic: string;
  title: string;
  body: string;
  owner?: string;
  due?: string; // 할 일의 기한 (YYYY-MM-DD)
  heldAt?: string; // 이 노드가 생긴 회의 날짜
  meeting?: string; // 그 회의 제목
  quote?: string; // 근거 발화 원문
}

export interface ContextBundle {
  spaceName: string;
  nodes: Map<string, NodeRef>;
  facts: Map<string, DocFact>;
  docTitles: Map<string, string>;
  // 사실이 많으면 고정 층엔 안 넣고 발화마다 찾아서 굴러가는 층에 넣는다
  searchFacts: boolean;
  text: string; // 모델에 넣는 고정 층
}

const KEEP_STATUS = new Set(["agreed", "proposed", "open", "adopted", "rejected", "active", "broken"]);

export function buildContext(input: { spaceId: string; title: string; agenda: AgendaItem[]; participants: string[]; docIds: string[]; venue?: MeetingVenue }): ContextBundle {
  // 저장소(MEETY_STORE)에서 읽는다. sqlite는 옛 함수 그대로, postgres는 회의 시작 전에 미리 읽어 둔 것
  const data = contextData(input.spaceId);
  const space = data.getSpace();
  const head = data.getHead();
  const compact = compactHead(head);
  const commitSession = new Map(data.getCommits().map((c) => [c.id, c.session_id]));
  const byId = new Map(head.map((n) => [n.id, n]));

  const nodes = new Map<string, NodeRef>();
  for (const c of compact) {
    if (!KEEP_STATUS.has(c.status)) continue;
    const full = byId.get(c.id)!;
    const ses = data.getSession(commitSession.get(full.created_commit_id) ?? "");
    const src = data.getSourcesByIds(full.source_ids.slice(0, 1))[0];
    nodes.set(c.id, {
      id: c.id,
      type: c.type,
      status: c.status,
      topic: c.topic,
      title: c.title,
      body: c.body,
      owner: c.owner,
      due: c.due ?? undefined,
      heldAt: ses?.held_at,
      meeting: ses?.title,
      quote: src ? `${src.speaker}: ${src.text}` : undefined,
    });
  }

  const facts = new Map<string, DocFact>();
  for (const f of factsFor(input.docIds)) facts.set(f.id, f);
  const docTitles = titlesOf(input.docIds);
  const searchFacts = facts.size > FIXED_FACTS_WATCH_MAX;

  const lines: string[] = [];
  // 사람이 적는 칸·기록·자료는 모두 바깥 글이라 한 줄로 바꿔 넣는다 (방어 겹 2, 줄바꿈으로 새 칸·지시를 꾸미지 못하게). 자료 사실은 AI에게 하는 지시 꼴이면 뺀다(D)
  lines.push(`## 이 회의`, `프로젝트: ${L(space?.name ?? input.spaceId)}`, `제목: ${L(input.title)}`, `참여자: ${input.participants.map(L).join(", ") || "(모름)"}`, venueText(input.venue));
  lines.push(``, `## 안건과 기대 산출물`);
  input.agenda.forEach((a, i) => lines.push(`${i + 1}. ${L(a.title)}${a.expected.length ? ` — 나와야 할 것: ${a.expected.map(L).join(", ")}` : ""}`));

  const order: HeadNode["type"][] = ["decision", "claim", "question", "action", "assumption", "fact"];
  lines.push(``, `## 팀이 지금까지 정한 것 (기록)`);
  if (!nodes.size) lines.push("(기록 없음)");
  for (const t of order) {
    for (const n of nodes.values()) {
      if (n.type !== t) continue;
      const when = n.heldAt ? ` · ${n.heldAt} ${L(n.meeting ?? "")}` : "";
      const who = n.owner ? ` · ${L(n.owner)}` : "";
      const due = n.due ? ` · 기한 ${shortDate(n.due)}` : "";
      lines.push(`- [${n.id}] ${TYPE_LABEL[n.type]}(${STATUS_LABEL[n.status] ?? n.status}) · ${L(n.topic)}${who}${due}${when}: ${L(n.title)} — ${L(n.body)}`);
    }
  }
  if (facts.size && !searchFacts && facts.size <= FIXED_FACTS_MAX) {
    lines.push(``, `## 자료에 적힌 사실`);
    for (const f of facts.values()) lines.push(factLine(f, docTitles));
  } else if (facts.size && !searchFacts) {
    // 많으면 자료 제목을 한 번만 (줄마다 제목을 붙이면 토큰이 두 배 가까이 된다)
    lines.push(``, `## 자료에 적힌 사실 (자료마다 제목 아래. 기록과 자료가 서로 다르면 날짜가 늦은 쪽이 지금 확정된 것이다 — 기록은 회의 날짜, 자료는 제목의 날짜)`);
    const byDoc = new Map<string, DocFact[]>();
    for (const f of facts.values()) byDoc.set(f.docId, [...(byDoc.get(f.docId) ?? []), f]);
    for (const [id, fs] of byDoc) lines.push(``, `### ${L(docTitles.get(id) ?? id)}`, ...fs.map((f) => `- [${f.id}] ${D(f.text)}`));
  }
  return { spaceName: space?.name ?? "", nodes, facts, docTitles, searchFacts, text: lines.join("\n") };
}

// 날짜가 잡힌 할 일(열림): 그 날짜는 팀이 정한 일정이라 어긋남의 근거가 된다 (E2E day2 10/30: 리허설이 결정이 아니라 할 일로 정리됨)
export function isScheduled(n: Pick<NodeRef, "type" | "status" | "due">): boolean {
  return n.type === "action" && n.status === "open" && !!n.due;
}

// 어긋남의 근거가 되는 기록: 합의된 결정, 날짜가 잡힌 할 일
export function isConfirmed(n: Pick<NodeRef, "type" | "status" | "due">): boolean {
  return (n.type === "decision" && n.status === "agreed") || isScheduled(n);
}

export function factLine(f: DocFact, titles: Map<string, string>): string {
  return `- [${f.id}] (${L(titles.get(f.docId) ?? f.docId)} · ${L(f.loc)}) ${D(f.text)}`;
}

function shortDate(d?: string): string {
  if (!d) return "";
  const m = d.match(/^\d{4}-(\d{2})-(\d{2})/);
  return m ? `${Number(m[1])}/${Number(m[2])}` : d;
}

export function evidenceFor(ctx: ContextBundle, nodeIds: string[], factIds: string[]): Evidence[] {
  const out: Evidence[] = [];
  for (const id of nodeIds) {
    const n = ctx.nodes.get(id);
    if (!n) continue;
    const when = n.heldAt ? `${shortDate(n.heldAt)} 회의` : "기록";
    const who = n.type === "claim" && n.owner ? `${n.owner} 의견 — ` : "";
    out.push({ label: `${when} — ${who}${n.title}`, quote: n.quote, nodeId: n.id });
  }
  for (const id of factIds) {
    const f = ctx.facts.get(id);
    if (!f) continue;
    out.push({ label: `${ctx.docTitles.get(f.docId) ?? "자료"} — ${f.loc}`, quote: f.quote, docId: f.docId, loc: f.loc });
  }
  return out;
}

// ── 굴러가는 층 ─────────────────────────────────────────────
export interface Utt {
  id: number;
  t0: number;
  t1: number;
  text: string;
  speaker?: string;
  // 등록 안 한 목소리의 임시 화자 "화자 N" (음성 서버가 회의 안에서 묶음). 회의 뒤 기록(누구 말인지 고치기)에만 쓰고 역할 판단엔 안 쓴다.
  // 두뇌가 임시 화자를 사람으로 셀 줄 알면 speaker에도 같이 온다 (화면 TEMP_SPEAKERS_TO_BRAIN)
  tempSpeaker?: string;
  echo?: boolean; // 미티가 말하던 동안 들어온 말 (판단에서 뺀다)
  turn?: number; // 말 끝 확률 (음성 서버 Smart Turn, final.turn) — 낮으면 말이 덜 끝났을 수 있다
  receivedAt: number;
  // 입구 판정 (src/lib/live/entry.ts, MEETY_ENTRY=shadow일 때만). 세지 않는 칸으로 실려 저장과 화면 사건에 안 나간다. 두뇌 안에서만 읽는다
  entry?: Entry;
}

export const RECENT_SEC = 120;

export function uttLine(u: Utt): string {
  return `#${u.id} ${L(u.speaker || u.tempSpeaker || "?")}: ${L(u.text)}`; // 등록 안 한 목소리는 임시 화자("화자 N")로. 한 줄로 (방어 겹 2)
}

// 아직 요약 안 된 발화는 원문으로 두고, 그중 2분보다 오래된 것은 요약으로 넘길 후보. 시간은 발화의 t1(회의 시작 기준 초).
export function splitRecent(utts: Utt[], summarizedUpTo: number, recentSec = RECENT_SEC): { recent: Utt[]; toSummarize: Utt[] } {
  if (!utts.length) return { recent: [], toSummarize: [] };
  const nowT = utts[utts.length - 1].t1;
  const recent = utts.filter((u) => u.id > summarizedUpTo);
  return { recent, toSummarize: recent.filter((u) => u.t1 < nowT - recentSec) };
}
