// 대본 목록 (tests/live/manifest.json, docs/pipeline/contracts/eval-format.md 4절): 파일이 다 있는지, 역할 일곱이 다 있는지,
// live-eval과 roles.ts가 쓰는 묶음이 이 파일에서 나오는지. 모델을 안 부른다.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { lintScenario, parseScenario } from "../../src/lib/live/scenario";
import { codeRoot, defaultSet, holdRolesOf, loadManifest, MANIFEST_FILE, MANIFEST_SCHEMA, OTHER_ROLES, readManifestFile, reportDir, ROLE_COLS, roleSet, rolesTable, selectNames, splitOf } from "../../scripts/live-lib";

const m = loadManifest();
const refs = [...m.refs.values()];
const seven: readonly string[] = ROLE_COLS;

describe("대본 목록의 꼴", () => {
  it("저장소 뿌리에서 읽는다 (cwd와 상관없이)", () => {
    expect(fs.existsSync(path.join(codeRoot(), "package.json"))).toBe(true);
    expect(fs.existsSync(path.join(codeRoot(), MANIFEST_FILE))).toBe(true);
    expect(readManifestFile(path.join(codeRoot(), MANIFEST_FILE)).schema).toBe(MANIFEST_SCHEMA);
  });

  it("대본마다 파일이 있고, 역할과 꺼낼 때/참을 때와 쪽과 상태가 계약에 있는 값이다", () => {
    expect(refs.length).toBeGreaterThanOrEqual(40);
    for (const r of refs) {
      expect(fs.existsSync(r.path), `${r.name}: ${r.file}`).toBe(true);
      expect([...seven, ...OTHER_ROLES], r.name).toContain(r.role);
      expect(["fire", "hold", "mixed"], r.name).toContain(r.polarity);
      expect(["dev", "holdout"], r.name).toContain(r.split);
      expect(["ok", "broken"], r.name).toContain(r.status);
      expect(path.isAbsolute(r.file), r.name).toBe(false);
    }
  });

  it("저장소의 목록에는 고칠 쪽(dev)만 있다 (홀드아웃은 저장소 밖 목록에 둔다)", () => {
    expect(refs.filter((r) => r.split !== "dev").map((r) => r.name)).toEqual([]);
  });

  it("깨진 대본에는 까닭이 적혀 있다", () => {
    for (const r of refs.filter((x) => x.status === "broken")) expect((r.why ?? "").length, r.name).toBeGreaterThan(10);
  });

  it("새 대본 이름은 계약의 머리글자를 따른다 (주기 0 전의 이름은 그대로 둔다)", () => {
    const old = new Set(["A", "B", "N1", "N2", "N3", "L", "C", "P", "P2", "P3", "F1", "F2", "Q", "Q2", "D2", "S1", "S2", "S3", "AV", "WV"]);
    for (const r of refs.filter((x) => !old.has(x.name))) expect(r.name, r.name).toMatch(/^(OG|RC|FB|SC|QM|SG|AG|CF)\d+$/);
  });
});

describe("역할 일곱이 모두 일급이다", () => {
  it("역할마다 꺼낼 때 대본과 참을 때 대본이 있다. 없으면 목록의 noScenario에 까닭과 함께 적혀 있어야 한다", () => {
    const table = rolesTable(m);
    expect(table.map((r) => r.kind)).toEqual([...ROLE_COLS]);
    for (const r of table) {
      const listed = m.noScenario[r.kind];
      if (listed !== undefined) {
        expect(listed.length, r.kind).toBeGreaterThan(5);
        continue;
      }
      const mixed = refs.some((x) => x.role === r.kind && x.polarity === "mixed");
      expect(r.fire.length, `${r.kind}: 꺼낼 때 대본`).toBeGreaterThan(0);
      expect(r.hold.length + (mixed ? 1 : 0), `${r.kind}: 참을 때 대본`).toBeGreaterThan(0);
    }
  });

  it("역할마다 돌 수 있는(깨지지 않은) 꺼낼 때 대본과 참을 때 대본이 하나는 있다", () => {
    for (const r of rolesTable(m)) {
      if (m.noScenario[r.kind] !== undefined) continue;
      const ok = (names: string[]) => names.filter((n) => m.refs.get(n)!.status === "ok");
      expect(ok(r.fire).length, `${r.kind}: 꺼낼 때`).toBeGreaterThan(0);
      expect(ok([...r.hold, ...r.fire.filter((n) => m.refs.get(n)!.polarity === "mixed")]).length, `${r.kind}: 참을 때`).toBeGreaterThan(0);
    }
  });

  it("대본 글과 목록이 맞는다: 꺼낼 때 대본에는 그 역할의 기대 줄이 있고, 참을 때 대본에는 없다. '- roles:' 줄에는 그 역할이 들어 있다", () => {
    for (const r of refs.filter((x) => x.file.endsWith(".md") && x.role !== "long" && x.role !== "control")) {
      const sc = parseScenario(fs.readFileSync(r.path, "utf8"));
      expect(sc.lines.length, r.name).toBeGreaterThan(0);
      const kinds = sc.lines.flatMap((l) => l.expects.map((e) => (e.kind === "open_item" ? "owner_gap" : e.kind)));
      const holds = sc.lines.flatMap((l) => (l.holds ?? []).flatMap((h) => h.kinds as string[]));
      if (r.polarity === "fire" || r.polarity === "mixed") expect(kinds, `${r.name}: ${r.role} 기대 줄`).toContain(r.role);
      if (r.polarity === "hold") expect(kinds, `${r.name}: 참을 때 대본인데 ${r.role} 기대 줄이 있음`).not.toContain(r.role);
      if (r.polarity === "mixed") expect(holds, `${r.name}: mixed인데 ${r.role} hold 줄이 없음`).toContain(r.role);
      if (sc.roles && seven.includes(r.role)) expect(sc.roles, `${r.name}: - roles:`).toContain(r.role);
    }
  });

  it("참을 때 대본은 그 역할의 대본 전체 칸으로 채점된다 (hold 줄이 없는 옛 대본)", () => {
    expect(holdRolesOf(m.refs.get("OG2"))).toEqual(["owner_gap"]);
    expect(holdRolesOf(m.refs.get("F1"))).toEqual(["conflict"]);
    expect(holdRolesOf(m.refs.get("AG3"))).toEqual(["suggest"]);
    expect(holdRolesOf(m.refs.get("OG1"))).toEqual([]);
    expect(holdRolesOf(m.refs.get("AV"))).toEqual([]); // 긴 판과 대조 판은 역할 수에 넣지 않는다
    expect(holdRolesOf(m.refs.get("WV"))).toEqual([]);
    expect(holdRolesOf(undefined)).toEqual([]);
  });
});

describe("묶음은 목록에서 나온다 (하나뿐인 출처)", () => {
  it("기본 묶음: 어긋남과 부르면 답하기 대본. 주기 0 전의 DEFAULT와 1:1 대본이 다 들어 있다", () => {
    const d = defaultSet(m);
    for (const n of ["A", "B", "N1", "N2", "N3", "L", "C", "P", "P2", "P3", "F1", "F2", "Q", "Q2", "D2", "S1", "S2", "S3"]) expect(d, n).toContain(n);
    for (const n of d) expect(["conflict", "answer"], n).toContain(m.refs.get(n)!.role);
    // 예전 차례가 그대로다 (새 대본이 사이에 끼어도 된다)
    const old = ["A", "B", "N1", "N2", "N3", "L", "C", "P", "P2", "P3", "F1", "F2", "Q", "Q2", "D2"];
    expect(d.filter((n) => old.includes(n))).toEqual(old);
  });

  it("역할 대본 묶음: 여섯 역할, 역할마다 꺼낼 때 다음에 참을 때. AG1~AG3은 제안이다", () => {
    const r = roleSet(m);
    for (const n of ["OG1", "OG2", "RC1", "RC2", "FB1", "FB2", "SC1", "SC2", "QM1", "QM2", "SG1", "SG2", "AG1", "AG2", "AG3"]) expect(r, n).toContain(n);
    for (const n of r) expect(seven.filter((x) => x !== "conflict"), n).toContain(m.refs.get(n)!.role);
    for (const n of ["AG1", "AG2", "AG3"]) expect(m.refs.get(n)!.role).toBe("suggest");
    const suggest = rolesTable(m).find((x) => x.kind === "suggest")!;
    expect(suggest.fire).toEqual(expect.arrayContaining(["SG1", "AG1", "AG2"]));
    expect(suggest.hold).toEqual(expect.arrayContaining(["SG2", "AG3"]));
    expect(r.indexOf("OG1")).toBeLessThan(r.indexOf("OG2"));
  });

  it("긴 판과 대조 판은 이름을 적어야만 돈다", () => {
    const all = selectNames(m, []);
    for (const n of ["AV", "WV"]) {
      expect(all, n).not.toContain(n);
      expect(["long", "control"], n).toContain(m.refs.get(n)!.role);
    }
    expect(selectNames(m, ["AV"])).toEqual(["AV"]);
  });

  it("--only: 이름, roles, default, all, role:<역할>. 안 주면 all. 겹치면 한 번만", () => {
    expect(selectNames(m, [])).toEqual([...defaultSet(m), ...roleSet(m)]);
    expect(selectNames(m, ["all"])).toEqual(selectNames(m, []));
    expect(selectNames(m, ["roles"])).toEqual(roleSet(m));
    expect(selectNames(m, ["default"])).toEqual(defaultSet(m));
    expect(selectNames(m, ["A", "roles", "OG1", "A"])).toEqual(["A", ...roleSet(m)]);
    const conflict = selectNames(m, ["role:conflict"]);
    expect(conflict).toEqual(expect.arrayContaining(["A", "C", "F1", "F2"]));
    for (const n of conflict) expect(m.refs.get(n)!.role).toBe("conflict");
    // 일곱 역할을 다 고르면 역할 대본 전부가 나온다
    const sevenSets = selectNames(m, ROLE_COLS.map((r) => `role:${r}`));
    for (const r of rolesTable(m)) for (const n of [...r.fire, ...r.hold]) expect(sevenSets, n).toContain(n);
    // 모르는 이름은 그대로 둔다 (live-eval이 "모르는 묶음"으로 알린다. roles.ts --dry가 이것에 기댄다)
    expect(selectNames(m, ["DRY"])).toEqual(["DRY"]);
    expect(m.refs.has("DRY")).toBe(false);
    expect(selectNames(m, [], "holdout")).toEqual([]);
  });

  it("scripts/measure/roles.ts의 ROLES와 ROLE_SETS가 목록과 같다", async () => {
    const { ROLES, ROLE_SETS } = await import("../../scripts/measure/roles");
    expect(ROLES.map((r) => r.kind)).toEqual([...ROLE_COLS]);
    expect(ROLES.map((r) => ({ kind: r.kind, fire: r.fire, hold: r.hold }))).toEqual(rolesTable(m));
    expect(ROLES.map((r) => r.name)).toEqual(["어긋남 짚기", "역할 빈칸", "리서치 카드", "피드백", "갈등 구조 제안", "조용한 멤버", "제안과 추천"]);
    expect(ROLE_SETS).toEqual(roleSet(m));
  });

  it("scripts/live-eval.ts와 roles.ts에 이름 → 파일 표가 따로 남아 있지 않다", () => {
    const evalSrc = fs.readFileSync(path.join(codeRoot(), "scripts", "live-eval.ts"), "utf8");
    expect(evalSrc).toContain("loadManifest");
    expect(evalSrc).not.toMatch(/tests\/live\/scenarios\/[A-Z]/);
    expect(evalSrc).not.toMatch(/const (SETS|DEFAULT|ROLE_SETS)\b/);
    const rolesSrc = fs.readFileSync(path.join(codeRoot(), "scripts", "measure", "roles.ts"), "utf8");
    expect(rolesSrc).not.toMatch(/fire: \["/);
  });
});

describe("더한 목록 (--manifest, 홀드아웃)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "meety-manifest-"));
  const write = (name: string, body: unknown) => {
    const f = path.join(dir, name);
    fs.writeFileSync(f, JSON.stringify(body));
    return f;
  };
  const entry = (file: string, role = "owner_gap", polarity = "fire") => ({ file, role, polarity, split: "holdout", status: "ok", author: "agent", addedCycle: 0 });

  it("파일 경로는 그 목록이 있는 폴더 기준이고, --split holdout으로 고른다", () => {
    const f = write("manifest.json", { schema: MANIFEST_SCHEMA, scenarios: { OG91: entry("scenarios/OG91-x.md"), OG92: entry("scenarios/OG92-y.md", "owner_gap", "hold"), CF91: entry("scenarios/CF91-z.md", "conflict") } });
    const x = loadManifest({ extra: [f] });
    expect(x.refs.get("OG91")!.path).toBe(path.join(dir, "scenarios", "OG91-x.md"));
    expect(x.refs.get("OG91")!.file).toBe("scenarios/OG91-x.md");
    expect(x.refs.get("A")!.path).toBe(path.join(codeRoot(), "docs", "agent", "scenarios", "A-meeting.md"));
    expect(selectNames(x, [], "holdout")).toEqual(["CF91", "OG91", "OG92"]);
    expect(selectNames(x, ["roles"], "holdout")).toEqual(["OG91", "OG92"]);
    expect(selectNames(x, [])).toEqual(selectNames(m, [])); // 고칠 쪽은 그대로
    expect(holdRolesOf(x.refs.get("OG92"))).toEqual(["owner_gap"]);
    expect(x.warnings).toEqual([]);
  });

  // 문 실행기는 "--only <그 목록의 이름들> --manifest <그 목록>"으로 부른다 (--split 없이). 이름이 겹칠 때 저장소 대본이 대신 돌면 홀드아웃을 잰 것이 아니다
  it("이름이 저장소 목록과 겹치면 더한 목록의 대본이 그 이름을 갖고, 저장소 것은 <이름>@dev로 부른다", () => {
    const f = write("clash.json", { schema: MANIFEST_SCHEMA, scenarios: { OG1: entry("scenarios/OG1-other.md"), OG93: entry("scenarios/OG93.md") } });
    const x = loadManifest({ extra: [f] });
    expect(x.refs.get("OG1")!.split).toBe("holdout");
    expect(x.refs.get("OG1")!.path).toBe(path.join(dir, "scenarios", "OG1-other.md"));
    expect(x.refs.get("OG1")!.name).toBe("OG1");
    expect(x.refs.get("OG1@dev")!.path).toBe(path.join(codeRoot(), "tests", "live", "scenarios", "OG1-owner-gap.md"));
    expect(x.refs.get("OG1@dev")!.name).toBe("OG1@dev");
    expect(x.warnings).toHaveLength(1);
    // 이름으로 고르면 더한 목록의 것
    expect(selectNames(x, ["OG1", "OG93"]).map((n) => x.refs.get(n)!.split)).toEqual(["holdout", "holdout"]);
    expect(selectNames(x, [], "holdout")).toEqual(["OG1", "OG93"]);
    // 고칠 쪽 묶음은 그대로 고칠 쪽 대본만 고른다 (이름만 @dev가 붙는다)
    const dev = selectNames(x, ["roles"]);
    expect(dev).toContain("OG1@dev");
    expect(dev).not.toContain("OG1");
    for (const n of dev) expect(x.refs.get(n)!.split, n).toBe("dev");
    expect(dev).toHaveLength(selectNames(m, ["roles"]).length);
  });

  it("저장소 목록 자신을 --manifest로 다시 줘도 그대로다 (문 실행기의 고칠 쪽 판이 그렇게 부른다)", () => {
    const x = loadManifest({ extra: [path.join(codeRoot(), MANIFEST_FILE)] });
    expect(x.warnings).toEqual([]);
    expect([...x.refs.keys()]).toEqual([...m.refs.keys()]);
    expect(selectNames(x, [])).toEqual(selectNames(m, []));
  });

  it("대본마다 어느 목록에서 왔는지와 그 목록에 적힌 이름을 안다", () => {
    const f = write("src.json", { schema: MANIFEST_SCHEMA, scenarios: { AV: entry("scenarios/AV-holdout.md", "suggest") } });
    const x = loadManifest({ extra: [f] });
    expect(x.base).toBe(path.join(codeRoot(), MANIFEST_FILE));
    expect(x.refs.get("A")).toMatchObject({ manifest: x.base, key: "A" });
    expect(x.refs.get("AV")).toMatchObject({ manifest: f, key: "AV", role: "suggest" });
    expect(x.refs.get("AV@dev")).toMatchObject({ manifest: x.base, key: "AV", role: "long" });
  });

  it("결과에 적는 쪽(opts.split): --split을 안 줘도 고른 대본이 모두 홀드아웃이면 holdout이다", () => {
    const f = write("split.json", { schema: MANIFEST_SCHEMA, scenarios: { OG94: entry("scenarios/OG94.md") } });
    const x = loadManifest({ extra: [f] });
    const pick = (names: string[]) => names.map((n) => x.refs.get(n)!);
    expect(splitOf(pick(["OG94"]), undefined)).toBe("holdout");
    expect(splitOf(pick(["OG1", "OG2"]), undefined)).toBe("dev");
    expect(splitOf(pick(["OG1", "OG94"]), undefined)).toBe("mixed");
    expect(splitOf(pick(["OG1", "OG94"]), "holdout")).toBe("mixed"); // 적어 준 쪽과 실제가 다르면 실제를 적는다
    expect(splitOf([], undefined)).toBe("dev");
    expect(splitOf([], "holdout")).toBe("holdout");
  });

  it("고칠 쪽이 아닌 대본이 든 판의 보고서는 결과 폴더(tests/live/results)에 쓰지 않는다 (대본 글이 통째로 들어간다)", () => {
    const f = write("report.json", { schema: MANIFEST_SCHEMA, scenarios: { OG95: entry("scenarios/OG95.md") } });
    const x = loadManifest({ extra: [f] });
    const pick = (names: string[]) => names.map((n) => x.refs.get(n)!);
    const cwd = path.join(os.tmpdir(), "somewhere");
    expect(reportDir(pick(["OG1", "A"]), cwd, "")).toBe(path.join(cwd, "tests", "live", "results"));
    expect(reportDir(pick(["OG1", "A"]), cwd, "/x/out/eval.json")).toBe(path.join(cwd, "tests", "live", "results"));
    // 홀드아웃: --json을 줬으면 그 옆, 아니면 그 목록 폴더의 results
    expect(reportDir(pick(["OG95"]), cwd, "/x/holdout/results/gate.json")).toBe("/x/holdout/results");
    expect(reportDir(pick(["OG95"]), cwd, "")).toBe(path.join(dir, "results"));
    expect(reportDir(pick(["OG1", "OG95"]), cwd, "")).toBe(path.join(dir, "results"));
  });

  it("목록에 든 대본에는 못 읽은 기대 줄이 없다", () => {
    for (const r of refs.filter((x) => x.file.endsWith(".md") && x.role !== "long")) expect(lintScenario(fs.readFileSync(r.path, "utf8")), r.name).toEqual([]);
  });

  it("계약과 다른 목록은 무엇이 틀렸는지 알리고 멈춘다", () => {
    expect(() => readManifestFile(write("bad1.json", { schema: "x", scenarios: {} }))).toThrow(/schema/);
    const bad = write("bad2.json", { schema: MANIFEST_SCHEMA, scenarios: { X1: { ...entry("a.md"), role: "미정" }, X2: { ...entry("b.md"), polarity: "both" }, X3: { ...entry("c.md"), status: "skip" }, X4: { ...entry(""), split: "" } } });
    expect(() => readManifestFile(bad)).toThrow(/X1: 모르는 role.*X2: 모르는 polarity.*X3: 모르는 status.*X4: file이 없음.*X4: split이 없음/);
  });
});
