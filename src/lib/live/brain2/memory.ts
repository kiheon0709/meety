// 발언 단위 묶기와 찾아 넣는 기억.
// 기억은 지난 회의록과 팀 자료를 줄 단위로 나눈 것(모델 정리 없이 원문). 찾기는 지금 자료 검색과 같은 BM25(src/lib/ingest/search.ts)
import { bigrams, FactIndex } from "../../ingest/search";
import type { Fin, MemItem, Turn } from "./types";

// 시각 now까지 끝난 마디를 발언 단위로 묶는다. 마지막 발언은 같은 화자가 이을 수 있으니,
// 그 뒤로 gap초 넘게 조용하거나 다른 사람이 말을 시작했을 때만 닫힌 것으로 본다
// maxLen: 한 발언이 이보다 길어지면 끊는다 (혼자 길게 말하는 자리에서 생각층이 눈을 감지 않게). closeOpen: 열린 발언도 닫힌 것으로 (부름이 왔을 때)
export function groupTurns(fins: Fin[], now: number, gap: number, maxLen = Infinity, closeOpen = false): { closed: Turn[]; open: boolean } {
  const known = fins.filter((f) => f.t1 <= now);
  const turns: Turn[] = [];
  for (const f of known) {
    const sp = f.speaker ?? "?";
    const last = turns[turns.length - 1];
    if (last && gap > 0 && last.speaker === sp && f.t0 - last.t1 < gap && f.t1 - last.t0 <= maxLen) {
      last.t1 = f.t1;
      last.text += " " + f.text;
      last.fins++;
    } else turns.push({ id: `T${turns.length + 1}`, t0: f.t0, t1: f.t1, speaker: sp, text: f.text, fins: 1 });
  }
  const last = turns[turns.length - 1];
  if (!last) return { closed: [], open: false };
  const otherStarted = fins.some((f) => f.t0 > last.t1 && f.t0 <= now && (f.speaker ?? "?") !== last.speaker);
  const open = !closeOpen && gap > 0 && now - last.t1 < gap && !otherStarted;
  return { closed: open ? turns.slice(0, -1) : turns, open };
}

type Ctx = { prior: { title: string; held_at: string; minutes: string }[]; docs: { name: string; body: string }[] };

// 회의록 한 줄 = 기억 하나 (D), 자료 한 줄 = 기억 하나 (F). 표 머리, 빈 줄은 뺀다
export function memoryOf(ctx: Ctx): MemItem[] {
  const out: MemItem[] = [];
  for (const p of ctx.prior) {
    for (const line of p.minutes.split("\n")) {
      const t = line.replace(/^\s*[-*]\s*/, "").trim();
      if (t.length < 4) continue;
      out.push({ id: `D${out.filter((x) => x.id[0] === "D").length + 1}`, source: `${p.title} (${p.held_at})`, loc: "회의록", text: t });
    }
  }
  for (const d of ctx.docs) {
    let sec = "";
    for (const line of d.body.split("\n")) {
      const raw = line.trim();
      if (!raw || /^\|?\s*-{3,}/.test(raw)) continue;
      if (raw.startsWith("#")) {
        sec = raw.replace(/^#+\s*/, "");
        continue;
      }
      const t = raw.replace(/^[-*]\s*/, "").replace(/\s*\|\s*/g, " | ").replace(/^\|\s*|\s*\|$/g, "").trim();
      if (t.length < 4) continue;
      out.push({ id: `F${out.filter((x) => x.id[0] === "F").length + 1}`, source: d.name.replace(/\.md$/, ""), loc: sec, text: t });
    }
  }
  return out;
}

// 뼈대: 어떤 기록과 자료가 있는지 제목만 (늘 넣음)
export function skeletonOf(mem: MemItem[]): string {
  const bySrc = new Map<string, Set<string>>();
  for (const m of mem) {
    const s = bySrc.get(m.source) ?? new Set<string>();
    if (m.loc && m.loc !== "회의록") s.add(m.loc);
    bySrc.set(m.source, s);
  }
  return [...bySrc].map(([src, secs]) => `- ${src}${secs.size ? `: ${[...secs].join(", ")}` : ""}`).join("\n");
}

export const memLine = (m: MemItem) => `[${m.id}] (${m.source}${m.loc && m.loc !== "회의록" ? ` / ${m.loc}` : ""}) ${m.text}`;

export class Memory {
  readonly items: MemItem[];
  private index: FactIndex;
  constructor(items: MemItem[]) {
    this.items = items;
    this.index = new FactIndex(items.map((m) => ({ id: m.id, docId: m.source, text: m.text, quote: m.text, loc: m.loc, kind: "claim" as const })));
  }
  get(id: string): MemItem | undefined {
    return this.items.find((m) => m.id === id);
  }
  search(query: string, k: number): MemItem[] {
    return this.index.search(query, k).map((r) => this.get(r.fact.id)!).filter(Boolean);
  }
}

// a의 2-gram 가운데 b에 있는 몫 (인용이 원문에 있나)
export function contained(a: string, b: string): number {
  const ga = bigrams(a);
  if (!ga.length) return 0;
  const gb = new Set(bigrams(b));
  return ga.filter((g) => gb.has(g)).length / ga.length;
}

// 두 글이 비슷한 정도 (겹침 거르기)
export function similar(a: string, b: string): number {
  const ga = new Set(bigrams(a));
  const gb = new Set(bigrams(b));
  if (!ga.size || !gb.size) return 0;
  let n = 0;
  for (const g of ga) if (gb.has(g)) n++;
  return n / Math.min(ga.size, gb.size);
}
