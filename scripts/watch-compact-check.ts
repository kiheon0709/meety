// watch 출력 줄이기 품질 확인 (11/10 6차 비용): 2번 라우팅이 모아 둔 실제 watch 입력(calls-*.jsonl, ref = 그때 답)을
// 지금 WATCH_SYSTEM으로 다시 보내 어긋남·합의·부름 판정이 ref와 같은지, 출력 토큰이 얼마나 줄었는지 본다.
//   npx tsx scripts/watch-compact-check.ts --data <calls-*.jsonl 폴더> [--model or:deepseek-v4.1-flash] [--cap 0.15]
// 데이터: git show refs/heads/claude/routing-654657:scripts/model-bench/data/calls-<세트>.jsonl
import "./env";
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const opt = (name: string, def: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};

async function main() {
  const { direct } = await import("../src/lib/live/llm");
  const { WATCH_SYSTEM: NOW, WatchOut } = await import("../src/lib/live/prompts");
  // --system-file: 다른 지시문(예: 고치기 전 WATCH_SYSTEM)으로 같은 입력을 보내 비교
  const WATCH_SYSTEM = args.includes("--system-file") ? fs.readFileSync(opt("system-file", ""), "utf8") : NOW;
  const dir = opt("data", "");
  const model = opt("model", "or:deepseek-v4.1-flash");
  const cap = Number(opt("cap", "0.15"));
  const files = fs.readdirSync(dir).filter((f) => /^calls-.*\.jsonl$/.test(f) && !/M15|RW/.test(f)).sort();
  const recs = files.flatMap((f) => fs.readFileSync(path.join(dir, f), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l))).filter((r) => r.role === "watch");
  let spent = 0;
  const same = { conflict: 0, agreement: 0, call: 0, all: 0 };
  const diff: string[] = [];
  let n = 0;
  let outTok = 0;
  let refOut = 0;
  for (const r of recs) {
    if (spent >= cap) {
      console.log(`돈 상한 $${cap} — 멈춤`);
      break;
    }
    const ref = WatchOut.parse(JSON.parse(r.ref.text));
    refOut += r.ref.output ?? 0;
    try {
      const got = await direct("watch", { system: [WATCH_SYSTEM, ...r.system.slice(1)], user: r.user, schema: WatchOut, maxTokens: 600, choice: model, maxRetries: 0 });
      spent += got.stat.cost;
      outTok += got.stat.output;
      n++;
      const o = got.out as typeof ref;
      const c = o.conflict.found === ref.conflict.found;
      const a = o.agreement.found === ref.agreement.found;
      const k = o.call.addressed === ref.call.addressed;
      same.conflict += +c;
      same.agreement += +a;
      same.call += +k;
      same.all += +(c && a && k);
      if (!(c && a && k)) diff.push(`${r.set} ${(r.user.split("## 이번 발화")[1] ?? "").trim().slice(0, 50)} | ref c${+ref.conflict.found} a${+ref.agreement.found} k${+ref.call.addressed} → c${+o.conflict.found} a${+o.agreement.found} k${+o.call.addressed} | ${got.text.slice(0, 60)}`);
    } catch (e) {
      diff.push(`${r.set} 실패: ${e instanceof Error ? e.message.slice(0, 80) : e}`);
    }
  }
  const lines = [
    `# watch 출력 줄이기 확인 (${model}, ${n}개${args.includes("--system-file") ? `, 지시문 ${path.basename(opt("system-file", ""))}` : ""})`,
    "",
    `- ref와 같음: 어긋남 ${same.conflict}/${n}, 합의 ${same.agreement}/${n}, 부름 ${same.call}/${n}, 셋 다 ${same.all}/${n}`,
    `- 출력 토큰 평균: ${(outTok / Math.max(n, 1)).toFixed(1)} (ref ${(refOut / Math.max(recs.length, 1)).toFixed(1)})`,
    `- 쓴 돈 $${spent.toFixed(4)}`,
    "",
    "## 다른 것",
    ...diff.map((d) => `- ${d}`),
  ];
  console.log(lines.join("\n"));
  const out = path.join("tests/live/results", `watch-compact-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}.md`);
  fs.writeFileSync(out, lines.join("\n") + "\n");
  console.log(`→ ${out}`);
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
