// 시험이 진짜 data/ 아래(팀 기록 DB, 자료 읽기 결과, 올린 파일, 모델, 비밀 파일)에 쓰지 못하게 하는 도구 (H15).
// tests/global-setup.ts가 실행 맨 앞에서 쓰는 경로를 실행마다 새 임시 폴더로 돌리고, 시작 때 data/ 목록을 찍어 둔다.
// tests/hygiene/real-data.test.ts와 전역 설정의 끝 처리가 그 목록과 지금 목록을 견준다.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// 환경 변수 이름 → 임시 폴더 안 자리. 이름은 제품 코드가 읽는 그대로 둔다 (바꾸지 않는다).
// 값이 이미 있으면(사람이 일부러 준 값) 건드리지 않는다. 빈 글자는 없는 것으로 본다 (제품 코드가 || 로 기본값을 고른다)
//   GALPI_INGEST_DIR  src/lib/ingest/config.ts dataDir()      기본 data/ingest (index.json, docs, cache, vec, owners.json, live-templates.json)
//   GALPI_UPLOAD_DIR  src/lib/ingest/sources.ts, integrations/upload.ts  기본 dataDir() 옆 uploads (= data/uploads)
//   MEETY_UPLOAD_DIR  src/server/storage.ts uploadRoot()      기본 data/uploads/v1
//   GALPI_MODELS_DIR  src/lib/ingest/embed.ts modelsDir()      기본 dataDir() 옆 models (= data/models)
//   DISCORD_LINKS_FILE services/discord/index.ts              기본 data/discord-links.json
// GALPI_DB_PATH(기본 data/ctxgit.db)와 MEETY_TOKEN_KEY_FILE(기본 data/.secrets/token.key)은 vitest.config.ts의 env가 tests/.tmp로 이미 돌린다
export const REDIRECTS: Record<string, string> = {
  GALPI_INGEST_DIR: "ingest",
  GALPI_UPLOAD_DIR: "uploads",
  MEETY_UPLOAD_DIR: path.join("uploads", "v1"),
  GALPI_MODELS_DIR: "models",
  DISCORD_LINKS_FILE: "discord-links.json",
};

// 진짜 자료가 있다고 보는 경로를 가리키면 안 되는 환경 변수 (위 다섯과 vitest.config.ts가 돌리는 둘)
export const GUARDED_ENV = [...Object.keys(REDIRECTS), "GALPI_DB_PATH", "MEETY_TOKEN_KEY_FILE"];

// 전역 설정이 남기는 표시. 시험 파일이 이 둘로 실행 폴더와 시작 때 목록을 찾는다
export const RUN_DIR_ENV = "MEETY_TEST_RUN_DIR";
export const BEFORE_ENV = "MEETY_TEST_REAL_DATA_BEFORE";

export const realDataDir = (root = process.cwd()) => path.join(root, "data");

// 값이 없는 것만 dir 안 자리로 채운다. 채운 이름을 돌려준다
export function applyRedirects(dir: string, env: NodeJS.ProcessEnv = process.env): string[] {
  const set: string[] = [];
  for (const [k, rel] of Object.entries(REDIRECTS)) {
    if (env[k]) continue;
    env[k] = path.join(dir, rel);
    set.push(k);
  }
  return set;
}

// 실행마다 새 임시 폴더 (os.tmpdir 아래. 저장소 안이 아니다)
export const makeRunDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "meety-vitest-"));

// p가 dir 자체이거나 그 아래인가 (상대 경로는 cwd 기준으로 푼다)
export function isInside(p: string, dir: string): boolean {
  const rel = path.relative(path.resolve(dir), path.resolve(p));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

// 폴더 아래 모든 것의 목록: 상대 경로 → 종류, 크기, 바뀐 때. 폴더도 넣는다 (안에 파일을 만들거나 지우면 폴더의 바뀐 때가 바뀐다).
// 링크는 따라가지 않는다. Finder가 쓰는 .DS_Store는 뺀다. 폴더가 없으면 빈 목록
export type Tree = Record<string, string>;
export function listTree(dir: string): Tree {
  const out: Tree = {};
  const walk = (abs: string, rel: string) => {
    let st: fs.Stats;
    try {
      st = fs.lstatSync(abs);
    } catch {
      return; // 그 사이 사라졌다
    }
    if (st.isDirectory()) {
      out[rel || "."] = `d:${st.mtimeMs}`;
      let names: string[] = [];
      try {
        names = fs.readdirSync(abs);
      } catch {
        return;
      }
      for (const n of names.sort()) if (n !== ".DS_Store") walk(path.join(abs, n), rel ? path.join(rel, n) : n);
    } else out[rel] = `${st.isSymbolicLink() ? "l" : "f"}:${st.size}:${st.mtimeMs}`;
  };
  walk(dir, "");
  return out;
}

// 두 목록의 차이: 새로 생긴 것, 없어진 것, 바뀐 것
export function diffTree(before: Tree, after: Tree): string[] {
  const out: string[] = [];
  for (const k of Object.keys(after).sort()) {
    if (!(k in before)) out.push(`새로 생김 ${k}`);
    else if (before[k] !== after[k]) out.push(`바뀜 ${k} (${before[k]} → ${after[k]})`);
  }
  for (const k of Object.keys(before).sort()) if (!(k in after)) out.push(`없어짐 ${k}`);
  return out;
}

export function describeChanges(dir: string, changes: string[]): string {
  return [
    `시험 실행이 진짜 자료 폴더 ${dir} 에 썼어요 (${changes.length}곳). 쓰는 시험이 임시 폴더를 쓰게 고쳐 주세요.`,
    `같은 때에 다른 프로세스(개발 서버 등)가 이 폴더에 썼을 수도 있어요.`,
    ...changes.slice(0, 40).map((c) => `  ${c}`),
  ].join("\n");
}
