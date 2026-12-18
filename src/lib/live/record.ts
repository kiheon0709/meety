// 회의 끝에 세션에 같이 남기는 미티 회의 기록 (docs/architecture/uiux-redesign.md §8).
// 두뇌가 낸 이벤트를 그대로 훑어 "미티가 한 일"만 추린다 — 판단은 하지 않는다.
import type { LiveDigest, LiveRecord } from "../types";
import type { ChecklistItem } from "./contract";
import type { Meeting } from "./meeting";

export function liveRecordFrom(m: Meeting, items: ChecklistItem[]): LiveRecord {
  const meety: LiveRecord["meety"] = [];
  const seen = new Set<string>();
  const ev = (e: { label: string; quote?: string }[] | undefined) => (e ?? []).slice(0, 2).map((x) => ({ label: x.label, ...(x.quote ? { quote: x.quote } : {}) }));
  // 캔버스(리서치 카드의 수치와 출처, 기준표)도 남긴다: 같은 actionId의 말·손들기에 붙이고, 카드로만 낸 것은 card 한 줄로
  const shown = new Map<string, LiveRecord["meety"][number]>();
  const kindOf = (actionId: string) => m.cands.find((c) => c.actionId === actionId)?.kind ?? "card";
  const add = (actionId: string, x: LiveRecord["meety"][number]) => {
    const card = shown.get(actionId);
    if (card && card.channel === "card") return void Object.assign(card, x, { canvas: card.canvas }); // 카드 뒤에 말했으면 그 줄을 말로
    if (card?.canvas) x.canvas = card.canvas;
    meety.push(x);
    shown.set(actionId, x);
  };
  for (const { ev: e } of m.events) {
    if (e.type === "show") {
      const x = shown.get(e.actionId);
      if (x) x.canvas ??= e.canvas;
      else {
        const card = { kind: kindOf(e.actionId), channel: "card" as const, text: "title" in e.canvas ? e.canvas.title : "", canvas: e.canvas };
        meety.push(card);
        shown.set(e.actionId, card);
      }
    } else if (e.type === "speak" && e.kind !== "ack" && !seen.has(e.actionId)) {
      seen.add(e.actionId);
      add(e.actionId, { kind: e.kind, channel: "speak", text: e.text, evidence: ev(e.evidence) });
    } else if (e.type === "hand_raise" && !seen.has(e.actionId)) {
      seen.add(e.actionId);
      add(e.actionId, { kind: e.kind, channel: "hand", text: e.preview, evidence: ev(e.evidence) });
    } else if (e.type === "private" && !seen.has(e.actionId)) {
      seen.add(e.actionId);
      meety.push({ kind: e.kind, channel: "private", text: e.text, to: e.to });
    } else if (e.type === "change_card") {
      meety.push({ kind: "card", channel: "card", text: cardText(e), evidence: ev(e.evidence) });
    }
  }
  return {
    agenda: m.agenda,
    checklist: items.map((i) => ({ agenda: i.agenda, expected: i.expected, status: i.status, ...(i.note ? { note: i.note } : {}), ...(i.evidence[0]?.quote ? { quote: i.evidence[0].quote } : {}) })),
    participants: m.participants,
    ...(m.host ? { host: m.host } : {}),
    ...(m.mode ? { mode: m.mode } : {}),
    participation: m.participation,
    roles: m.roles,
    docIds: m.docIds,
    meety,
    digest: digestOf(m),
  };
}

// 회의 중 결과를 세션 발화 번호(finish()가 m.utts 순서대로 1부터 매김)에 묶는다. 카드 근거는 인용문이라 같은 글의 발화를 찾는다
export function digestOf(m: Meeting): LiveDigest {
  const idxOfId = new Map(m.utts.map((u, i) => [u.id, i + 1]));
  const idxOfQuote = (q?: string) => {
    const i = q ? m.utts.findIndex((u) => u.text === q) : -1;
    return i >= 0 ? [i + 1] : [];
  };
  const spoken = new Set(["delivering", "spoken", "raised"]);
  return {
    ...(m.summary ? { summary: m.summary } : {}),
    ...(m.stateText ? { state: m.stateText } : {}),
    cards: m.cards.map((c) => ({ title: c.title, ...(c.from ? { from: c.from } : {}), to: c.to, idxs: [...new Set(c.evidence.flatMap((e) => idxOfQuote(e.quote)))] })),
    conflicts: m.cands
      .filter((c) => c.kind === "conflict" && spoken.has(c.state) && c.said)
      .map((c) => ({ said: c.said, against: c.against, idxs: idxOfId.has(c.uttId) ? [idxOfId.get(c.uttId)!] : [], ...(c.nodeIds.length ? { nodeIds: [...c.nodeIds] } : {}) })),
  };
}

// 회의 뒤 정리에 길잡이를 안 쓸 때 (MEETY_LIVE_HINTS=0, 옛 이름 GALPI_LIVE_HINTS=0). sqlite 판과 postgres 판이 같이 본다
export function liveHintsOff(): boolean {
  return (process.env.MEETY_LIVE_HINTS ?? process.env.GALPI_LIVE_HINTS) === "0";
}

// 회의 뒤 정리(추출)에 주는 길잡이 글. 비어 있으면 "" (그럼 예전처럼 녹취만으로)
export function digestText(d: LiveDigest | undefined): string {
  if (!d) return "";
  const parts: string[] = [];
  if (d.cards.length) parts.push(`### 회의 중 합의 카드 (동의가 나온 줄에서 냄)\n${d.cards.map((c) => `- ${c.title}: ${c.from ? `${c.from} → ` : ""}${c.to}${c.idxs.length ? ` [${c.idxs.join(", ")}]` : ""}`).join("\n")}`);
  if (d.conflicts.length) parts.push(`### 미티가 짚은 어긋남 (확정된 것과 다른 말)\n${d.conflicts.map((c) => `- ${c.said} ↔ ${c.against}${c.idxs.length ? ` [${c.idxs.join(", ")}]` : ""}${c.nodeIds?.length ? ` (HEAD ${c.nodeIds.join(", ")})` : ""}`).join("\n")}`);
  if (d.state) parts.push(`### 회의 상태 메모 (몇 마디마다 갱신한 마지막 것)\n${d.state}`);
  if (d.summary) parts.push(`### 앞부분 요약\n${d.summary}`);
  return parts.join("\n\n");
}

// 합의 카드 한 줄: 제목에 내용이 이미 들어 있으면 한 번만 (11/2 처음부터 시험: "모집 예산: 포스터 인쇄 3만 원 …: 포스터 인쇄 3만 원 …")
export function cardText(c: { title: string; from?: string; to: string }): string {
  const tail = `: ${c.to}`;
  const head = c.title.endsWith(tail) ? c.title.slice(0, -tail.length) : c.title;
  if (head.includes(c.to)) return c.from ? `${head} (전엔 ${c.from})` : head;
  return `${head}: ${c.from ? `${c.from} → ` : ""}${c.to}`;
}
