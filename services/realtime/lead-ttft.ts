// 부름 대답 첫 줄(lead 줄) 모델의 첫 토큰과 지시문 캐시가 맞는지 (11/14 call-answer). 새 팀 회의 맥락(자료 하나)으로 같은 꼴 요청을 N번.
//   GALPI_DB_PATH=<새 팀 DB> GALPI_INGEST_DIR=<그 자료> npx tsx services/realtime/lead-ttft.ts [--n 8] [--route lead] [--max 80]
import "../../scripts/env";
import Database from "better-sqlite3";
import { docsForSpace } from "../../src/lib/live/docs";
import { call } from "../../src/lib/live/llm";
import { ANSWER_SYSTEM } from "../../src/lib/live/prompts";
import { FACT_ONLY_LEAD } from "../../src/lib/live/rules";
import { shutdownMeetings, startMeeting } from "../../src/lib/live/meeting";

const argv = process.argv.slice(2);
const opt = (k: string, d: string) => (argv.includes(`--${k}`) ? argv[argv.indexOf(`--${k}`) + 1] : d);
const N = Number(opt("n", "8"));
const ROUTE = opt("route", "lead") as NonNullable<Parameters<typeof call>[1]["route"]>;
const MAX = Number(opt("max", "80"));
const QS = ["자료에 축제 날짜가 언제로 되어 있어?", "커피 한 잔 가격은 얼마로 하면 좋을까?", "부스 자리는 어디야?", "예산이 얼마였지?"];

async function main() {
  const db = new Database(process.env.GALPI_DB_PATH!, { readonly: true });
  const spaceId = (db.prepare("SELECT id FROM spaces WHERE name LIKE '%새팀%'").get() as { id: string }).id;
  db.close();
  const m = startMeeting({ spaceId, title: "축제 부스 준비", participants: ["지호", "민수", "서연"], intensity: "high", agenda: [{ title: "축제 부스 준비", expected: [] }], docIds: docsForSpace(spaceId).map((d) => d.id), mode: "brainstorm", participation: 8 });
  await m.templatesReady;
  const rows: { first: number; ms: number; cacheRead: number; input: number; cost: number; model: string }[] = [];
  for (let i = 0; i < N; i++) {
    const q = QS[i % QS.length];
    const t0 = Date.now();
    let first = 0;
    const r = await call("speak", { system: [ANSWER_SYSTEM, m.ctx.text], user: `## 최근 발화\n지호: 오늘은 축제 부스 준비를 정해 볼게요.\n\n## 질문\n지호: 미티, ${q}${FACT_ONLY_LEAD}`, maxTokens: MAX, route: ROUTE, allowTruncated: true, onText: () => (first ||= Date.now() - t0) });
    const comma = r.text.search(/[,.?!]\s/);
    rows.push({ first, ms: r.stat.ms, cacheRead: r.stat.cacheRead, input: r.stat.input, cost: r.stat.cost, model: r.stat.model });
    console.log(JSON.stringify({ q, first, statFirst: r.stat.firstTokenMs, ms: r.stat.ms, cacheRead: r.stat.cacheRead, cacheWrite: r.stat.cacheWrite, input: r.stat.input, model: r.stat.model, firstPhraseChars: comma, text: r.text.split("\n")[0] }));
  }
  const med = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
  console.log(`첫 글 중앙 ${med(rows.map((x) => x.first))}ms, 다 받음 중앙 ${med(rows.map((x) => x.ms))}ms, 캐시 읽은 판 ${rows.filter((x) => x.cacheRead > 0).length}/${N}, 값 $${rows.reduce((a, x) => a + x.cost, 0).toFixed(4)}`);
  shutdownMeetings();
  process.exit(0);
}
void main();
