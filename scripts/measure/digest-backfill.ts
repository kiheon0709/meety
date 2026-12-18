// 회의 기록 digest에 짚은 어긋남의 HEAD 결정 id(nodeIds)를 채운다 — 11/10 nodeIds를 넣기 전에 만든 비교용 회의(finish-compare)를 다시 쓰려고.
// 회의 중 두뇌가 쓴 근거(cand.nodeIds)는 남아 있지 않아서, 어긋남의 "against" 글과 가장 많이 겹치는 확정 결정으로 맞춘다(겹침 0.2 이상).
//   GALPI_DB_PATH=<복사본> npx tsx scripts/measure/digest-backfill.ts <세션 id…>
import "../env";

if (!process.env.GALPI_DB_PATH) {
  console.error("GALPI_DB_PATH(복사본)를 주세요");
  process.exit(1);
}

async function main() {
  const { getDb } = await import("../../src/lib/db");
  const { getHead } = await import("../../src/lib/head");
  const { overlap } = await import("../../src/lib/live/rules");
  const db = getDb();
  for (const id of process.argv.slice(2)) {
    const s = db.prepare(`SELECT space_id, live_json FROM sessions WHERE id = ?`).get(id) as { space_id: string; live_json: string | null };
    const rec = s?.live_json ? JSON.parse(s.live_json) : null;
    if (!rec?.digest) continue;
    const decisions = getHead(s.space_id).filter((n) => n.type === "decision");
    for (const c of rec.digest.conflicts as { against: string; nodeIds?: string[] }[]) {
      const best = decisions.map((n) => ({ id: n.id, score: overlap(c.against, `${n.title} ${n.body}`) })).sort((a, b) => b.score - a.score)[0];
      if (best && best.score >= 0.2) c.nodeIds = [best.id];
      console.log(id, c.against, "→", c.nodeIds ?? "(없음)", best?.score.toFixed(2));
    }
    db.prepare(`UPDATE sessions SET live_json = ? WHERE id = ?`).run(JSON.stringify(rec), id);
  }
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
