// 상태 메모(updateState, summarize 줄)를 회사마다 다시 보내 내용이 흐려지는지 본다 (11/10 7차: summarize가 Relace 먼저로 바뀐 뒤 대답 채점이 떨어짐).
// 2번 라우팅이 모아 둔 실제 상태 메모 입력(calls-*.jsonl, schema StateOut, ref = 그때 Haiku 답)을 그대로 보낸다.
//   npx tsx scripts/state-host-check.ts --data <calls 폴더> --models or:deepseek-v4.1-flash@relace,or:deepseek-v4.1-flash@value --n 2
import "./env";
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const opt = (name: string, def: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};

// 글자 두 개씩 겹치는 비율 (rules.overlap과 같음)
const grams = (s: string) => {
  const t = s.replace(/[\s.,!?·]/g, "");
  const out = new Set<string>();
  for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2));
  return out;
};
const overlap = (a: string, b: string) => {
  const ga = grams(a);
  const gb = grams(b);
  if (!ga.size) return 0;
  let hit = 0;
  for (const g of ga) if (gb.has(g)) hit++;
  return hit / ga.size;
};

async function main() {
  const { direct } = await import("../src/lib/live/llm");
  const { StateOut } = await import("../src/lib/live/prompts");
  const dir = opt("data", "");
  const models = opt("models", "or:deepseek-v4.1-flash@relace,or:deepseek-v4.1-flash@value").split(",");
  const n = Number(opt("n", "2"));
  const recs = fs
    .readdirSync(dir)
    .filter((f) => /^calls-.*\.jsonl$/.test(f) && !/M15|RW/.test(f))
    .flatMap((f) => fs.readFileSync(path.join(dir, f), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)))
    .filter((r) => r.role === "summarize" && r.schema === "StateOut");
  let spent = 0;
  const rows: string[] = [];
  const agg: Record<string, { calls: number; fail: number; items: number; ungrounded: number; refLike: number }> = {};
  const examples: string[] = [];
  for (const r of recs) {
    const source = `${r.system.join("\n")}\n${r.user}`;
    const ref = StateOut.parse(JSON.parse(r.ref.text));
    const refItems = [...ref.decided, ...ref.open];
    for (const m of models) {
      const a = (agg[m] ??= { calls: 0, fail: 0, items: 0, ungrounded: 0, refLike: 0 });
      for (let k = 0; k < n; k++) {
        a.calls++;
        try {
          const got = await direct("summarize", { system: r.system, user: r.user, schema: StateOut, maxTokens: r.maxTokens ?? 1000, choice: m, maxRetries: 0 });
          spent += got.stat.cost;
          const o = got.out as typeof ref;
          const items = [...o.decided, ...o.open];
          a.items += items.length;
          // 근거 없는 항목: 입력(맥락+발화)과 겹침이 0.4 밑
          const bad = items.filter((x) => overlap(x, source) < 0.4);
          a.ungrounded += bad.length;
          // ref(Haiku) 항목과 닮은 것 (겹침 0.5 이상)
          a.refLike += items.filter((x) => refItems.some((y) => overlap(x, y) >= 0.5)).length;
          if (k === 0 && examples.length < 40) examples.push(`- ${r.set} ${m.split("@")[1]}: topic ${o.topic} | 정함 ${o.decided.slice(0, 3).join(" / ")} | 열림 ${o.open.slice(0, 3).join(" / ")}${bad.length ? ` | **근거 약함** ${bad.join(" / ")}` : ""}`);
        } catch (e) {
          a.fail++;
          examples.push(`- ${r.set} ${m} 실패: ${e instanceof Error ? e.message.slice(0, 80) : e}`);
        }
      }
    }
  }
  rows.push(`# 상태 메모 회사별 (${recs.length}개 입력 × ${n})`, "", "| 모델 | 호출 | 실패 | 항목 | 근거 약함(입력과 겹침 0.4 밑) | Haiku ref와 닮음 |", "| --- | --- | --- | --- | --- | --- |");
  for (const [m, a] of Object.entries(agg)) rows.push(`| ${m} | ${a.calls} | ${a.fail} | ${a.items} | ${a.ungrounded} (${((a.ungrounded / Math.max(a.items, 1)) * 100).toFixed(0)}%) | ${a.refLike} (${((a.refLike / Math.max(a.items, 1)) * 100).toFixed(0)}%) |`);
  rows.push("", `쓴 돈 $${spent.toFixed(4)}`, "", "## 보기 (입력마다 첫 판)", ...examples);
  console.log(rows.join("\n"));
  const out = path.join("tests/live/results", `state-host-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}.md`);
  fs.writeFileSync(out, rows.join("\n") + "\n");
  console.log(`→ ${out}`);
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
