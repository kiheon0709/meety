// 부름 대답 첫 구가 얼마나 빨리 나오나 (11/14 지연 500ms 스트리밍): 실제 lead 호출 입력으로 모델과 상태를 바꿔 첫 토큰, 첫 구(firstPhrase,
// 두뇌가 첫 소리로 말하는 자리), 첫 줄 시간을 잰다. 채점은 안 한다(지어냄은 lead-fab.ts).
//   npx tsx scripts/measure/lead-speed.ts --models haiku-5.5,sonnet-5.5 --modes hot,idle,idle-warm --n 6 [--idle 8000]
//   hot        앞 호출 바로 뒤 (연결과 지시문 캐시가 데워진 때)
//   idle       idle ms 쉰 뒤 (회의처럼)
//   idle-warm  idle ms 쉰 뒤, 부르기 300ms 전에 연결만 데움 (같은 주소로 가벼운 요청)
// 모델을 부른다(돈이 든다, Haiku 한 번 약 $0.001).
import "../env";
import fs from "node:fs";
import path from "node:path";
import { firstPhrase } from "../../src/lib/live/brain/answer";
import { FACT_ONLY_LEAD } from "../../src/lib/live/rules";

const args = process.argv.slice(2);
const opt = (name: string, def: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Rec = { role: string; route?: string; choice?: string; system: string[]; user: string };

// 연결만 데운다: 모델 주소로 본문 없는 요청 (401/404여도 TLS와 연결은 열린다)
async function warmConn(model: string) {
  const url = model.startsWith("or:") ? "https://openrouter.ai/api/v1/models?warm=1" : "https://api.anthropic.com/v1/models";
  await fetch(url, { method: "GET", headers: model.startsWith("or:") ? {} : { "x-api-key": process.env.ANTHROPIC_API_KEY ?? "", "anthropic-version": "2023-06-01" } }).catch(() => {});
}

async function main() {
  const { call } = await import("../../src/lib/live/llm");
  const dir = path.join(process.cwd(), "scripts", "model-bench", "data");
  const recs: Rec[] = [];
  for (const f of ["calls-Q.jsonl", "calls-Q2.jsonl"]) for (const l of fs.readFileSync(path.join(dir, f), "utf8").split("\n").filter(Boolean)) {
    const r = JSON.parse(l) as Rec;
    if (r.role === "speak" && (r.route === "lead" || r.choice === "haiku-5.5")) recs.push(r);
  }
  const models = opt("models", "haiku-5.5").split(",");
  const modes = opt("modes", "hot,idle,idle-warm").split(",");
  const n = Number(opt("n", "6"));
  const idle = Number(opt("idle", "8000"));
  const rows: { model: string; mode: string; tok?: number; phrase?: number; line?: number; cacheRead: number; cost: number; err?: string }[] = [];
  for (const model of models) {
    // 지시문 캐시를 한 번 데운다 (회의 중엔 앞 부름이 데운다)
    await call("speak", { system: recs[0].system, user: recs[0].user, maxTokens: 30, allowTruncated: true, choice: model }).catch(() => {});
    for (let k = 0; k < n; k++) {
      for (const mode of modes) {
        const r = recs[k % recs.length];
        if (mode !== "hot") await sleep(idle);
        if (mode === "idle-warm") {
          await warmConn(model);
          await sleep(300);
        }
        const t0 = Date.now();
        let phrase: number | undefined;
        let line: number | undefined;
        try {
          const res = await call("speak", {
            system: r.system,
            user: `${r.user}${FACT_ONLY_LEAD}`,
            maxTokens: 200,
            allowTruncated: true,
            choice: model,
            onText: (s) => {
              if (phrase === undefined && firstPhrase(s)) phrase = Date.now() - t0;
              if (line === undefined && /\n/.test(s)) line = Date.now() - t0;
            },
          });
          rows.push({ model, mode, tok: res.stat.firstTokenMs, phrase: phrase ?? line, line, cacheRead: res.stat.cacheRead, cost: res.stat.cost });
        } catch (e) {
          rows.push({ model, mode, cacheRead: 0, cost: 0, err: String(e).slice(0, 80) });
        }
        const x = rows[rows.length - 1];
        console.log(`${model} ${mode} #${k}: 첫 토큰 ${x.tok} 첫 구 ${x.phrase} 첫 줄 ${x.line} 캐시 ${x.cacheRead} ${x.err ?? ""}`);
      }
    }
  }
  const med = (xs: (number | undefined)[]) => {
    const s = xs.filter((x): x is number => typeof x === "number").sort((a, b) => a - b);
    return s.length ? s[(s.length - 1) >> 1] : NaN;
  };
  console.log("\n| 모델 | 상태 | n | 첫 토큰 | 첫 구 | 첫 줄 | 캐시 읽음 | 값 |\n| --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const model of models) for (const mode of modes) {
    const rs = rows.filter((x) => x.model === model && x.mode === mode && !x.err);
    console.log(`| ${model} | ${mode} | ${rs.length} | ${med(rs.map((x) => x.tok))} | ${med(rs.map((x) => x.phrase))} | ${med(rs.map((x) => x.line))} | ${rs.filter((x) => x.cacheRead > 0).length}/${rs.length} | $${rs.reduce((a, x) => a + x.cost, 0).toFixed(4)} |`);
  }
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
