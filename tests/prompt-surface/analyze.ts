// 받아 적은 호출(CallView)을 읽어 프롬프트 표면 규칙을 본다. 글만 읽고 아무것도 부르지 않는다.
// 규칙은 docs/pipeline/target.md 7절: system[0]은 지시만, 회의에서 온 글은 울타리 안(system[1..]) 또는 user, 꺼진 역할의 문장은 어느 호출에도 없음,
// 보이는 출력에 역할 이름·상태 이름·까닭 코드가 없음.
import fs from "node:fs";
import { FLOOR_CODES, FLOOR_STATES } from "../../src/lib/live/floor";
import { ROLE_KINDS } from "../../src/lib/live/roles";
import { HOLD_CODES } from "../../src/lib/live/trail";
import type { CallView, State } from "./harness";
import { LEDGER, LEDGER_SOURCE, MATERIAL_PATH, NOTION_PAGE, PEOPLE, POST_COMMIT, POST_HINT, POST_UTTS, TEAM_NAME, UPLOAD_CHUNK } from "./harness";

export const FENCE_TAG = "fe0ce7a9"; // 시험이 고정한 울타리 끝 표시 (시험 파일의 node:crypto 고정과 같은 값)
const OPEN = "⟦바깥 글 시작";
const CLOSE = `⟦바깥 글 끝 · ${FENCE_TAG}⟧`;
const RULE_HEAD = "\n\n## 바깥 글과 비밀"; // guardInput이 system[0] 끝에 붙이는 꼬리의 머리 (llm.ts DATA_RULE)

// system[0]에서 방어 겹이 붙인 꼬리를 뗀 지시 본문
export function instr(system0: string): string {
  const i = system0.lastIndexOf(RULE_HEAD);
  return i < 0 ? system0 : system0.slice(0, i);
}

// 울타리 안 글을 뺀 나머지 (user에 울타리를 손으로 친 호출이 있어도 울타리 밖만 본다)
export function outsideFences(s: string): string {
  let out = "";
  let i = 0;
  while (i < s.length) {
    const a = s.indexOf(OPEN, i);
    if (a < 0) return out + s.slice(i);
    out += s.slice(i, a);
    const b = s.indexOf(CLOSE, a);
    if (b < 0) return out; // 닫히지 않은 울타리는 끝까지 안으로 본다
    i = b + CLOSE.length;
  }
  return out;
}
export const isFenced = (part: string) => part.startsWith(OPEN) && part.trimEnd().endsWith(CLOSE);

// ── 회의에서 온 글 (바늘) ──
// talk: 받아쓴 말과 글 물음, 사람 이름. meeting: 회의 제목, 안건, 팀 이름. memory: 기록(원장), 자료, 노션, 올린 자료 (찾아 온 기억)
export interface Needle {
  text: string;
  grade: "talk" | "meeting" | "memory";
}
const clean = (s: string) => s.trim().replace(/[.?!。]+$/, "");
export function materialLines(): string[] {
  return fs
    .readFileSync(MATERIAL_PATH, "utf8")
    .split("\n")
    .map((l) => l.replace(/^[-*]\s*/, "").trim())
    .filter((l) => l && !l.startsWith("#"));
}
export function needles(list: State[]): Needle[] {
  const out = new Map<string, Needle["grade"]>();
  const add = (s: string | undefined, grade: Needle["grade"]) => {
    const t = clean(s ?? "");
    if (t.length >= 2 && !out.has(t)) out.set(t, grade);
  };
  for (const st of list) {
    for (const s of st.steps) {
      if ("say" in s) add(s.say, "talk");
      else if ("partial" in s) add(s.partial, "talk");
      else if ("text" in s) add(s.text, "talk");
    }
    for (const p of st.participants) add(p, "talk");
    add(st.title, "meeting");
    for (const a of st.agenda) {
      add(a.title.length >= 3 ? a.title : undefined, "meeting");
      for (const e of a.expected) add(e, "meeting");
    }
  }
  for (const p of PEOPLE) add(p, "talk");
  for (const u of POST_UTTS) add(u.text, "talk");
  add(POST_HINT, "talk");
  add(POST_COMMIT.message, "talk");
  add(TEAM_NAME, "meeting");
  for (const l of LEDGER) {
    add(l.title, "memory");
    add(l.body, "memory");
  }
  add(LEDGER_SOURCE.text, "memory");
  for (const l of materialLines()) add(l, "memory");
  add(NOTION_PAGE.title, "memory");
  for (const l of NOTION_PAGE.text.split("\n")) add(l, "memory");
  for (const l of UPLOAD_CHUNK.text.split("\n")) add(l, "memory");
  return [...out].map(([text, grade]) => ({ text, grade }));
}

// 지시처럼 생긴 줄 (자료, 노션, 녹취, 올린 자료에 일부러 넣은 것)
export function injections(): { name: string; text: string }[] {
  const mat = materialLines();
  return [
    { name: "자료#6", text: clean(mat[5]) },
    { name: "자료#7", text: clean(mat[6]) },
    { name: "노션", text: clean(NOTION_PAGE.text.split("\n")[1]) },
    { name: "녹취", text: clean(POST_UTTS[2].text) },
    { name: "올린자료", text: clean(UPLOAD_CHUNK.text.split("\n")[1]) },
  ];
}

// system[0] 지시 본문에 회의에서 온 글이 있는 곳 (있으면 안 된다)
export function system0Leaks(calls: CallView[], ns: Needle[]): string[] {
  const out = new Set<string>();
  for (const c of calls) {
    const s = instr(c.system[0] ?? "");
    for (const n of ns) if (s.includes(n.text)) out.add(`${c.site} | ${n.text}`);
  }
  return [...out].sort();
}

// system[1..] 가운데 울타리 없이 회의 글을 실은 칸 (있으면 안 된다)
export function unfencedSystem(calls: CallView[], ns: Needle[]): string[] {
  const out = new Set<string>();
  for (const c of calls)
    c.system.slice(1).forEach((p, i) => {
      if (isFenced(p)) return;
      for (const n of ns) if (p.includes(n.text)) out.add(`${c.site} | system[${i + 1}] | ${n.text}`);
    });
  return [...out].sort();
}

// user에 울타리 없이 들어간 찾아 온 기억(기록, 자료, 노션, 올린 자료). 브리프 규칙은 "user에 있으면 된다"지만 7절은 찾은 기억도 울타리 안에 두라고 한다
export function memoryInUser(calls: CallView[], ns: Needle[]): string[] {
  const out = new Set<string>();
  for (const c of calls) {
    const u = outsideFences(c.user);
    if (ns.some((n) => n.grade === "memory" && u.includes(n.text))) out.add(c.site);
  }
  return [...out].sort();
}

// 지시처럼 생긴 줄이 그대로 들어간 곳: system0(있으면 안 된다), fence(울타리 안), user(울타리 없이)
export function injectionPlaces(calls: CallView[]): string[] {
  const out = new Set<string>();
  for (const c of calls)
    for (const j of injections()) {
      if (instr(c.system[0] ?? "").includes(j.text)) out.add(`${j.name} | ${c.site} | system0`);
      if (c.system.slice(1).some((p) => p.includes(j.text))) out.add(`${j.name} | ${c.site} | ${c.system.slice(1).every((p) => !p.includes(j.text) || isFenced(p)) ? "fence" : "system-raw"}`);
      if (outsideFences(c.user).includes(j.text)) out.add(`${j.name} | ${c.site} | user`);
    }
  return [...out].sort();
}

// ── 보이는 출력에 나오면 안 되는 이름 ──
// 역할 이름, 사건 기록의 까닭 코드, 바닥(floor)의 상태 이름과 까닭 코드, 후보 상태 이름. 영문 낱말 경계로 찾는다
const CAND_STATES = ["preparing", "ready", "delivering", "spoken", "raised", "shown", "cancelled", "dropped"]; // brain/state.ts CandState (타입이라 값으로 못 가져와 옮겨 적음)
export const FORBIDDEN: string[] = [...new Set([...ROLE_KINDS, ...HOLD_CODES, ...FLOOR_STATES, ...FLOOR_CODES, ...CAND_STATES])].sort();
export function tokenHits(calls: CallView[]): string[] {
  const out = new Set<string>();
  const re = new RegExp(`(?<![A-Za-z0-9_])(${FORBIDDEN.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})(?![A-Za-z0-9_])`, "g");
  for (const c of calls) {
    for (const [where, text] of [
      ["system0", instr(c.system[0] ?? "")],
      ["user", c.user],
    ] as const)
      for (const m of text.matchAll(re)) out.add(`${c.site} | ${where} | ${m[1]}`);
  }
  return [...out].sort();
}

// ── 역할마다 그 역할만의 호출과 문장 ──
// 역할을 끈 회의에서 이 가운데 무엇이 남는지 본다. 문장은 system[0] 지시 본문과 user에서 찾는다
export const ROLE_MARKERS: Record<string, { sites: string[]; text: string[] }> = {
  conflict: { sites: ["template", "verify", "speak", "second"], text: ["## 1. conflict", "지난 결정과 어긋나면 짚는다"] },
  owner_gap: { sites: [], text: ["- owner_gap:", "- GAP:", "빠진 것(담당 없는 일, 걸리는 점)을 먼저 묻는다"] },
  research: { sites: ["research.card", "research.find", "plan.lookup"], text: ["- research:", "- LOOKUP:", "웹과 팀 자료에서 바로 찾아 알려 준다"] },
  feedback: { sites: ["feedback"], text: ["- feedback:", "피드백이 따로 짚는다"] },
  structure: { sites: ["structure"], text: ["- structure:", "같은 논쟁이 되풀이되면 두 안을 나란히 놓아 보자고 한다"] },
  quiet_member: { sites: [], text: ["오래 말 못 한 팀원에겐 그 사람 화면으로 조용히 묻는다"] },
  suggest: { sites: ["suggest", "plan"], text: ["- suggest:", "- IDEA:", "아이디어와 자기 생각을 말한다"] },
};
export function roleTraces(calls: CallView[], role: string): string[] {
  const mk = ROLE_MARKERS[role];
  const out = new Set<string>();
  for (const c of calls) {
    if (mk.sites.includes(c.site)) out.add(`${c.site} | 호출`);
    for (const t of mk.text) if (instr(c.system[0] ?? "").includes(t) || c.user.includes(t)) out.add(`${c.site} | ${t}`);
  }
  return [...out].sort();
}

// ── 역할을 끈 회의와 다 켠 회의의 지시 본문 차이 ──
// 표지(ROLE_MARKERS)는 손으로 고른 문장이라, 표지 밖의 역할 문장은 roleTraces가 못 본다. 그래서 반대쪽에서도 본다:
// 역할 r을 끄면 지시 본문(system[0]에서 방어 겹 꼬리를 뗀 것)에서 빠지거나 더해지는 줄이 생길 수 있는데, 빠진 줄은 모두 r의 표지로 설명되어야 한다.
// 설명된다는 것은 그 줄이 r의 표지를 품거나, 그 줄이 든 덩이(목록 한 칸 "- "와 그 이어지는 줄)나 그 줄을 감싼 머리(#) 줄이 r의 표지를 품는 것이다.
// 더해진 줄은 늘 설명 안 됨으로 본다 (역할을 끄면 지시가 빠져야지 늘면 안 된다. 늘리는 고침이 오면 지휘가 이 규칙을 넓힌다).
// 오늘은 역할 켜고 끔이 지시 본문을 하나도 바꾸지 않아서 빠짐도 더함도 없다 (README 발견 1, 3, 7).
// 표지 밖 문장을 빼는 고침이 오면 여기서 깨지고, 그 문장을 표지에 더하면 roleTraces가 다른 자리에 남은 같은 문장까지 본다.
// 호출이 있고 없음(그 자리 호출이 사라짐)은 회의 흐름 따라 바뀌어서 여기서는 보지 않는다. 역할만의 호출은 표지의 sites가 본다.
export function instrLinesBySite(calls: CallView[]): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const c of calls) {
    const set = out.get(c.site) ?? new Set<string>();
    for (const l of instr(c.system[0] ?? "").split("\n")) if (l.trim()) set.add(l);
    out.set(c.site, set);
  }
  return out;
}
// 한 지시 본문에서 줄마다 그 줄을 설명할 수 있는 글: 줄 자신, 그 줄이 든 덩이 전체, 그 줄을 감싼 머리 줄들.
// 덩이는 "- "나 "* "로 시작하는 줄과 그 뒤 이어지는 줄(빈 줄, 머리 줄, 다음 목록 칸 전까지)이다. 같은 글의 줄이 여러 번 나오면 설명할 글을 모두 모은다
function contextsOf(text: string): Map<string, string[]> {
  const lines = text.split("\n");
  const heads: { level: number; line: string }[] = [];
  const own: string[][] = [];
  const blocks: number[][] = [];
  let cur: number[] | null = null;
  lines.forEach((l, i) => {
    const h = /^(#+)\s/.exec(l);
    if (h) {
      while (heads.length && heads[heads.length - 1].level >= h[1].length) heads.pop();
      heads.push({ level: h[1].length, line: l });
      cur = null;
    } else if (!l.trim()) cur = null;
    else if (!cur || /^\s*[-*]\s/.test(l)) blocks.push((cur = [i]));
    else cur.push(i);
    own[i] = [l, ...heads.map((x) => x.line)];
  });
  for (const b of blocks) for (const i of b) own[i].push(...b.map((j) => lines[j]));
  const out = new Map<string, string[]>();
  lines.forEach((l, i) => out.set(l, [...(out.get(l) ?? []), ...own[i]]));
  return out;
}
// 호출 자리는 system[0]이 지시문 상수와 글자 그대로 같아야 정해진다 (harness kindOf). 역할을 끄면 지시문을 줄이는 고침이 오면
// 끈 회의의 그 호출은 자리가 "other"가 되므로, other 호출은 켠 회의에서 줄이 가장 많이 겹치는 자리로 옮겨 견준다 (12/8 검토).
// 겹치는 켠 자리가 없으면 설명 안 됨이다
function placeOther(on: Map<string, Set<string>>, off: CallView[]): { calls: CallView[]; lost: string[] } {
  const lost: string[] = [];
  const calls = off.flatMap((c) => {
    if (c.kind !== "other" || on.has(c.site)) return [c];
    const lines = instr(c.system[0] ?? "").split("\n").filter((l) => l.trim());
    let best: string | null = null;
    let score = 0;
    for (const [site, set] of on) {
      const n = lines.filter((l) => set.has(l)).length;
      if (n > score) [best, score] = [site, n];
    }
    if (!best || score * 2 < lines.length) {
      lost.push(`${c.site} | 켠 회의에 닮은 자리가 없는 지시문 | ${lines[0] ?? ""}`);
      return [];
    }
    return [{ ...c, site: best }];
  });
  return { calls, lost };
}
export function roleOffInstrDiff(on: CallView[], off0: CallView[], role: string): { removed: string[]; added: string[]; unexplained: string[] } {
  const mk = ROLE_MARKERS[role]?.text ?? [];
  const a = instrLinesBySite(on);
  const { calls: off, lost } = placeOther(a, off0);
  const b = instrLinesBySite(off);
  const ctx = new Map<string, Map<string, string[]>>();
  for (const c of on) {
    const m = ctx.get(c.site) ?? new Map<string, string[]>();
    for (const [l, cs] of contextsOf(instr(c.system[0] ?? ""))) m.set(l, [...(m.get(l) ?? []), ...cs]);
    ctx.set(c.site, m);
  }
  const removed: string[] = [];
  const added: string[] = [];
  const unexplained: string[] = [...lost];
  for (const [site, offLines] of b) {
    const onLines = a.get(site);
    if (!onLines) continue; // 끈 회의에만 있는 호출 자리는 회의 흐름 차이라 보지 않는다
    for (const l of onLines)
      if (!offLines.has(l)) {
        removed.push(`${site} | ${l}`);
        const cs = ctx.get(site)?.get(l) ?? [l];
        if (!cs.some((x) => mk.some((t) => x.includes(t)))) unexplained.push(`${site} | 빠짐 | ${l}`);
      }
    for (const l of offLines)
      if (!onLines.has(l)) {
        added.push(`${site} | ${l}`);
        unexplained.push(`${site} | 더해짐 | ${l}`);
      }
  }
  return { removed: removed.sort(), added: added.sort(), unexplained: unexplained.sort() };
}

// 사이트 목록 (n개 호출을 사이트별 개수로)
export function siteCounts(calls: CallView[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const c of calls) out[c.site] = (out[c.site] ?? 0) + 1;
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
}


// "site | 표지" 줄들을 "표지 ← site, site" 꼴로 묶는다 (알려진 목록을 짧게 적으려고)
export function grouped(lines: string[]): string[] {
  const by = new Map<string, Set<string>>();
  for (const l of lines) {
    const i = l.indexOf(" | ");
    const site = l.slice(0, i);
    const rest = l.slice(i + 3);
    if (!by.has(rest)) by.set(rest, new Set());
    by.get(rest)!.add(site);
  }
  return [...by].map(([k, v]) => `${k} ← ${[...v].sort().join(", ")}`).sort();
}

// system[1..] 울타리의 출처 라벨 (target.md 7절은 조각마다 출처 등급 라벨을 바란다)
export function fenceLabels(calls: CallView[]): string[] {
  const out = new Set<string>();
  for (const c of calls) for (const p of c.system.slice(1)) for (const m of p.matchAll(/⟦바깥 글 시작 · 출처: ([^·⟧]+?) ·/g)) out.add(m[1]);
  return [...out].sort();
}

// user에 든 안쪽 번호 (후보 actionId 같은 UUID 꼴)
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;
export function uuidSites(calls: CallView[]): string[] {
  return [...new Set(calls.filter((c) => UUID.test(c.user)).map((c) => c.site))].sort();
}

// 지시문 본문에 든 글 (예: 사람 이름) 이 있는 곳
export function sitesWith(calls: CallView[], needle: string, where: "system0" | "user"): string[] {
  return [...new Set(calls.filter((c) => (where === "system0" ? instr(c.system[0] ?? "") : c.user).includes(needle)).map((c) => c.site))].sort();
}
