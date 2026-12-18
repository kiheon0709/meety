// 장면 자료 저장소(이미 읽어 둔 사실과 캐시)를 측정에 다시 쓸 때, 돈 없이 되는지 미리 본다.
// 회의 시작 때 두뇌가 묶인 자료를 다시 읽는데(refreshDocs → ingestFile), 파일 내용 해시의 캐시가 있으면 모델을 안 부른다.
// 캐시가 없는 자료(파일이 바뀌었거나 없음)는 다시 읽어 돈이 든다 → 그 자료의 예전 읽기 비용으로 어림한다.
//   npx tsx scripts/measure/scene-docs.ts <자료 저장소> <코드 폴더>
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

// src/lib/ingest/config.ts EXTRACT_MODEL·EXTRACT_VERSION, store.ts cacheFile과 같게
const CACHE_KEY = "claude-haiku-5-5-v3";
const cacheFile = (ingest: string, hash: string) => path.join(ingest, "cache", `${hash.slice(0, 24)}-${CACHE_KEY}.json`);

export type DocCheck = { id: string; path: string; spaces: string[]; cached: boolean; why?: string; estUsd: number };

export function checkSceneDocs(ingest: string, code: string): DocCheck[] {
  const owners = JSON.parse(fs.readFileSync(path.join(ingest, "owners.json"), "utf8")) as Record<string, string[]>;
  const index = (JSON.parse(fs.readFileSync(path.join(ingest, "index.json"), "utf8")) as { docs: Record<string, { path: string; hash: string }> }).docs;
  return Object.entries(owners).map(([id, spaces]) => {
    const e = index[id];
    // 어림: 예전 내용의 읽기 비용 (캐시에 남은 usage), 없으면 큰 자료 하나 값 $0.015
    const old = e ? (JSON.parse(fs.existsSync(cacheFile(ingest, e.hash)) ? fs.readFileSync(cacheFile(ingest, e.hash), "utf8") : "{}") as { usage?: { cost_usd?: number } }) : {};
    const estUsd = old.usage?.cost_usd ?? 0.015;
    if (!e) return { id, path: "", spaces, cached: false, why: "목록에 없음", estUsd };
    const file = path.join(code, e.path);
    if (!fs.existsSync(file)) return { id, path: e.path, spaces, cached: true, why: "코드 폴더에 파일 없음 (다시 안 읽고 예전 사실을 씀)", estUsd: 0 };
    const hash = crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
    return fs.existsSync(cacheFile(ingest, hash)) ? { id, path: e.path, spaces, cached: true, estUsd: 0 } : { id, path: e.path, spaces, cached: false, why: "파일이 바뀌어 캐시 없음", estUsd };
  });
}

export function sceneDocsLine(cs: DocCheck[]): string {
  const miss = cs.filter((c) => !c.cached);
  return miss.length
    ? `자료 ${cs.length}개 가운데 ${miss.length}개는 다시 읽는다 (${miss.map((c) => `${c.id}: ${c.why}`).join(", ")}), 어림 $${miss.reduce((a, c) => a + c.estUsd, 0).toFixed(3)}`
    : `자료 ${cs.length}개 모두 캐시가 있어 다시 읽어도 돈이 안 든다`;
}

if (process.argv[1]?.endsWith("scene-docs.ts")) {
  const [ingest, code] = process.argv.slice(2);
  const cs = checkSceneDocs(path.resolve(ingest), path.resolve(code ?? process.cwd()));
  for (const c of cs) console.log(`${c.cached ? "✓" : "✕"} ${c.id} (${c.path || "?"}) → ${c.spaces.join(", ")}${c.why ? ` · ${c.why}` : ""}${c.cached ? "" : ` · 어림 $${c.estUsd.toFixed(4)}`}`);
  console.log(sceneDocsLine(cs));
}
