// e2e-live 결과 json 여러 개를 모아 층별 지연을 하나로 낸다 (폰 왕복 지연 값마다 따로).
//   npx tsx scripts/measure/summarize.ts tests/e2e/results/measure-20261110/*.json
// 다시 붙은 판(reconnects>0)은 뺀다.
import fs from "node:fs";
import path from "node:path";
import { layerSummary, pct, type LayerRow } from "./layers";

type Run = { file: string; tag: string; rtt: number; reconnects?: number; cost?: number | null; layers: LayerRow[] };

export function loadRuns(files: string[]): Run[] {
  return files
    .filter((f) => f.endsWith(".json"))
    .map((f) => ({ file: f, ...(JSON.parse(fs.readFileSync(f, "utf8")) as Omit<Run, "file">) }))
    .filter((r) => Array.isArray(r.layers));
}

const f0 = (n: number) => (Number.isFinite(n) ? String(Math.round(n)) : "–");
const med = (xs: number[]) => pct(xs, 0.5);

export function summarizeRuns(runs: Run[]): string {
  const ok = runs.filter((r) => !r.reconnects);
  const out: string[] = [];
  const skipped = runs.length - ok.length;
  out.push(`판 ${ok.length}개${skipped ? ` (다시 붙은 판 ${skipped}개 뺌)` : ""}: ${ok.map((r) => path.basename(r.file, ".json")).join(", ")}`, "");
  const rtts = [...new Set(ok.map((r) => r.rtt ?? 0))].sort((a, b) => a - b);
  const kinds: [string, (r: LayerRow) => boolean][] = [
    ["부름 대답 첫 문장 (answer)", (r) => r.kind === "answer"],
    ["받침말·짧은 대답 (ack)", (r) => r.kind === "ack"],
    ["스스로 꺼낸 말", (r) => r.kind !== "answer" && r.kind !== "ack"],
  ];
  // 맨 위 한 줄 표: 종류 × 폰 왕복
  out.push("| 말 끝 → 첫 소리 | " + rtts.map((t) => `폰 왕복 ${t}ms: 중앙값 / p90 (수)`).join(" | ") + " |", "| --- |" + rtts.map(() => " --- |").join(""));
  for (const [name, pick] of kinds) {
    const cells = rtts.map((t) => {
      const xs = ok.filter((r) => (r.rtt ?? 0) === t).flatMap((r) => r.layers.filter(pick)).map((r) => r.firstSound).filter((x): x is number => x != null);
      return xs.length ? `${f0(med(xs))} / ${f0(pct(xs, 0.9))} (${xs.length})` : "–";
    });
    out.push(`| ${name} | ${cells.join(" | ")} |`);
  }
  out.push("");
  for (const t of rtts) {
    const rows = ok.filter((r) => (r.rtt ?? 0) === t).flatMap((r) => r.layers);
    for (const [name, pick] of kinds) {
      const rs = rows.filter(pick);
      if (!rs.length) continue;
      out.push(`### ${name}, 폰 왕복 ${t}ms — ${rs.length}번`, "", "| 구간 | 수 | 중앙값 ms | p90 ms |", "| --- | --- | --- | --- |");
      for (const s of layerSummary(rs)) out.push(`| ${s.label} | ${s.n} | ${f0(s.p50)} | ${f0(s.p90)} |`);
      out.push("");
    }
  }
  const costs = ok.map((r) => r.cost).filter((x): x is number => typeof x === "number");
  if (costs.length) out.push(`두뇌 비용(회의 중, 회의 끝 정리 빼고) 합 $${costs.reduce((a, b) => a + b, 0).toFixed(3)}`, "");
  return out.join("\n");
}

if (process.argv[1]?.endsWith("summarize.ts")) {
  console.log(summarizeRuns(loadRuns(process.argv.slice(2))));
}
