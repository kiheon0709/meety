// 새 팀 시험 DB 만들기 (11/14 call-answer): 지난 기록 없는 팀 하나 + 올린 자료 하나(축제 계획). bench.ts --space 새팀 으로 돌린다.
// 베타 새 팀 대본(docs/plan/beta-ready-2026-11-13.md 6장)과 같은 자료·참석자. 원본 팀 기록(data/ctxgit.db)은 건드리지 않는다.
//   GALPI_DB_PATH=<새 파일> GALPI_INGEST_DIR=<새 폴더> npx tsx services/realtime/bench-newteam-setup.ts
import "../../scripts/env";
import fs from "node:fs";
import path from "node:path";
import { addMember, createSpace } from "../../src/lib/service";
import { ingestFile } from "../../src/lib/ingest";
import { bindDoc, getFacts } from "../../src/lib/live/docs";

async function main() {
  const db = process.env.GALPI_DB_PATH;
  if (!db || path.resolve(db) === path.resolve("data", "ctxgit.db")) throw new Error("GALPI_DB_PATH를 새 파일로 (원본 팀 기록에 쓰지 않는다)");
  if (!process.env.GALPI_INGEST_DIR) throw new Error("GALPI_INGEST_DIR를 새 폴더로");
  const sp = createSpace("새팀 축제부스");
  for (const n of ["지호", "민수", "서연"]) addMember(sp.id, n);
  const src = path.join("tests", "fixtures", "newteam-festival", "festival.md");
  const dst = path.join(process.env.GALPI_INGEST_DIR, "src", "축제계획.md");
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
  const r = await ingestFile(dst);
  bindDoc(sp.id, r.info.id);
  console.log(JSON.stringify({ space: sp.id, doc: r.info.id, facts: getFacts(r.info.id).map((f) => f.text) }));
}
void main().catch((e) => {
  console.error(e);
  process.exit(1);
});
