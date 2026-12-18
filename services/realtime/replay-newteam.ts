// 새 팀 대본을 받아쓴 글로 두뇌에 바로 흘린다 (소리·음성 서버 없이, 11/14 call-answer). 역할 판단을 빨리 여러 번 볼 때.
// 받아쓴 글과 시각은 bench 새 팀 회차(tests/fixtures/newteam-festival/newteam.wav를 Soniox로 받아쓴 것) 그대로다.
//   GALPI_DB_PATH=<새 팀 DB> GALPI_INGEST_DIR=<그 자료> LIVE_AGENT=1 MEETY_STATS_TEXT=speak npx tsx services/realtime/replay-newteam.ts
import "../../scripts/env";
import Database from "better-sqlite3";
import { docsForSpace } from "../../src/lib/live/docs";
import { getMeeting, onGap, onUtterance, shutdownMeetings, startMeeting, subscribe } from "../../src/lib/live/meeting";
import { rolesFor } from "../../src/components/app/prep";

// [시작 초, 끝 초, 화자, 글] — bench nt-before-r1 받아쓰기
const LINES: [number, number, string, string][] = [
  [1.0, 3.9, "화자 1", "오늘은 축제 부스 준비를 정해 볼게요."],
  [5.4, 8.3, "화자 2", "부스 이름은 오늘의 커피로 하면 어떨까요?"],
  [9.5, 14.3, "화자 1", "좋아요. 근데 요즘 대학 축제 부스 하루 매출이 보통 얼마쯤 되지?"],
  [15.5, 17.9, "화자 2", "글쎄요. 저도 잘 모르겠어요."],
  [26.9, 27.5, "화자 1", "미티."],
  [27.6, 30.2, "화자 1", "자료에 축제 날짜가 언제로 되어 있어?"],
  [40.2, 43.9, "화자 2", "메뉴판은 다음 주 월요일까지 만들어야. 해요."],
  [45.4, 48.1, "화자 1", "그리고. 재료 주문도 이번 주 안에 해야 하고요."],
  [57.1, 58.5, "화자 2", "홍보는 어떻게 하죠?"],
  [58.7, 60.0, "화자 2", "좋은 생각 있어요?"],
  [61.9, 63.3, "화자 1", "음. 글쎄요."],
  [73.3, 76.6, "화자 1", "미. 티, 커피 한 잔 가격은 얼마로 하면— 좋을까?"],
  [87.5, 88.3, "화자 2", "좋아요."],
  [89.0, 90.6, "화자 2", "그럼 오늘은 여기까지 할게요."],
];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function main() {
  const db = new Database(process.env.GALPI_DB_PATH!, { readonly: true });
  const spaceId = (db.prepare("SELECT id FROM spaces WHERE name LIKE '%새팀%'").get() as { id: string }).id;
  db.close();
  const m = startMeeting({ spaceId, title: "축제 부스 준비", participants: ["지호", "민수", "서연"], host: "지호", intensity: "high", agenda: [{ title: "축제 부스 준비", expected: ["메뉴", "담당", "가격"] }], docIds: docsForSpace(spaceId).map((d) => d.id), mode: "brainstorm", roles: rolesFor("brainstorm"), participation: 8 });
  const t0 = Date.now() + 1500; // 여는 말이 나올 틈 (bench와 비슷하게)
  const at = () => ((Date.now() - t0) / 1000).toFixed(1).padStart(5);
  subscribe(m, (e) => {
    const x = e as { type: string; kind?: string; text?: string; preview?: string; canvas?: { title?: string; lines?: string[] } };
    if (x.type === "speak") console.log(`${at()}   [말 ${x.kind}] ${x.text}`);
    else if (x.type === "think") console.log(`${at()}   [생각 ${x.kind}] ${x.text}`);
    else if (x.type === "hand_raise") console.log(`${at()}   [손듦 ${x.kind}] ${x.preview}`);
    else if (x.type === "show") console.log(`${at()}   [카드] ${[x.canvas?.title, ...(x.canvas?.lines ?? [])].join(" / ").slice(0, 120)}`);
  });
  await m.templatesReady;
  for (let i = 0; i < LINES.length; i++) {
    const [s, e, who, text] = LINES[i];
    await sleep(Math.max(0, t0 + e * 1000 + 300 - Date.now()));
    console.log(`${at()} ${who}: ${text}`);
    onUtterance(m, { id: i + 1, t0: s, t1: e, text, speaker: who, turn: 0.9 } as never);
    const next = LINES[i + 1]?.[0] ?? e + 12;
    const gap = (next - e) * 1000;
    for (const g of [300, 800, 1500]) if (gap > g) setTimeout(() => onGap(m, i + 1, g), g - 300);
  }
  await sleep(12000);
  const mm = getMeeting(m.id)!;
  console.log("--- 먼저 꺼내기", JSON.stringify(mm.planLog.map((x) => [x.uttId, x.tag, x.note ?? "", (x.text ?? "").slice(0, 40)])));
  console.log("--- 역할 후보", JSON.stringify(mm.roleLog.map((x) => [x.uttId, x.kind, x.note, x.text.slice(0, 40)])));
  console.log("--- 제안 모델 출력", JSON.stringify(mm.stats.filter((x) => x.route === "suggest").map((x) => x.text)));
  console.log("--- 웹 찾기", JSON.stringify(mm.webLog.map((x) => [x.query, x.reply, x.note ?? ""])));
  console.log(`--- 값 $${mm.stats.reduce((a, x) => a + x.cost, 0).toFixed(4)}`);
  shutdownMeetings();
  process.exit(0);
}
void main();
