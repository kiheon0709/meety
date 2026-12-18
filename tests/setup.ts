import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { applyRedirects, RUN_DIR_ENV } from "./hygiene/real-data";

const p = process.env.GALPI_DB_PATH!;
fs.mkdirSync(path.dirname(p), { recursive: true });
for (const f of [p, `${p}-wal`, `${p}-shm`]) if (fs.existsSync(f)) fs.rmSync(f);

// 자료 경로는 tests/global-setup.ts가 실행 맨 앞에서 임시 폴더로 돌린다 (H15).
// 전역 설정 없이 이 파일만 도는 설정으로 돌려도 진짜 data/에 쓰지 않게, 빈 값만 임시 폴더로 채운다 (시험 DB 이름이 실행마다 달라 폴더도 실행마다 다르다)
if (!process.env[RUN_DIR_ENV]) applyRedirects(path.join(os.tmpdir(), `meety-vitest-${path.basename(p, ".db")}`));
