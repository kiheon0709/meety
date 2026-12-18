// 행동 기계 폴더의 경계 (docs/pipeline/target.md 10절 A2, 이 물결의 지시: 아무 데도 잇지 않는다).
//   1. src/lib/actions/ 와 tests/actions/ 밖의 어느 파일도 이 폴더를 가져오지 않는다 (오늘 미티가 하는 일은 하나도 안 바뀐다)
//   2. 이 폴더는 시계를 밖에서 받는다. Date.now, new Date, 타이머, 난수, 환경 변수가 없다
//   3. 이 폴더는 불러오는 것만으로 다른 모듈을 싣지 않는다 (node:crypto와 폴더 안, 그리고 꼴 가져오기만)
//   4. 모듈 수준에서 값을 바꾸는 변수가 없다
// src/lib/actions.ts(서버 액션 파일)와 src/lib/actions/(이 폴더)는 이름이 겹친다. "@/lib/actions"는 파일로 풀리므로
// 폴더에 index 파일이 없어야 한다. 그것도 본다.
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const DIR = path.join(ROOT, "src", "lib", "actions");
const OWN = [path.join(ROOT, "src", "lib", "actions") + path.sep, path.join(ROOT, "tests", "actions") + path.sep];
// 훑지 않는 곳: 받은 것, 만든 것, 다른 작업 사본, 홀드아웃(이 저장소의 규칙상 읽지 않는다), 시험 임시, 자료
const SKIP = new Set(["node_modules", ".next", ".git", ".claude", ".venv", "data", ".tmp", "holdout", "coverage", "out", "build"]);
const EXT = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (EXT.test(e.name) && !e.name.endsWith(".d.ts")) out.push(p);
  }
  return out;
}

// 파일 안의 모듈 지정자 전부 (정적 가져오기, 내보내기 from, 동적 가져오기, require, vi.mock)
const SPEC = [/\b(?:import|export)\s+(?:type\s+)?[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]/g, /\bimport\s*['"]([^'"]+)['"]/g, /\bimport\s*\(\s*['"`]([^'"`]+)['"`]\s*\)/g, /\brequire\s*\(\s*['"`]([^'"`]+)['"`]\s*\)/g, /\bvi\.(?:mock|doMock|importActual)\s*\(\s*['"`]([^'"`]+)['"`]/g];
function specifiers(src: string): string[] {
  const out: string[] = [];
  for (const re of SPEC) for (const m of src.matchAll(re)) out.push(m[1]);
  return out;
}

// 지정자가 이 폴더 안으로 풀리는가
function hitsActions(file: string, spec: string): boolean {
  let abs: string;
  if (spec.startsWith("@/")) abs = path.join(ROOT, "src", spec.slice(2));
  else if (spec.startsWith(".")) abs = path.resolve(path.dirname(file), spec);
  else if (spec.startsWith("src/")) abs = path.join(ROOT, spec);
  else return false;
  abs = abs.replace(/\.(ts|tsx|js|mjs|cjs)$/, "");
  if (abs.startsWith(DIR + path.sep)) return true;
  // 폴더 이름 그대로: 같은 이름의 파일(src/lib/actions.ts)이 있으면 그 파일로 풀린다
  if (abs === DIR) return !fs.existsSync(DIR + ".ts");
  return false;
}

describe("행동 기계 폴더는 아직 아무 데도 이어지지 않았다", () => {
  const files = walk(ROOT);

  it("훑기가 제대로 돈다 (파일을 넉넉히 찾고, 같은 이름의 서버 액션 파일 가져오기는 이 폴더로 안 셈)", () => {
    expect(files.length).toBeGreaterThan(300);
    expect(files.some((f) => f.endsWith(path.join("src", "lib", "live", "entry.ts")))).toBe(true);
    const legacy = files.find((f) => fs.readFileSync(f, "utf8").includes('from "@/lib/actions"'));
    expect(legacy).toBeDefined();
    expect(hitsActions(legacy!, "@/lib/actions")).toBe(false);
    // 스스로 시험: 이 폴더를 가리키는 지정자는 잡는다
    const fake = path.join(ROOT, "src", "lib", "live", "x.ts");
    for (const s of ["@/lib/actions/machine", "../actions/store", "../actions/kinds/export-decisions", "@/lib/actions/types.ts"]) expect(hitsActions(fake, s), s).toBe(true);
    expect(specifiers(`import { a } from "@/lib/actions/machine";\nconst m = await import("../actions/store");\nvi.mock("@/lib/actions/types");\nexport * from "./x";`)).toEqual(["@/lib/actions/machine", "./x", "../actions/store", "@/lib/actions/types"]);
  });

  it("src/lib/actions/ 와 tests/actions/ 밖에서 이 폴더를 가져오는 파일이 없다", () => {
    const bad: string[] = [];
    for (const f of files) {
      if (OWN.some((o) => f.startsWith(o))) continue;
      const src = fs.readFileSync(f, "utf8");
      for (const s of specifiers(src)) if (hitsActions(f, s)) bad.push(`${path.relative(ROOT, f)} → ${s}`);
      // 지정자를 글로 이어 붙이는 꼼수까지는 못 잡으므로 파일 이름이 글로 나오는지도 본다
      if (/lib\/actions\/(machine|store|types|kinds)/.test(src)) bad.push(`${path.relative(ROOT, f)} (글)`);
    }
    expect(bad).toEqual([]);
  });

  it("폴더에 index 파일이 없다 (\"@/lib/actions\"가 계속 서버 액션 파일로 풀리게)", () => {
    for (const n of ["index.ts", "index.tsx", "index.js"]) expect(fs.existsSync(path.join(DIR, n))).toBe(false);
    expect(fs.existsSync(DIR + ".ts")).toBe(true);
  });
});

describe("행동 기계 폴더 안", () => {
  const own = walk(DIR);

  it("파일이 있다", () => {
    expect(own.map((f) => path.relative(DIR, f)).sort()).toEqual(["kinds/export-decisions.ts", "machine.ts", "store.ts", "types.ts"].map((x) => x.split("/").join(path.sep)));
  });

  it("시계와 타이머와 난수와 환경 변수를 직접 쓰지 않는다 (주석 밖)", () => {
    const bad: string[] = [];
    for (const f of own) {
      const code = fs
        .readFileSync(f, "utf8")
        .split("\n")
        .map((l) => l.replace(/\/\/.*$/, ""))
        .join("\n");
      for (const re of [/Date\.now/, /new Date\b/, /\bDate\(/, /performance\.now/, /setTimeout/, /setInterval/, /setImmediate/, /queueMicrotask/, /Math\.random/, /process\.env/, /\bfetch\(/, /safeFetch|fetchImpl/]) if (re.test(code)) bad.push(`${path.relative(ROOT, f)}: ${re}`);
    }
    expect(bad).toEqual([]);
  });

  it("불러올 때 실리는 것은 node:crypto와 폴더 안뿐이다. 다른 모듈은 꼴만 가져온다", () => {
    const bad: string[] = [];
    for (const f of own) {
      const src = fs.readFileSync(f, "utf8");
      for (const m of src.matchAll(/^\s*(import|export)\s+(type\s+)?([^'";]*?)\s*from\s*['"]([^'"]+)['"]/gm)) {
        const typeOnly = !!m[2];
        const spec = m[4];
        const inside = spec.startsWith(".") && path.resolve(path.dirname(f), spec).startsWith(DIR);
        if (!typeOnly && !inside && spec !== "node:crypto") bad.push(`${path.relative(ROOT, f)} → ${spec}`);
      }
      if (/\bimport\s*\(|\brequire\s*\(/.test(src)) bad.push(`${path.relative(ROOT, f)}: 동적 가져오기`);
    }
    expect(bad).toEqual([]);
  });

  it("모듈 수준에서 값을 바꾸는 변수(let, var)가 없다", () => {
    const bad: string[] = [];
    for (const f of own) for (const [i, l] of fs.readFileSync(f, "utf8").split("\n").entries()) if (/^(export\s+)?(let|var)\s/.test(l)) bad.push(`${path.relative(ROOT, f)}:${i + 1}`);
    expect(bad).toEqual([]);
  });
});
