// 회의 뒤 정리(한 줄 요약 → 변화 뽑기 → 검수)를 대본 몇 개에 실제 모델로 돌려 정한 것, 안 정한 것, 의견, 할 일과 한 줄 요약을 본다.
// 미티와 한 회의처럼 길잡이(liveHints)를 줘서 Sonnet 판으로 뽑는다. HEAD는 비어 있다(첫 회의).
// LIVE_LLM=1 npx tsx scripts/post-meeting-check.ts [--agent ../src/lib/agent-before] 대본.md …
// 대본은 tests/live/scenarios 꼴. "화자 N"만 말한 혼자 회의는 회의 뒤 정리(post-meeting.ts)처럼 참석자 이름으로 바꿔 넣는다
import "./env";
import fs from "node:fs";
import path from "node:path";

const RESULT_KIND = (type: string, status: string) =>
  type === "action" ? "할 일" : type === "decision" ? (status === "proposed" ? "안 정한 것" : "정한 것") : type === "question" ? (status === "open" ? "안 정한 것" : "정해진 안건") : "의견";

async function main() {
  const args = process.argv.slice(2);
  const ai = args.indexOf("--agent");
  const agentPath = ai >= 0 ? args.splice(ai, 2)[1] : "../src/lib/agent";
  const before = agentPath.includes("before");
  const agent = (await import(agentPath)) as typeof import("../src/lib/agent");
  const { parseScenario } = await import("../src/lib/live/scenario");
  let total = 0;
  for (const file of args) {
    const sc = parseScenario(fs.readFileSync(file, "utf8"));
    const speakers = new Set(sc.lines.map((l) => l.speaker));
    const solo = !before && sc.participants.length === 1 && speakers.size === 1 && /^화자 \d+$/.test([...speakers][0]) ? sc.participants[0] : null;
    const utts = sc.lines.map((l, i) => ({ idx: i + 1, speaker: solo ?? l.speaker, text: l.text }));
    const t = before ? await agent.extractTopics(utts) : await agent.extractTopics(utts, sc.participants);
    const ex = await agent.extractCommits({ head: [], utterances: utts, sessionTitle: sc.title, heldAt: "2026-11-14", liveHints: "(회의 중 정리한 것 없음)" });
    const v = await agent.verifyCommits({ head: [], utterances: utts, commits: ex.commits, heldAt: "2026-11-14" });
    const cost = t.usage.cost_usd + ex.usage.cost_usd + v.usage.cost_usd;
    total += cost;
    const items = v.commits.flatMap((c) => c.changes.filter((ch) => ch.node).map((ch) => ({ kind: RESULT_KIND(ch.node!.type, ch.node!.status), type: ch.node!.type, title: ch.node!.title, body: ch.node!.body, owner: ch.node!.owner })));
    const count = (k: string) => items.filter((x) => x.kind === k).length;
    console.log(`\n## ${path.basename(file)} (${before ? "전" : "후"}) $${cost.toFixed(3)}`);
    console.log(`한 줄: ${t.one_line}`);
    console.log(`주제: ${t.topics.join(", ")}`);
    console.log(`정한 것 ${count("정한 것")} · 안 정한 것 ${count("안 정한 것")} · 의견 ${count("의견")} · 할 일 ${count("할 일")}${v.dropped.length ? ` · 검수에서 버림 ${v.dropped.length}` : ""} (옛 화면은 할 일 뺀 ${items.filter((x) => x.type !== "action").length}개를 모두 "정한 것 · 확정"으로 셌다)`);
    for (const x of items) console.log(`- [${x.kind}] ${x.title}${x.owner ? ` (${x.owner})` : ""} — ${x.body}`);
  }
  console.log(`\n합계 $${total.toFixed(3)}`);
}
void main();
