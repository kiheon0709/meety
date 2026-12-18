// 회의 뒤 정리 비교 (11/10, 3번 두뇌 세션): 미티와 한 회의(live_json 있는 세션)를 정리해서 무엇이 남았나와 비용을 JSON으로.
// 같은 DB 복사본 두 개에 한 번은 예전처럼(MEETY_LIVE_HINTS=0 MEETY_BRIEF_MODEL=claude-opus-5-5: Opus, 녹취만), 한 번은 기본(회의 중 결과 길잡이 + Sonnet)으로 돌려 견준다.
//   GALPI_DB_PATH=<복사본> [MEETY_LIVE_HINTS=0] npx tsx scripts/measure/finish-compare.ts <out.json> <세션 id…>
// 모델을 부른다(돈이 든다). 원본 DB에 쓰지 않게 GALPI_DB_PATH가 없으면 멈춘다.
import "../env";
import fs from "node:fs";

if (!process.env.GALPI_DB_PATH) {
  console.error("GALPI_DB_PATH(복사본)를 주세요");
  process.exit(1);
}
const [out, ...ids] = process.argv.slice(2);

async function main() {
  const { getDb } = await import("../../src/lib/db");
  const { processSession, getSession } = await import("../../src/lib/service");
  const rows = [];
  for (const id of ids) {
    const s = getSession(id);
    if (!s) throw new Error(`세션 없음: ${id}`);
    const t0 = Date.now();
    const r = await processSession(id);
    const ms = Date.now() - t0;
    const commits = getDb().prepare(`SELECT message, needs_review, changes_json FROM commits WHERE session_id = ? ORDER BY seq`).all(id) as { message: string; needs_review: number; changes_json: string }[];
    const changes = commits.flatMap((c) => JSON.parse(c.changes_json) as { op: string; node?: { type?: string; title?: string; status?: string }; id?: string }[]);
    const stages = (JSON.parse(getSession(id)?.usage_json ?? "{}") as { stages?: Record<string, number> }).stages ?? {};
    rows.push({
      id,
      title: s.title,
      ms,
      cost: r.usage.cost_usd,
      stages,
      usage: r.usage,
      commits: commits.map((c) => ({ message: c.message, review: !!c.needs_review })),
      changes: changes.map((c) => `${c.op} ${c.node?.type ?? ""} ${c.node?.status ?? ""} ${c.node?.title ?? c.id ?? ""}`.replace(/\s+/g, " ").trim()),
    });
    console.log(`${s.title}: 커밋 ${commits.length} · 바뀜 ${changes.length} · ${(ms / 1000).toFixed(0)}초 · $${r.usage.cost_usd.toFixed(4)} · ${Object.entries(stages).map(([k, v]) => `${k} $${v.toFixed(4)}`).join(" ")}`);
  }
  fs.writeFileSync(out, JSON.stringify(rows, null, 1));
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
