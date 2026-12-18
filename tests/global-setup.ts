// vitest 전역 설정 (실행마다 한 번, 시험 작업자를 띄우기 전에 돈다). H15
// 1. 시험이 쓰는 자료 경로(GALPI_INGEST_DIR 등, tests/hygiene/real-data.ts REDIRECTS)가 비어 있으면 이번 실행의 임시 폴더로 돌린다.
//    vitest는 작업자를 띄울 때 이 프로세스의 process.env를 넘기므로, 어떤 모듈이 환경을 읽기 전에 작업자와 그 자식 프로세스까지 닿는다.
// 2. 시작 때 진짜 data/ 목록을 찍어 둔다. 끝날 때 다시 찍어 다르면 실행을 실패로 만든다 (중간 확인은 tests/hygiene/real-data.test.ts).
//    목록은 이 실행의 cwd 아래 data/만 본다. 다른 워크트리의 시험이 같은 때에 돌아도 서로 건드리지 않는다.
import fs from "node:fs";
import path from "node:path";
import { applyRedirects, BEFORE_ENV, describeChanges, diffTree, listTree, makeRunDir, realDataDir, RUN_DIR_ENV } from "./hygiene/real-data";

export default function setup() {
  const runDir = makeRunDir();
  applyRedirects(runDir);
  const dir = realDataDir();
  const before = listTree(dir);
  const snap = path.join(runDir, "real-data-before.json");
  fs.writeFileSync(snap, JSON.stringify({ dir, tree: before }));
  process.env[RUN_DIR_ENV] = runDir;
  process.env[BEFORE_ENV] = snap;
  return () => {
    const changes = diffTree(before, listTree(dir));
    fs.rmSync(runDir, { recursive: true, force: true });
    if (changes.length) throw new Error(describeChanges(dir, changes));
  };
}
