// 시험 실행이 진짜 data/에 쓰지 않는다 (H15). 돌리는 것은 tests/global-setup.ts, 도구는 ./real-data.ts
// 시험 파일 순서는 정해져 있지 않아서, 이 파일은 "여기까지" 쓴 것만 잡는다. 실행 전체는 전역 설정의 끝 처리가 같은 비교로 잡는다
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { dataDir } from "../../src/lib/ingest/config";
import { uploadRoot } from "../../src/server/storage";
import { applyRedirects, BEFORE_ENV, describeChanges, diffTree, GUARDED_ENV, isInside, listTree, realDataDir, REDIRECTS, RUN_DIR_ENV, type Tree } from "./real-data";

describe("시험이 진짜 자료 폴더에 쓰지 않는다", () => {
  it("전역 설정이 이번 실행의 임시 폴더를 만들고 시작 때 data/ 목록을 찍어 두었다", () => {
    const runDir = process.env[RUN_DIR_ENV];
    expect(runDir, "vitest.config.ts globalSetup에 tests/global-setup.ts가 있어야 해요").toBeTruthy();
    expect(fs.existsSync(runDir!)).toBe(true);
    expect(isInside(runDir!, os.tmpdir())).toBe(true);
    expect(fs.existsSync(process.env[BEFORE_ENV]!)).toBe(true);
  });

  it("자료 경로 환경 변수가 모두 차 있고 진짜 data/ 밖을 가리킨다", () => {
    for (const k of GUARDED_ENV) {
      const v = process.env[k];
      expect(v, k).toBeTruthy();
      expect(isInside(v!, realDataDir()), `${k}=${v}`).toBe(false);
    }
    // 제품 코드가 실제로 고르는 경로도 본다 (기본값으로 떨어지지 않는다)
    expect(isInside(dataDir(), realDataDir()), dataDir()).toBe(false);
    expect(isInside(uploadRoot(), realDataDir()), uploadRoot()).toBe(false);
  });

  it("이번 실행이 여기까지 진짜 data/에 쓴 것이 없다", () => {
    const { dir, tree } = JSON.parse(fs.readFileSync(process.env[BEFORE_ENV]!, "utf8")) as { dir: string; tree: Tree };
    expect(dir).toBe(realDataDir());
    const changes = diffTree(tree, listTree(dir));
    expect(changes, describeChanges(dir, changes)).toEqual([]);
  });
});

describe("살피는 도구 자체", () => {
  it("값이 있는 환경 변수는 그대로 두고 빈 것만 채운다", () => {
    const env = { GALPI_INGEST_DIR: "/somewhere/else", GALPI_UPLOAD_DIR: "" } as Record<string, string | undefined> as NodeJS.ProcessEnv;
    const set = applyRedirects("/run", env);
    expect(env.GALPI_INGEST_DIR).toBe("/somewhere/else");
    expect(env.GALPI_UPLOAD_DIR).toBe(path.join("/run", REDIRECTS.GALPI_UPLOAD_DIR));
    expect(set).not.toContain("GALPI_INGEST_DIR");
    expect(set).toContain("MEETY_UPLOAD_DIR");
  });

  it("파일을 새로 쓰거나 고치거나 지우면 목록 비교가 잡는다", () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "meety-real-data-self-"));
    try {
      fs.mkdirSync(path.join(d, "ingest"));
      fs.writeFileSync(path.join(d, "ingest", "index.json"), "{}");
      const t0 = listTree(d);
      expect(diffTree(t0, listTree(d))).toEqual([]);
      fs.writeFileSync(path.join(d, "ingest", "new.json"), "x");
      expect(diffTree(t0, listTree(d)).some((c) => c.includes(path.join("ingest", "new.json")))).toBe(true);
      const t1 = listTree(d);
      fs.writeFileSync(path.join(d, "ingest", "index.json"), "{\"a\":1}");
      expect(diffTree(t1, listTree(d)).some((c) => c.startsWith("바뀜") && c.includes("index.json"))).toBe(true);
      const t2 = listTree(d);
      fs.rmSync(path.join(d, "ingest", "new.json"));
      expect(diffTree(t2, listTree(d)).some((c) => c.startsWith("없어짐"))).toBe(true);
    } finally {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it("isInside는 data 자체와 그 아래만 안으로 본다", () => {
    expect(isInside("/r/data", "/r/data")).toBe(true);
    expect(isInside("/r/data/ingest", "/r/data")).toBe(true);
    expect(isInside("/r/data-old/x", "/r/data")).toBe(false);
    expect(isInside("/tmp/x", "/r/data")).toBe(false);
  });
});
