// 사건 기록을 부르는 자리 표 (참는 자리 표, target.md 3절과 9절 "참음은 까닭 코드와 함께 남는다").
// src/lib/live/brain/ 아래 소스를 훑어 기록을 부르는 자리마다 { 파일, 함수, 부르는 꼴, 역할, 코드 }를 모으고 tests/live/trail-sites.json과 견준다.
// 줄 번호는 안 적는다 (코드를 옮기기만 해서는 안 바뀌게). 같은 자리가 여럿이면 n으로 센다.
// 자리를 더하거나 빼면 이 시험이 실패한다. 표를 새로 쓰려면 UPDATE_TRAIL_SITES=1 npx vitest run tests/live/trail-sites.test.ts
// 같이 보는 것: 쓰인 코드가 모두 닫힌 목록(trail.ts)에 있는지, 일곱 역할이 모두 글자 그대로 참음 자리를 가졌는지,
// 부름 답 길(answer.ts)이 기록(trail.ts)을 바로 가져오지 않는지, 기록을 바로 쓰는 자리 앞에 스위치(TRAIL.on) 확인이 있는지.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { FIRE_FORMS, HOLD_CODES, SEVEN_ROLES, STEP_KINDS, TRAIL_ROLES } from "../../src/lib/live/trail";
import { FAIL_ROLE } from "../../src/lib/live/brain/runtime";

const BRAIN = path.join(__dirname, "../../src/lib/live/brain");
const TABLE = path.join(__dirname, "trail-sites.json");

// 부르는 꼴: 이름, 어느 파일에서만 이 이름을 기록으로 보는지, 역할(인자 번호 또는 정해진 역할), 코드 인자 번호, 무엇을 남기나
type Writes = "hold" | "fire" | "step" | "wait"; // wait: 판정이 아닌 후보의 기다림 (코드는 참음 까닭 코드 목록 안)
interface Pattern {
  name: string;
  files?: string[]; // 없으면 모든 두뇌 파일
  fns?: string[]; // 이 함수 안에서만 (흔한 이름 log 같은 것)
  role: number | string;
  code: number;
  writes: Writes;
  direct: boolean; // 기록에 바로 쓴다 (부르기 전에 TRAIL.on을 봐야 한다). 아니면 안에서 스위치를 본다
}
const PATTERNS: Pattern[] = [
  { name: "hold", role: 2, code: 3, writes: "hold", direct: true },
  { name: "holdChanged", role: 2, code: 3, writes: "hold", direct: true },
  { name: "fire", role: 2, code: 3, writes: "fire", direct: true },
  { name: "step", role: 2, code: 3, writes: "step", direct: true },
  { name: "wait", role: 2, code: 3, writes: "wait", direct: true },
  { name: "H", files: ["team-roles.ts"], role: 1, code: 2, writes: "hold", direct: true },
  { name: "HC", files: ["team-roles.ts"], role: 1, code: 2, writes: "hold", direct: true },
  { name: "conflictHold", files: ["conflict.ts"], role: "conflict", code: 1, writes: "hold", direct: true },
  { name: "planHold", files: ["proactive.ts"], role: "suggest", code: 2, writes: "hold", direct: true },
  { name: "gapHold", files: ["turns.ts"], role: "dynamic", code: 1, writes: "wait", direct: true }, // 안에서 wait를 부른다 (틈이 안 와 기다림)
  { name: "sharedHold", files: ["utterance.ts"], role: "shared", code: 2, writes: "hold", direct: true },
  { name: "webHold", files: ["web.ts"], role: "research", code: 3, writes: "hold", direct: true },
  { name: "planLookupHold", files: ["web.ts"], role: "research", code: 2, writes: "hold", direct: true },
  { name: "lookupHold", files: ["lookup.ts"], role: "research", code: 3, writes: "hold", direct: true },
  // 안에서 스위치를 보는 것: 코드 인자를 줄 때만 기록 자리다
  { name: "log", files: ["proactive.ts"], fns: ["plan"], role: "suggest", code: 3, writes: "hold", direct: false },
  { name: "log", files: ["team-roles.ts"], fns: ["onRoleCandidates"], role: "dynamic", code: 1, writes: "hold", direct: false },
  { name: "drop", role: "conflict", code: 3, writes: "hold", direct: false },
  { name: "cancel", role: "dynamic", code: 4, writes: "hold", direct: false },
  { name: "raise", role: "dynamic", code: 2, writes: "fire", direct: false }, // 손 들기 나섬. 코드는 소리 대신 손으로 내린 까닭
];
// 기록에 바로 쓰는 도우미의 정의 (그 안의 hold·fire는 부르는 쪽이 이미 스위치를 봤다)
const HELPERS = new Set(["H", "HC", "conflictHold", "planHold", "gapHold", "sharedHold", "webHold", "planLookupHold", "lookupHold", "log"]);
// 스위치를 한 다리 건너 보는 자리. 조건 값이 TRAIL.on에서 나온다 (runtime.ts fail: role = TRAIL.on && ...)
// 자리를 더할 때는 그 값이 정말 TRAIL.on에서 나오는지 눈으로 보고 적는다
const INDIRECT = new Set(["runtime.ts:fail:hold"]);

interface Site {
  file: string;
  function: string;
  call: string;
  role: string;
  code: string;
  n: number;
}

// 여는 괄호 바로 뒤부터 짝이 맞는 닫는 괄호까지의 인자를 맨 위 쉼표로 나눈다 (문자열·템플릿 글·괄호 깊이를 센다)
function splitArgs(src: string, from: number): string[] | null {
  const args: string[] = [];
  let depth = 0;
  let cur = "";
  for (let i = from; i < src.length; i++) {
    const ch = src[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      let j = i + 1;
      let tpl = 0;
      for (; j < src.length; j++) {
        if (src[j] === "\\") {
          j++;
          continue;
        }
        if (ch === "`" && src[j] === "$" && src[j + 1] === "{") tpl++;
        else if (ch === "`" && tpl && src[j] === "}") tpl--;
        else if (src[j] === ch && !tpl) break;
      }
      cur += src.slice(i, j + 1);
      i = j;
      continue;
    }
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    if (ch === ")" || ch === "]" || ch === "}") {
      if (depth === 0) {
        if (cur.trim()) args.push(cur.trim());
        return args;
      }
      depth--;
    }
    if (ch === "," && depth === 0) {
      args.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  return null;
}

// 인자 식에서 "결과 자리"의 문자열만 뽑는다: 식 전체가 문자열이거나, 삼항의 ? 또는 : 뒤에 오는 문자열.
// 견주는 데 쓰인 문자열(=== "off", chan(m, "structure"))은 뺀다. 하나도 없으면 dynamic
function resultLiterals(expr: string): string[] {
  const out: string[] = [];
  for (const mt of expr.matchAll(/"([^"\\]*)"/g)) {
    const before = expr.slice(0, mt.index).trimEnd();
    const after = expr.slice(mt.index! + mt[0].length).trimStart();
    const okBefore = before === "" || /[?:(]$/.test(before);
    const okAfter = after === "" || /^[:)]/.test(after);
    if (okBefore && okAfter) out.push(mt[1]);
  }
  return [...new Set(out)].sort();
}

// 맨 위(들여쓰기 없는) 함수 선언의 시작 위치와 이름
function topFunctions(src: string): { at: number; name: string }[] {
  const out: { at: number; name: string }[] = [];
  for (const mt of src.matchAll(/^(?:export\s+)?(?:async\s+)?function\s+(\w+)|^(?:export\s+)?const\s+(\w+)\s*=/gm)) out.push({ at: mt.index!, name: mt[1] ?? mt[2] });
  return out;
}

// 스위치 확인 (어림 검사): 부름이 든 문장 머리나, 감싼 블록의 머리에 TRAIL.on이 있어야 한다.
// 뒤로 걸으며 괄호 깊이를 센다. 깊이 0에서 ; { } 를 만나면 문장 머리가 끝난다.
// 짝 없는 { 를 만나면 그 블록의 머리(앞 문장 끝부터 { 까지)를 본다. 함수 머리에 닿으면 멈춘다.
function guarded(src: string, at: number): boolean {
  const head = (end: number): { text: string; start: number } => {
    let depth = 0;
    let i = end - 1;
    for (; i >= 0; i--) {
      const ch = src[i];
      if (ch === ")" || ch === "]") depth++;
      else if (ch === "(" || ch === "[") depth--;
      else if (depth <= 0 && (ch === ";" || ch === "{" || ch === "}")) break;
    }
    return { text: src.slice(i + 1, end), start: i };
  };
  let cur = head(at);
  if (cur.text.includes("TRAIL.on")) return true;
  // 감싼 블록을 차례로 올라간다
  let i = cur.start;
  let depth = 0;
  for (; i >= 0; i--) {
    const ch = src[i];
    if (ch === "}") depth++;
    else if (ch === "{") {
      if (depth > 0) { depth--; continue; }
      cur = head(i);
      if (cur.text.includes("TRAIL.on")) return true;
      if (/\bfunction\b|=>\s*$/.test(cur.text)) return false;
    }
  }
  return false;
}

function scanSites(): { sites: Site[]; unguarded: string[] } {
  const rows = new Map<string, Site>();
  const unguarded: string[] = [];
  const files = fs.readdirSync(BRAIN).filter((f) => f.endsWith(".ts")).sort();
  for (const file of files) {
    const src = fs.readFileSync(path.join(BRAIN, file), "utf8");
    const fns = topFunctions(src);
    const fnAt = (at: number) => [...fns].reverse().find((f) => f.at <= at)?.name ?? "(모듈)";
    const add = (site: Omit<Site, "n">) => {
      const key = [site.file, site.function, site.call, site.role, site.code].join("|");
      const row = rows.get(key);
      if (row) row.n++;
      else rows.set(key, { ...site, n: 1 });
    };
    for (const p of PATTERNS) {
      if (p.files && !p.files.includes(file)) continue;
      for (const mt of src.matchAll(new RegExp(String.raw`(?<![\w.$])${p.name}\(`, "g"))) {
        const at = mt.index!;
        if (/function\s+$/.test(src.slice(Math.max(0, at - 20), at))) continue; // 정의
        const fn = fnAt(at);
        if (p.fns && !p.fns.includes(fn)) continue;
        const args = splitArgs(src, at + mt[0].length);
        if (!args || args.length <= p.code) continue; // 코드 인자가 없는 부름은 기록 자리가 아니다
        const role = typeof p.role === "number" ? resultLiterals(args[p.role]).join("|") || "dynamic" : p.role;
        const code = resultLiterals(args[p.code]).join("|") || "dynamic";
        add({ file, function: fn, call: p.name, role, code });
        if (p.direct && !HELPERS.has(fn) && !guarded(src, at) && !INDIRECT.has(`${file}:${fn}:${p.name}`)) unguarded.push(`${file}:${fn}:${p.name}`);
      }
    }
    // fail(m, where, e): FAIL_ROLE에 있는 where만 판단 실패 참음으로 남는다 (runtime.ts)
    for (const mt of src.matchAll(/(?<![\w.$])fail\(m,\s*"(\w+)"/g)) {
      const role = Object.hasOwn(FAIL_ROLE, mt[1]) ? FAIL_ROLE[mt[1]] : undefined;
      if (role) add({ file, function: fnAt(mt.index!), call: `fail:${mt[1]}`, role, code: "judge_failed" });
    }
  }
  const sites = [...rows.values()].sort((a, b) => [a.file, a.function, a.call, a.role, a.code].join("|").localeCompare([b.file, b.function, b.call, b.role, b.code].join("|")));
  return { sites, unguarded };
}

const WRITES = new Map<string, Writes>([...PATTERNS.map((p) => [p.name, p.writes] as const)]);
const HOLD_SET = new Set<string>(HOLD_CODES);
const FORM_SET = new Set<string>(FIRE_FORMS);
const STEP_SET = new Set<string>(STEP_KINDS);
const ROLE_SET = new Set<string>(TRAIL_ROLES);

describe("기록 자리 표", () => {
  const { sites, unguarded } = scanSites();

  it("훑은 표가 tests/live/trail-sites.json과 같다 (자리를 더하거나 뺐으면 UPDATE_TRAIL_SITES=1로 다시 쓴다)", () => {
    if (process.env.UPDATE_TRAIL_SITES === "1") fs.writeFileSync(TABLE, `${JSON.stringify({ note: "src/lib/live/brain/ 아래 사건 기록 자리. tests/live/trail-sites.test.ts가 만든다. 손으로 고치지 않는다", sites }, null, 2)}\n`);
    const table = JSON.parse(fs.readFileSync(TABLE, "utf8")) as { sites: Site[] };
    expect(sites).toEqual(table.sites);
  });

  it("쓰인 코드는 모두 닫힌 목록 안에 있다 (참음은 까닭 코드, 나섬은 꼴, 단계는 단계 목록, 손 들기는 까닭 코드)", () => {
    expect(sites.length).toBeGreaterThan(50);
    for (const s of sites) {
      for (const r of s.role === "dynamic" ? [] : s.role.split("|")) expect(ROLE_SET, `${s.file}:${s.function} 역할 ${r}`).toContain(r);
      if (s.code === "dynamic") continue;
      const writes = s.call.startsWith("fail:") ? "hold" : WRITES.get(s.call)!;
      const set = writes === "step" ? STEP_SET : writes === "fire" && s.call === "fire" ? FORM_SET : HOLD_SET;
      for (const c of s.code.split("|")) expect(set, `${s.file}:${s.function}:${s.call} 코드 ${c}`).toContain(c);
    }
  });

  it("일곱 역할이 모두 글자 그대로 적힌 참음 자리와 나섬 자리를 가진다", () => {
    const holdRoles = new Set(sites.filter((s) => (WRITES.get(s.call) ?? "hold") === "hold").flatMap((s) => s.role.split("|")));
    for (const r of SEVEN_ROLES) expect(holdRoles, `${r} 참음 자리`).toContain(r);
    // 나섬은 대부분 c.kind로 적힌다 (speak.ts deliver, raise). 글자 그대로인 것은 카드와 사설뿐이라 그 둘과 dynamic 자리가 있는지만 본다
    const fires = sites.filter((s) => s.call === "fire");
    expect(fires.some((s) => s.role === "dynamic" && s.code === "voice")).toBe(true);
    expect(fires.some((s) => s.role === "quiet_member" && s.code === "private")).toBe(true);
    expect(fires.some((s) => s.role === "research" && s.code === "card")).toBe(true);
  });

  // 후보마다 끝 상태 하나 (target.md 6절): 소리로 나간 뒤 끊긴 후보에 참음을 또 적지 않는다.
  // 기다림(확인 전, 틈이 안 옴, 확인하는 사이 또 말함)은 판정이 아닌 wait로, 제 코드로 적는다 (wait가 후보마다 한 번만 적는다)
  it("끊김(onBarge)은 판정이 아닌 단계로만 적고, 기다림(verifyWait, gapHold, 다시 확인 뒤 말이 이어짐)은 판정이 아닌 wait", () => {
    const at = (file: string, fn: string) => sites.filter((s) => s.file === file && s.function === fn);
    expect(at("turns.ts", "onBarge").map((s) => [s.call, s.code])).toEqual([["step", "barge_in"]]);
    expect(at("turns.ts", "verifyWait").map((s) => [s.call, s.code])).toEqual([["wait", "verify_pending"]]);
    expect(at("turns.ts", "gapHold").map((s) => [s.call, s.code])).toEqual([["wait", "dynamic"]]);
    expect(at("turns.ts", "speakFront").filter((s) => s.call === "wait").map((s) => [s.role, s.code])).toEqual([["conflict", "speaking"]]);
    expect(sites.some((s) => s.code.split("|").includes("busy") && s.function === "verifyWait")).toBe(false);
    // 기다림은 turns.ts에만 있고, turns.ts에는 판정 참음(hold, holdChanged)을 바로 쓰는 자리가 없다
    expect([...new Set(sites.filter((s) => s.call === "wait" || s.call === "gapHold").map((s) => s.file))]).toEqual(["turns.ts"]);
    expect(sites.filter((s) => s.file === "turns.ts" && (s.call === "hold" || s.call === "holdChanged"))).toEqual([]);
  });

  it("기록에 바로 쓰는 자리는 모두 스위치(TRAIL.on)를 먼저 본다", () => {
    expect(unguarded).toEqual([]);
  });

  it("부름 답 길(answer.ts)은 기록(trail.ts)을 바로 가져오지 않는다", () => {
    const src = fs.readFileSync(path.join(BRAIN, "answer.ts"), "utf8");
    const imports = [...src.matchAll(/^import[^;]*?from\s+"([^"]+)"/gm)].map((x) => x[1]);
    expect(imports.length).toBeGreaterThan(3);
    expect(imports.filter((x) => /(^|\/)trail$/.test(x))).toEqual([]);
    expect(src).not.toMatch(/\bTRAIL\b|\bholdChanged\(|from\s+"[^"]*trail"/);
  });

  it("기록 함수를 바로 부르는 파일은 trail.ts에서 가져온다", () => {
    for (const file of new Set(sites.filter((s) => ["hold", "holdChanged", "fire", "step", "wait"].includes(s.call)).map((s) => s.file))) {
      const src = fs.readFileSync(path.join(BRAIN, file), "utf8");
      expect(src, file).toMatch(/from "\.\.\/trail"/);
    }
  });
});
