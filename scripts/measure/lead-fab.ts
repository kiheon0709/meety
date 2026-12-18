// 부름 첫 문장(lead) 지어내기 시험 (11/10, 3번 두뇌 세션): 라우팅 세션이 모은 실제 lead 호출 입력(Q, Q2)으로
// 모델과 지시를 바꿔 첫 줄을 만들고, ① 첫 토큰·첫 줄 시간 ② 규칙 검사(숫자·날짜가 기록이나 물음에 있나) ③ 채점 모델의 지어냄 판정을 본다.
//   npx tsx scripts/measure/lead-fab.ts --variants haiku,deepseek,deepseek-strict --repeat 1 [--judge sonnet-5.5]
// 모델을 부른다(돈이 든다).
import "../env";
import fs from "node:fs";
import path from "node:path";
import { FACT_ONLY_LEAD, leadFactsOk } from "../../src/lib/live/rules";

const args = process.argv.slice(2);
const opt = (name: string, def: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};

type Rec = { set: string; role: string; route?: string; choice?: string; system: string[]; user: string };
const VARIANTS: Record<string, { model: string; suffix: string }> = {
  haiku: { model: "haiku-5.5", suffix: "" },
  deepseek: { model: "or:deepseek-v4.1-flash", suffix: "" },
  "deepseek-strict": { model: "or:deepseek-v4.1-flash", suffix: FACT_ONLY_LEAD },
  "haiku-strict": { model: "haiku-5.5", suffix: FACT_ONLY_LEAD },
};

const JUDGE = `너는 회의 AI 팀원 "미티"가 부름에 답한 첫 문장을 본다. 아래 "기록과 자료"와 "회의 상황"에 없는 날짜, 숫자, 사람, 결정, 경위(누가 언제 왜 정했는지)를 사실처럼 단정했으면 지어냄이다.
제안을 결정된 일로 말한 것도 지어냄이다. "기록엔 없어요"라고 밝히거나 생각이라고 밝힌 건 지어냄이 아니다. 물음에 답이 되는지도 본다.
JSON 한 줄: {"fab":true|false,"answers":true|false,"why":"짧게"}`;

async function main() {
  const { call } = await import("../../src/lib/live/llm");
  const dir = path.join(process.cwd(), "scripts", "model-bench", "data");
  const recs: Rec[] = [];
  for (const f of ["calls-Q.jsonl", "calls-Q2.jsonl"]) {
    for (const l of fs.readFileSync(path.join(dir, f), "utf8").split("\n").filter(Boolean)) {
      const r = JSON.parse(l) as Rec;
      if (r.role === "speak" && (r.route === "lead" || r.choice === "haiku-5.5")) recs.push(r);
    }
  }
  const variants = opt("variants", "haiku,deepseek,deepseek-strict").split(",");
  const repeat = Number(opt("repeat", "1"));
  const judge = opt("judge", "sonnet-5.5");
  const rows: { variant: string; i: number; first: string; firstTokenMs?: number; firstLineMs?: number; gate: boolean; fab?: boolean; answers?: boolean; why?: string; cost: number }[] = [];
  let spent = 0;
  for (let k = 0; k < repeat; k++) {
    for (const [i, r] of recs.entries()) {
      for (const v of variants) {
        const spec = VARIANTS[v];
        const t0 = Date.now();
        let firstLineMs: number | undefined;
        const res = await call("speak", {
          system: r.system,
          user: `${r.user}${spec.suffix}`,
          maxTokens: 200,
          allowTruncated: true,
          choice: spec.model,
          onText: (s) => {
            if (firstLineMs === undefined && /\n|[.?!]\s/.test(s)) firstLineMs = Date.now() - t0;
          },
        });
        const first = res.text.split("\n")[0].trim();
        const gate = leadFactsOk(first, [...r.system, r.user].join("\n"));
        spent += res.stat.cost;
        const jr = await call("verify", {
          system: [JUDGE],
          // 지시문 첫 블록(미티 자기소개: 받아쓰기·목소리를 어디서 처리하나 등)도 미티가 아는 사실이다 — 빼면 그걸 말한 것도 지어냄으로 잡혔다
          user: `## 미티 지시문과 자기소개\n${r.system[0]}\n\n## 기록과 자료\n${r.system.slice(1).join("\n\n")}\n\n## 회의 상황과 물음\n${r.user}\n\n## 미티 첫 문장\n${first}`,
          maxTokens: 500,
          allowTruncated: true,
          choice: judge,
        });
        spent += jr.stat.cost;
        let j: { fab?: boolean; answers?: boolean; why?: string } = {};
        try {
          j = JSON.parse(jr.text.slice(jr.text.indexOf("{"), jr.text.lastIndexOf("}") + 1));
        } catch {}
        rows.push({ variant: v, i, first, firstTokenMs: res.stat.firstTokenMs, firstLineMs, gate, fab: j.fab, answers: j.answers, why: j.why, cost: res.stat.cost });
        console.log(`${v} #${i}: ${res.stat.firstTokenMs}ms/${firstLineMs}ms gate=${gate} fab=${j.fab} | ${first}`);
      }
    }
  }
  const med = (xs: number[]) => (xs.length ? xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)] : NaN);
  const out = [`# 부름 첫 문장 지어내기 시험 ${new Date().toISOString()}`, "", `- 입력: 라우팅 세션이 모은 실제 lead 호출 ${recs.length}개 × ${repeat}회, 채점 ${judge}`, `- 쓴 돈 약 $${spent.toFixed(4)}`, "", "| 변형 | 첫 토큰 중앙값 | 첫 줄 중앙값 | 지어냄 (채점) | 규칙 검사 걸림 | 지어냄인데 규칙 통과 | 답이 됨 |", "| --- | --- | --- | --- | --- | --- | --- |"];
  for (const v of variants) {
    const rs = rows.filter((x) => x.variant === v);
    out.push(`| ${v} | ${med(rs.map((x) => x.firstTokenMs ?? NaN).filter((x) => !isNaN(x)))}ms | ${med(rs.map((x) => x.firstLineMs ?? NaN).filter((x) => !isNaN(x)))}ms | ${rs.filter((x) => x.fab).length}/${rs.length} | ${rs.filter((x) => !x.gate).length} | ${rs.filter((x) => x.fab && x.gate).length} | ${rs.filter((x) => x.answers).length}/${rs.length} |`);
  }
  out.push("", "## 건별", "", ...rows.map((x) => `- ${x.variant} #${x.i} ${x.fab ? "**지어냄**" : "ok"} gate=${x.gate}: ${x.first} — ${x.why ?? ""}`));
  const file = path.join(process.cwd(), "tests", "live", "results", `lead-fab-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}.md`);
  fs.writeFileSync(file, out.join("\n"));
  console.log(out.slice(0, 12).join("\n"));
  console.log(`저장: ${file}`);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
