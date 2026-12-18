// bench.ts 결과 묶기: tests/realtime/results/bench-{path}-d{한쪽}-{tag}-*.json 을 조건(경로, 한쪽 지연)마다 모아 홉별 중앙값, p90.
//   npx tsx services/realtime/bench-summary.ts [태그 앞부분, 기본 spread-r]  → 마크다운 표
import fs from "node:fs";
import path from "node:path";
import { analyze } from "./bench-analyze";

const dir = path.join("tests", "realtime", "results");
const tag = process.argv.slice(2).find((a) => !a.startsWith("--")) ?? "spread-r";
type Row = ReturnType<typeof analyze>[number];
const q = (a: number[], p: number) => {
  const s = a.filter((x) => Number.isFinite(x)).sort((x, y) => x - y);
  if (!s.length) return NaN;
  const i = (s.length - 1) * p;
  const lo = Math.floor(i);
  return Math.round(s[lo] + (s[Math.min(lo + 1, s.length - 1)] - s[lo]) * (i - lo));
};
type Group = { path: string; d: number; runs: { file: string; cost: number; rows: Row[] }[] };
const groups = new Map<string, Group>();
// --exclude a,b: 파일 이름에 이것이 든 회차는 뺀다 (예: Soniox가 멎은 회차)
const exclude = (process.argv.find((a) => a.startsWith("--exclude="))?.slice(10) ?? "").split(",").filter(Boolean);
for (const f of fs.readdirSync(dir).filter((f) => f.startsWith("bench-") && f.includes(`-${tag}`) && !exclude.some((x) => f.includes(x))).sort()) {
  const j = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
  const key = `${j.path}|${j.delayMs}`;
  const g: Group = groups.get(key) ?? { path: j.path, d: j.delayMs, runs: [] };
  g.runs.push({ file: f, cost: j.costUsd, rows: analyze(j.marks) });
  groups.set(key, g);
}
const all = [...groups.values()].sort((a, b) => a.d - b.d || a.path.localeCompare(b.path));
const num = (rows: Row[], k: keyof Row) => rows.map((r) => r[k] as number | null).filter((x): x is number => x !== null && x !== undefined);
console.log("| 폰 왕복 | 경로 | 회 | 받침말 n | A 중앙 | 받침말 B+D 중앙 | 받침말 E 중앙 | 받침말 E p90 | 대답 n | 대답 B 중앙 | 대답 D 중앙 | 대답 E 중앙 | 대답 E p90 |");
console.log("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
let cost = 0;
for (const g of all) {
  const rows = g.runs.flatMap((r) => r.rows);
  cost += g.runs.reduce((a, r) => a + r.cost, 0);
  const ack = rows.filter((r) => r.kind === "ack");
  const ans = rows.filter((r) => r.kind === "answer");
  const bd = ack.filter((r) => r.B !== null && r.D !== null).map((r) => (r.B as number) + (r.D as number));
  console.log(
    `| ${g.d * 2}ms | ${g.path === "old" ? "옛" : "새"} | ${g.runs.length} | ${ack.length} | ${q(num(rows, "A"), 0.5)} | ${q(bd, 0.5)} | ${q(num(ack, "E"), 0.5)} | ${q(num(ack, "E"), 0.9)} | ${ans.length} | ${q(num(ans, "B"), 0.5)} | ${q(num(ans, "D"), 0.5)} | ${q(num(ans, "E"), 0.5)} | ${q(num(ans, "E"), 0.9)} |`,
  );
}
// 같은 회차, 같은 마디끼리 옛−새 (받침말). 녹음이 같아 마디 순서가 같다
console.log("\n| 폰 왕복 | 짝 수 | 받침말 E 옛−새 중앙 | p25 | p75 | 받침말 B+D 옛−새 중앙 |");
console.log("| --- | --- | --- | --- | --- | --- |");
for (const d of [...new Set(all.map((g) => g.d))]) {
  const o = groups.get(`old|${d}`);
  const n = groups.get(`new|${d}`);
  if (!o || !n) continue;
  const diffs: number[] = [];
  const bdd: number[] = [];
  for (let i = 0; i < Math.min(o.runs.length, n.runs.length); i++) {
    const oa = o.runs[i].rows.filter((r) => r.kind === "ack");
    const na = n.runs[i].rows.filter((r) => r.kind === "ack");
    for (let k = 0; k < Math.min(oa.length, na.length); k++) {
      if (oa[k].finalId !== na[k].finalId) continue;
      if (oa[k].E !== null && na[k].E !== null) diffs.push((oa[k].E as number) - (na[k].E as number));
      if (oa[k].B !== null && na[k].B !== null && oa[k].D !== null && na[k].D !== null) bdd.push((oa[k].B as number) + (oa[k].D as number) - (na[k].B as number) - (na[k].D as number));
    }
  }
  console.log(`| ${d * 2}ms | ${diffs.length} | ${q(diffs, 0.5)} | ${q(diffs, 0.25)} | ${q(diffs, 0.75)} | ${q(bdd, 0.5)} |`);
}
console.log(`\n모델 비용 합: $${cost.toFixed(4)} (${all.reduce((a, g) => a + g.runs.length, 0)}회)`);
