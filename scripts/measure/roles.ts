// 팀원 역할 일곱 개를 재는 곳 (meety-plan.md 4절, CLAUDE.md "기준과 측정").
// 1) 역할 대본 단계: 통합 폴더의 scripts/live-eval.ts로 역할별 대본(꺼낼 때 + 참을 때)을 돌리고, 결과(JSON이 있으면 JSON, 없으면 md)를 읽어 역할 표를 만든다.
//    두뇌를 같은 프로세스에서 부르므로 서버가 필요 없다. 통합 폴더에는 쓰지 않으려고 cwd를 이 체크아웃의 tests/.tmp 아래 빈 자리로 둔다.
// 2) 멘토링 판 역할별 수: e2e-live 결과의 미티 이벤트(agent)를 역할(kind)별로 센다.
//   npx tsx scripts/measure/roles.ts --from <eval-….md|.json>     이미 있는 채점 결과로 표만 (돈 안 듦). 같은 이름의 .json이 옆에 있으면 그것을 읽는다
//   npx tsx scripts/measure/roles.ts --dry --worktree <통합 폴더>   도구만 확인: 자리 만들고 live-eval이 DB·스페이스를 찾는 데까지 (모델 안 부름)
//   npx tsx scripts/measure/roles.ts --acts <mentoring-….json>    멘토링 판 역할별 수
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { EVAL_SCHEMA, loadManifest, roleSet, rolesTable, type EvalJson, type Four } from "../live-lib";

// 역할별 대본: 꺼낼 때(fire)와 참을 때(hold). 대본 목록(tests/live/manifest.json)에서 만든다. 대본을 더하면 그 파일에만 적는다.
// 어긋남은 측정 판(run.ts)에서는 시나리오 A로 잰다 (e2e-live). 어긋남 대본(A, N1~N3, C, F1, F2 등)을 live-eval로 돌린 결과가 있으면 그것도 표에 나온다
const ROLE_NAMES: Record<string, string> = { conflict: "어긋남 짚기", owner_gap: "역할 빈칸", research: "리서치 카드", feedback: "피드백", structure: "갈등 구조 제안", quiet_member: "조용한 멤버", suggest: "제안과 추천" };
const MANIFEST = loadManifest();
export const ROLES: { kind: string; name: string; fire: string[]; hold: string[] }[] = rolesTable(MANIFEST).map((r) => ({ kind: r.kind, name: ROLE_NAMES[r.kind], fire: r.fire, hold: r.hold }));
// 역할 대본 단계가 돌리는 것: 어긋남 말고 여섯 역할의 대본 (live-eval --only roles와 같다)
export const ROLE_SETS = roleSet(MANIFEST);
// 한 번 돌리는 값 어림: 10/30~11/9 live-eval 결과의 같은 대본 비용 합 (OG~SG2 $0.135 + AG1 $0.050 + AG2 $0.030 + AG3 $0.002)
export const ROLES_COST_EST = 0.22;

export type EvalScenario = { name: string; hit: number; total: number; offense: number; speaks: number; cost: number };
// four가 있으면 네 갈래로 센 결과다 (JSON이나 새 md). 없으면 옛 md: quiet는 기대 없는 줄 수, extra는 그 역할로 더 나온 것
export type EvalRate = { role: string; expected: number; missed: number; quiet: number; extra: number; four?: Four; status?: "measured" | "not_measured"; why?: string };
export type Eval = { cost: number | null; scenarios: EvalScenario[]; rates: EvalRate[] };

// eval:live --json 결과(meety.eval.v1)에서. 안 돌린 대본은 scenarios에 넣지 않는다 (표에 "빠짐"으로 나온다)
export function evalFromJson(j: EvalJson): Eval {
  const scenarios = j.scenarios
    .filter((s) => s.runs.length)
    .map((s) => {
      const rows = s.runs.flatMap((r) => r.rows);
      const strays = s.runs.flatMap((r) => r.strays);
      const fire = rows.filter((r) => r.slot === "expect");
      const isSpeak = (x: { type: string; kind: string | null }) => x.type === "speak" && x.kind === "conflict";
      return {
        name: s.name,
        hit: fire.filter((r) => r.ok).length,
        total: fire.length,
        offense: strays.filter((x) => x.offense).length + rows.filter((r) => r.slot === "hold" && !r.ok).length,
        speaks: fire.filter((r) => r.got !== null && isSpeak(r)).length + strays.filter(isSpeak).length,
        cost: s.runs.reduce((a, r) => a + r.usd, 0),
      };
    });
  const rates = Object.entries(j.roles).map(([role, v]) => ({
    role,
    expected: v.fire.hit + v.fire.miss,
    missed: v.fire.miss,
    quiet: v.hold.correct + v.hold.false,
    extra: v.hold.false + v.stray,
    four: { hit: v.fire.hit, miss: v.fire.miss, correct: v.hold.correct, false: v.hold.false, stray: v.stray },
    status: v.status,
    ...(v.why ? { why: v.why } : {}),
  }));
  return { cost: j.totals.usd, scenarios, rates };
}

// live-eval 결과 읽기. JSON(meety.eval.v1)이면 JSON을 읽고, 아니면 md의 "## 결과" 표(묶음마다)와 역할 표(역할마다)를 읽는다.
// 역할 표는 새 꼴(네 갈래)과 옛 꼴(놓침률, 헛끼어듦률) 둘 다 읽는다. 여러 회차면 " · "로 이어진 값을 더한다
export function parseEval(md: string): Eval {
  if (md.trimStart().startsWith("{")) {
    const j = JSON.parse(md) as EvalJson;
    if (j.schema !== EVAL_SCHEMA) throw new Error(`모르는 채점 결과 꼴: ${String(j.schema)}`);
    return evalFromJson(j);
  }
  const sum = (cell: string) => cell.split("·").reduce((a, x) => a + Number(x.trim()), 0);
  const scenarios: EvalScenario[] = [];
  const rates: EvalRate[] = [];
  for (const line of md.split("\n")) {
    const c = line.split("|").slice(1, -1).map((x) => x.trim());
    if (c.length === 7 && /^[A-Z][A-Z0-9]*(@\w+)?$/.test(c[0]) && /\d+\/\d+/.test(c[2])) {
      const hits = c[2].split("·").map((x) => x.trim().split("/").map(Number));
      scenarios.push({ name: c[0], hit: hits.reduce((a, h) => a + h[0], 0), total: hits.reduce((a, h) => a + h[1], 0), offense: sum(c[3]), speaks: sum(c[4]), cost: Number(c[6].replace("$", "")) });
    }
    const r = /^\| (\w+) \| (\d+) \| (\d+) → [^|]* \| (\d+) \| (\d+) → [^|]* \|$/.exec(line);
    if (r) rates.push({ role: r[1], expected: Number(r[2]), missed: Number(r[3]), quiet: Number(r[4]), extra: Number(r[5]) });
    // 새 꼴 (scripts/live-lib.ts fourTable): 역할 | 꺼낼 때 칸 | 맞게 나섬 | 놓침 | 참을 때 칸 | 바르게 참음 | 헛나섬 | 기대 밖 | 상태
    const f = /^\| (\w+) \| (\d+) \| (\d+) \| (\d+) \| (\d+) \| (\d+) \| (\d+) \| (\d+) \| ([^|]*) \|$/.exec(line);
    if (f && ROLE_NAMES[f[1]]) {
      const four = { hit: Number(f[3]), miss: Number(f[4]), correct: Number(f[6]), false: Number(f[7]), stray: Number(f[8]) };
      const why = /^안 쟀다 \((.*)\)$/.exec(f[9].trim())?.[1];
      rates.push({ role: f[1], expected: Number(f[2]), missed: four.miss, quiet: Number(f[5]), extra: four.false + four.stray, four, status: f[9].trim().startsWith("안 쟀다") ? "not_measured" : "measured", ...(why ? { why } : {}) });
    }
  }
  const cost = /비용 \*\*\$([\d.]+)\*\*/.exec(md);
  return { cost: cost ? Number(cost[1]) : null, scenarios, rates };
}

// 결과 파일을 읽는다. 같은 이름의 .json이 옆에 있으면 그것을 읽는다 (md 긁기보다 먼저)
export function readEval(file: string): Eval {
  const json = file.endsWith(".json") ? file : file.replace(/\.md$/, ".json");
  return parseEval(fs.readFileSync(fs.existsSync(json) ? json : file, "utf8"));
}

// slots: 네 갈래로 센 결과면 true (참을 때는 hold 칸 수), 옛 md면 없음 (참을 때는 대본 수)
export type RoleRow = { kind: string; name: string; fire: [number, number] | null; hold: [number, number] | null; extra: number | null; missing: string[]; slots?: true; why?: string };
// 역할마다: 꺼낼 때 맞힘 = 그 역할 기대 줄에서 맞힌 수 / 기대 줄 수.
// 참을 때 맞힘 = 네 갈래 결과면 hold 칸 가운데 안 나선 칸 / hold 칸, 옛 md면 참을 때 대본 가운데 오탐 0인 대본 수 / 대본 수.
// 칸이 0이면 null이고 표에는 "안 쟀다"로 나온다 (맞힌 것으로 세지 않는다)
// 대본이 하나도 없는 역할도 줄로 남는다 (안 쟀다). 12/8 전에는 그런 역할이 표에서 통째로 사라졌다
export function roleRows(ev: Eval, roles: typeof ROLES = ROLES): RoleRow[] {
  const sc = new Map(ev.scenarios.map((s) => [s.name, s]));
  return roles.map((r) => {
    const rate = ev.rates.find((x) => x.role === r.kind);
    const holds = r.hold.map((n) => sc.get(n)).filter((s): s is EvalScenario => !!s);
    const missing = [...r.fire, ...r.hold].filter((n) => !sc.has(n));
    const f = rate?.four;
    return {
      kind: r.kind,
      name: r.name,
      fire: rate && rate.expected ? [rate.expected - rate.missed, rate.expected] : null,
      hold: f ? (f.correct + f.false ? [f.correct, f.correct + f.false] : null) : holds.length ? [holds.filter((s) => s.offense === 0).length, holds.length] : null,
      extra: rate ? rate.extra : null,
      missing,
      ...(f ? { slots: true as const } : {}),
      ...(rate?.why ? { why: rate.why } : {}),
    };
  });
}

// 합은 어긋남을 뺀 여섯 역할이다 (표의 "합 (어긋남 빼고)")
export function rolesTotal(rows: RoleRow[]): { fire: [number, number]; hold: [number, number] } {
  const add = (k: "fire" | "hold") => rows.filter((r) => r.kind !== "conflict").reduce<[number, number]>((a, r) => (r[k] ? [a[0] + r[k]![0], a[1] + r[k]![1]] : a), [0, 0]);
  return { fire: add("fire"), hold: add("hold") };
}

const frac = (x: [number, number] | null) => (x ? `${x[0]}/${x[1]}` : "안 쟀다");

export function rolesMarkdown(rows: RoleRow[], opts: { aOk?: string; cost?: number | null; file?: string } = {}, roles: typeof ROLES = ROLES): string {
  const t = rolesTotal(rows);
  const slots = rows.some((r) => r.slots);
  const line = (r: RoleRow) => {
    const role = roles.find((x) => x.kind === r.kind)!;
    const all = [...role.fire, ...role.hold];
    const ran = all.filter((n) => !r.missing.includes(n));
    // 어긋남 대본은 많아서 돌린 것만 적는다 (나머지 역할은 예전처럼 전부 적고 빠진 것을 표시)
    const sets = r.kind === "conflict" ? ran.join(", ") : all.length ? `${all.join(", ")}${r.missing.length ? ` (빠짐: ${r.missing.join(", ")})` : ""}` : "대본 없음";
    return `| ${r.name} | ${frac(r.fire)} | ${frac(r.hold)} | ${r.extra ?? "–"} | ${sets} |`;
  };
  // 어긋남: 측정 판에서는 시나리오 A(e2e-live)로 잰다. 어긋남 대본을 live-eval로 돌린 결과가 있으면 그 줄도 같이 낸다
  const conflict = rows.find((r) => r.kind === "conflict" && (r.fire || r.hold));
  return [
    "| 역할 | 꺼낼 때 맞힘 | 참을 때 맞힘 (대본) | 그 역할로 더 나온 것 | 대본 |",
    "| --- | --- | --- | --- | --- |",
    `| 어긋남 짚기 | 시나리오 A ${opts.aOk ?? "안 쟀다"} | 시나리오 A에 같이 | – | A (e2e-live) |`,
    ...(conflict ? [line({ ...conflict, name: "어긋남 짚기 (대본)" })] : []),
    ...rows.filter((r) => r.kind !== "conflict").map(line),
    `| **합 (어긋남 빼고)** | ${t.fire[0]}/${t.fire[1]} | ${t.hold[0]}/${t.hold[1]} | | |`,
    "",
    slots
      ? "- 꺼낼 때 맞힘: 그 역할을 기대한 줄 가운데 맞힌 줄. 참을 때 맞힘: 참을 칸(대본의 hold 줄, 없으면 참을 때 대본 전체가 한 칸) 가운데 안 나선 칸. 더 나온 것: 참을 칸에서 나선 것과 기대 밖에서 나선 것."
      : "- 꺼낼 때 맞힘: 그 역할을 기대한 줄 가운데 맞힌 줄. 참을 때 맞힘: 참아야 하는 대본 가운데 오탐이 없던 대본.",
    "- 자료: 5조 스페이스에 묶인 장면 자료(meety-plan, pivot 결정, 제출 안내). RC1, RC2, SG1, SG2는 대본의 docIds(meety-plan)로 고른다.",
    ...(opts.cost != null ? [`- 역할 대본 비용 $${opts.cost.toFixed(4)}${opts.file ? ` · 자세히: ${opts.file}` : ""}`] : []),
    "",
  ].join("\n");
}

// ── 멘토링 판 역할별 수 ──────────────────────────────────
type AgentEv = { at?: number; ev: { type: string; kind?: string; actionId?: string; canvas?: { title?: string } } };
// 역할: 이벤트의 kind, 없으면 같은 actionId의 앞 이벤트 kind. 역할 없이 뜬 먼저 꺼내기 카드(show, 제목 "미티의 제안")는 제안으로 본다 (11/10 c3 판)
const roleOf = (ev: AgentEv["ev"], kindOf: Map<string, string>) => ev.kind ?? (ev.actionId ? kindOf.get(ev.actionId) : undefined) ?? (ev.type === "show" && /제안/.test(ev.canvas?.title ?? "") ? "suggest" : "?");
export type Acts = { kind: string; speak: number; hand: number; priv: number; card: number; queued: number };
export type ActsAll = { rows: Acts[]; changeCards: number; think: Record<string, number>; other: Record<string, number> };
// 먼저 꺼낸 말 = speak, 손 들기 = hand_raise, 사설 = private, 카드 = show(같은 actionId의 역할로), 대기 = queued.
// 부르면 답하기(answer, ack)는 역할이 아니라 빼고 other에 센다. 바뀐 것 카드(change_card)와 생각 카드(think)는 역할이 없어 따로
export function roleActs(agent: AgentEv[]): ActsAll {
  const kindOf = new Map<string, string>();
  for (const a of agent) if (a.ev.actionId && a.ev.kind) kindOf.set(a.ev.actionId, a.ev.kind);
  const rows = new Map(ROLES.map((r) => [r.kind, { kind: r.kind, speak: 0, hand: 0, priv: 0, card: 0, queued: 0 }]));
  const other: Record<string, number> = {};
  const think: Record<string, number> = {};
  let changeCards = 0;
  const col: Record<string, keyof Omit<Acts, "kind">> = { speak: "speak", hand_raise: "hand", private: "priv", show: "card", queued: "queued" };
  for (const { ev } of agent) {
    if (ev.type === "change_card") changeCards++;
    else if (ev.type === "think") think[ev.kind ?? "?"] = (think[ev.kind ?? "?"] ?? 0) + 1;
    else if (col[ev.type]) {
      const kind = roleOf(ev, kindOf);
      const r = rows.get(kind);
      if (r) r[col[ev.type]]++;
      else other[`${ev.type} ${kind}`] = (other[`${ev.type} ${kind}`] ?? 0) + 1;
    }
  }
  return { rows: [...rows.values()], changeCards, think, other };
}

export function actsMarkdown(a: ActsAll): string {
  const name = (k: string) => ROLES.find((r) => r.kind === k)?.name ?? k;
  const kv = (o: Record<string, number>) => Object.entries(o).map(([k, v]) => `${k} ${v}`).join(", ") || "없음";
  return [
    "| 역할 | 먼저 꺼낸 말 | 손 들기 | 사설 | 카드 | 대기 |",
    "| --- | --- | --- | --- | --- | --- |",
    ...a.rows.map((r) => `| ${name(r.kind)} | ${r.speak} | ${r.hand} | ${r.priv} | ${r.card} | ${r.queued} |`),
    "",
    `- 바뀐 것 카드 ${a.changeCards}, 생각 카드: ${kv(a.think)}, 역할 밖(부르면 답하기 등): ${kv(a.other)}`,
    "",
  ].join("\n");
}

// ── 구간 기대 자리 채점 (tests/fixtures/clips/<구간>.json: 멘토링, 1:1, 시연 테이크) ──────────
// 미티가 나선 것(speak 소리, hand_raise 손 들기, private 사설, show 카드)마다:
//   같은 역할 expect 자리 안(앞 before초, 뒤 after초 허용) → 기대 / maybe 자리 안이고 방법이 맞음 → 해도 됨
//   hold 구간 안 → 참을 자리에서 나섬 / 나머지 → 기대 밖
// kinds: 이 역할 말고도 맞게 칠 역할 (1:1에서 대답(answer)으로 나온 제안 등)
export type Slot = { id: string; type: "expect" | "maybe" | "hold"; role: string; kinds?: string[]; t0: number; t1: number; channel?: string; quote: string; why: string };
// 구간: name(파일 이름), wav(voice/recordings에서 찾음), start(멘토링 전체 녹음에서 시작 초), seconds(길이)
// args: e2e-live에 더 줄 것(스페이스, 참여도, 안건 등). turns: 사람이 한 말과 화자(화자 대조용). muted: 옛 미티 소리를 지운 구간(초)
export type SlotFixture = { name?: string; wav?: string; start?: number; seconds?: number; title?: string; participants?: string; args?: string[]; kind?: string; muted?: number[][]; turns?: { t0: number; speaker: string; text: string }[]; limits?: string; source: string; by: string; tolerance: { before: number; after: number }; slots: Slot[]; notExpected?: string };
export const CLIP_DIR = path.join("tests", "fixtures", "clips");
// e2e-live 결과 파일 이름 → 구간 이름: mentoring-15m-live-….json → 15m, mentoring-c1-schedule-live-… → c1-schedule, clip-s2-take-live-… → s2-take
export const clipOf = (file: string) => /^(?:mentoring|clip)-(.+?)-(?:live-|text\.json$)/.exec(path.basename(file))?.[1] ?? null;
export type SlotAct = { t: number; type: string; role: string; text: string; verdict: "기대" | "해도 됨" | "참을 자리" | "기대 밖"; slot?: string };
export type SlotRole = { role: string; expect: number; hit: number; maybeHit: number; held: number; outside: number };
const CHANNEL: Record<string, string> = { speak: "voice", hand_raise: "hand", private: "private", show: "card" };

export function scoreSlots(agent: { at?: number; ev: { type: string; kind?: string; actionId?: string; text?: string; preview?: string; canvas?: { title?: string; lines?: string[] } } }[], fx: SlotFixture): { acts: SlotAct[]; roles: SlotRole[] } {
  const kindOf = new Map<string, string>();
  for (const a of agent) if (a.ev.actionId && a.ev.kind) kindOf.set(a.ev.actionId, a.ev.kind);
  const inWin = (s: Slot, t: number, tol: boolean) => t >= s.t0 - (tol ? fx.tolerance.before : 0) && t <= s.t1 + (tol ? fx.tolerance.after : 0);
  const okChannel = (s: Slot, ch: string) => !s.channel || s.channel.split("|").includes(ch);
  const roleOk = (s: Slot, role: string) => s.role === role || !!s.kinds?.includes(role);
  const accepted = new Set(fx.slots.flatMap((s) => s.kinds ?? []));
  const acts: SlotAct[] = [];
  const hitSlots = new Set<string>();
  for (const a of agent) {
    const ch = CHANNEL[a.ev.type];
    if (!ch) continue;
    const role = roleOf(a.ev, kindOf);
    const isRole = ROLES.some((r) => r.kind === role);
    if (!isRole && !accepted.has(role)) continue; // 부르면 답하기(answer, ack)는 역할이 아니다 (자리가 kinds로 받는 것만 본다)
    const t = (a.at ?? 0) / 1000;
    if (t < 0) continue; // 구간 녹음 앞(--settle 동안)의 회의 여는 말은 구간 밖이다
    const base = { t: Math.round(t * 10) / 10, type: a.ev.type, role, text: (a.ev.text ?? a.ev.preview ?? a.ev.canvas?.lines?.join(" ") ?? "").slice(0, 80) };
    // 두 자리에 다 들면 아직 안 맞힌 자리로
    const exps = fx.slots.filter((s) => s.type === "expect" && roleOk(s, role) && inWin(s, t, true) && okChannel(s, ch));
    const exp = exps.find((s) => !hitSlots.has(s.id)) ?? exps[0];
    const may = fx.slots.find((s) => s.type === "maybe" && roleOk(s, role) && inWin(s, t, true) && okChannel(s, ch));
    if (!isRole && !exp && !may) continue; // 자리에 안 맞은 대답은 세지 않는다
    const hold = fx.slots.find((s) => s.type === "hold" && (s.role === "any" || s.role === role) && inWin(s, t, false));
    if (exp) hitSlots.add(exp.id);
    if (may) hitSlots.add(may.id);
    acts.push(exp ? { ...base, verdict: "기대", slot: exp.id } : may ? { ...base, verdict: "해도 됨", slot: may.id } : hold ? { ...base, verdict: "참을 자리", slot: hold.id } : { ...base, verdict: "기대 밖" });
  }
  const roles = ROLES.map((r) => {
    const mine = fx.slots.filter((s) => s.role === r.kind);
    const my = acts.filter((x) => x.role === r.kind);
    return {
      role: r.kind,
      expect: mine.filter((s) => s.type === "expect").length,
      hit: mine.filter((s) => s.type === "expect" && hitSlots.has(s.id)).length,
      maybeHit: mine.filter((s) => s.type === "maybe" && hitSlots.has(s.id)).length,
      held: my.filter((x) => x.verdict === "참을 자리").length,
      outside: my.filter((x) => x.verdict === "참을 자리" || x.verdict === "기대 밖").length,
    };
  });
  return { acts, roles };
}

export function slotScoreMarkdown(sc: { acts: SlotAct[]; roles: SlotRole[] }, fx: SlotFixture): string {
  const name = (k: string) => ROLES.find((r) => r.kind === k)?.name ?? k;
  const t = sc.roles.reduce((a, r) => ({ expect: a.expect + r.expect, hit: a.hit + r.hit, outside: a.outside + r.outside, held: a.held + r.held }), { expect: 0, hit: 0, outside: 0, held: 0 });
  return [
    `기대 자리 ${t.expect}개 가운데 ${t.hit}개에서 나섬, 기대 밖에서 나선 것 ${t.outside}개 (그 가운데 참을 자리 ${t.held}개). 기대 자리: \`tests/fixtures/clips/slots.md\`${fx.name ? ` ${fx.name}` : ""} (${fx.by})`,
    "",
    "| 역할 | 기대 자리에서 나섬 | 해도 되는 자리에서 나섬 | 기대 밖에서 나섬 (참을 자리) |",
    "| --- | --- | --- | --- |",
    ...sc.roles.map((r) => `| ${name(r.role)} | ${r.expect ? `${r.hit}/${r.expect}` : "기대 자리 없음"} | ${fx.slots.some((s) => s.type === "maybe" && s.role === r.role) ? r.maybeHit : "–"} | ${r.outside} (${r.held}) |`),
    "",
    ...(sc.acts.length ? ["나선 것:", "", ...sc.acts.map((a) => `- ${a.t}초 ${a.type} ${name(a.role)}: ${a.verdict}${a.slot ? ` (${a.slot})` : ""}. "${a.text}"`), ""] : ["나선 것: 없음", ""]),
  ].join("\n");
}

// 기헌이 볼 자리 목록 (구간 json 여럿 → md 한 파일)
export function allSlotsMarkdown(fxs: SlotFixture[]): string {
  return [
    "# 구간 기대 자리 (멘토링, 1:1, 시연 테이크)",
    "",
    "- 녹음 구간마다 사람 팀원이라면 나섰을 자리(나서야 함), 나서도 되는 자리, 참아야 할 구간을 역할별로 표시했다.",
    "- **AI(측정 세션)가 받아쓴 글만 읽고 표시했다. 기헌이 한 번 봐 줘야 한다.**",
    "- 채점: 미티가 나선 것(소리, 손 들기, 사설, 카드)을 이 자리와 맞춘다. 생각 카드와 대기는 나선 것으로 안 센다. 방법이 정해진 자리에서 다른 방법(예: 소리)으로 나서면 그 자리로 안 치고, 참을 구간이면 '참을 자리에서 나섬'이다.",
    "- 돌리기: `npm run measure -- --clip c1-schedule,s2-take` (멘토링 15분은 `--long`). 이 json들이 정답 파일이다. 이 md는 json에서 만든다(`npx tsx scripts/measure/roles.ts --slots-md`).",
    "- 녹음은 git 밖(voice/recordings)이다. 시연 테이크와 1:1은 옛 미티 목소리가 마이크에 들어가 있어, 미티가 말한 구간(tts 켜짐~꺼짐)의 소리를 지웠다.",
    `- 구간: ${fxs.map((f) => `${f.name}(${f.kind ?? "멘토링"}, ${f.slots.filter((s) => s.type === "expect").length}자리)`).join(", ")}`,
    "",
    ...fxs.map((fx) => slotsMarkdown(fx)),
  ].join("\n");
}

export function slotsMarkdown(fx: SlotFixture): string {
  const name = (k: string) => (k === "any" ? "모든 역할" : (ROLES.find((r) => r.kind === k)?.name ?? k));
  const mmss = (s: number) => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(Math.round(s % 60)).padStart(2, "0")}`;
  const kind = { expect: "나서야 함", maybe: "나서도 됨", hold: "참아야 함" };
  const ch: Record<string, string> = { card: "카드", hand: "손 들기", private: "사설", voice: "소리" };
  return [
    `## 구간 ${fx.name ?? "?"}${fx.seconds ? ` (${(fx.seconds / 60).toFixed(1)}분)` : ""}`,
    "",
    ...(fx.kind ? [`- 종류: ${fx.kind}`] : []),
    `- 구간: ${fx.source}`,
    ...(fx.args?.length ? [`- 회의 설정: \`${fx.args.join(" ")}\``] : []),
    ...(fx.limits ? [`- 한계: ${fx.limits}`] : []),
    `- 표시: ${fx.by}`,
    `- 시각은 구간 안 분:초다. 허용: 자리 앞 ${fx.tolerance.before}초, 뒤 ${fx.tolerance.after}초 (참아야 할 구간은 허용 없이 그 구간만)`,
    `- 나서야 함 ${fx.slots.filter((s) => s.type === "expect").length}개, 나서도 됨 ${fx.slots.filter((s) => s.type === "maybe").length}개, 참아야 함 ${fx.slots.filter((s) => s.type === "hold").length}개`,
    "",
    "| 자리 | 시각 | 무엇 | 역할 | 방법 | 근거가 된 말 | 왜 |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    ...fx.slots.map((s) => `| ${s.id} | ${mmss(s.t0)}~${mmss(s.t1)} | ${kind[s.type]} | ${name(s.role)}${s.kinds?.length ? ` (${s.kinds.map(name).join(", ")}도)` : ""} | ${s.channel ? s.channel.split("|").map((c) => ch[c] ?? c).join(", ") : "아무거나"} | "${s.quote}" | ${s.why} |`),
    "",
    ...(fx.notExpected ? [`- 기대 자리가 없는 역할: ${fx.notExpected}`, ""] : []),
  ].join("\n");
}

// ── 구간 시각 맞추기 ──────────
// e2e-live는 --settle이면 녹음 앞에 조용함을 보내고 미티 여는 말을 기다린다. 그래서 결과의 시각(final t0, 미티 행동 at)이 구간 시각보다 늦다 (11/10 e02d688 판: 8~31초).
// 구간의 turns(사람이 한 말)와 final을 글 앞 다섯 자로 맞춰: tOffset = final t0 - 구간 시각, atShift = 결과 at(초) - 구간 시각 (행동 시각을 이만큼 당긴다)
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
export function alignClip(finals: { at?: number; t0: number; t1: number; text: string }[], turns: { t0: number; text: string }[]): { tOffset: number; atShift: number; matched: number } | null {
  const key = (s: string) => s.replace(/\s/g, "").slice(0, 5);
  const pairs: { f: (typeof finals)[number]; t: (typeof turns)[number] }[] = [];
  for (const t of turns) {
    const f = finals.find((x) => key(t.text).length >= 3 && x.text.replace(/\s/g, "").includes(key(t.text)));
    if (f) pairs.push({ f, t });
  }
  if (!pairs.length) return null;
  return {
    tOffset: median(pairs.map(({ f, t }) => f.t0 - t.t0)),
    atShift: median(pairs.filter(({ f }) => f.at != null).map(({ f, t }) => f.at! / 1000 - (t.t0 + f.t1 - f.t0))) ?? 0,
    matched: pairs.length,
  };
}

// ── 화자 대조 (실시간이 등록 안 한 목소리에 임시 화자를 붙이면) ──────────
// 구간의 turns(사람이 한 말, 화자)마다 가장 가까운 final(시각 3초 안)을 찾아, 임시 화자 이름 → 실제 화자를 많은 쪽으로 맞춘 뒤 맞은 비율.
// final에 speaker가 하나도 없으면 null (지금 측정 판이 그렇다: 조용한 멤버, 갈등 구조가 켜질 수 없는 까닭)
export function speakerCheck(finals: { t0: number; text: string; speaker?: string }[], turns: { t0: number; speaker: string }[]): { labeled: number; total: number; matched: number; turns: number; correct: number; map: Record<string, string> } | null {
  const fin = finals.filter((f) => (f.text ?? "").trim());
  const labeled = fin.filter((f) => f.speaker && f.speaker !== "?").length;
  if (!labeled) return null;
  const pairs: [string, string][] = [];
  for (const t of turns.filter((x) => x.speaker !== "?")) {
    const f = fin.filter((x) => Math.abs(x.t0 - t.t0) <= 3).sort((a, b) => Math.abs(a.t0 - t.t0) - Math.abs(b.t0 - t.t0))[0];
    if (f?.speaker && f.speaker !== "?") pairs.push([f.speaker, t.speaker]);
  }
  const votes = new Map<string, Map<string, number>>();
  for (const [got, want] of pairs) votes.set(got, (votes.get(got) ?? new Map()).set(want, (votes.get(got)?.get(want) ?? 0) + 1));
  const map = Object.fromEntries([...votes].map(([got, m]) => [got, [...m].sort((a, b) => b[1] - a[1])[0][0]]));
  return { labeled, total: fin.length, matched: pairs.length, turns: turns.filter((x) => x.speaker !== "?").length, correct: pairs.filter(([got, want]) => map[got] === want).length, map };
}

// ── 역할 대본 돌리기 ────────────────────────────────────
// 자리: <root>/data/ctxgit.db(시험 DB 복사본), 대본 폴더와 .env.local은 통합 폴더 것을 가리키는 링크. live-eval은 이 자리에만 쓴다
export function prepareRoot(root: string, code: string, db: string, ingest?: string) {
  fs.mkdirSync(path.join(root, "data"), { recursive: true });
  fs.copyFileSync(db, path.join(root, "data", "ctxgit.db"));
  // 장면 자료 저장소 복사본 (이미 읽어 둔 사실, 스페이스별 묶음). 없으면 자료 없이
  if (ingest && !fs.existsSync(path.join(root, "data", "ingest"))) fs.cpSync(ingest, path.join(root, "data", "ingest"), { recursive: true });
  for (const d of ["tests/live/scenarios", "docs/agent/scenarios", ".env.local"]) {
    const to = path.join(root, d);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    if (!fs.existsSync(to)) fs.symlinkSync(path.join(code, d), to);
  }
}

// live-eval을 돌려 결과 md 경로를 돌려준다. 같은 이름의 .json(meety.eval.v1)도 옆에 남긴다 (readEval이 그것을 먼저 읽는다).
// dry면 모르는 묶음으로 불러 DB·스페이스 확인까지만 (모델 안 부름)
export function runRoles(o: { code: string; root: string; db: string; ingest?: string; sets?: string[]; dry?: boolean }): Promise<string> {
  prepareRoot(o.root, o.code, o.db, o.ingest);
  const tsx = path.join(o.code, "node_modules", ".bin", "tsx");
  const json = path.join(o.root, "tests", "live", "results", "eval-roles.json");
  const args = [path.join(o.code, "scripts", "live-eval.ts"), "--only", o.dry ? "DRY" : (o.sets ?? ROLE_SETS).join(","), "--repeat", "1", ...(o.dry ? [] : ["--json", json])];
  return new Promise((resolve, reject) => {
    const p = spawn(tsx, args, { cwd: o.root, env: { ...process.env, LIVE_LLM: "1", TSX_TSCONFIG_PATH: path.join(o.code, "tsconfig.json"), GALPI_INGEST_DIR: path.join(o.root, "data", "ingest") }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    p.stdout.on("data", (b) => (out += b));
    p.stderr.on("data", (b) => (out += b));
    p.on("close", (code) => {
      if (o.dry) return /모르는 묶음: DRY/.test(out) ? resolve("dry ok") : reject(new Error(`도구 확인 실패(${code}): ${out.slice(-500)}`));
      // 끝 코드 4: 모델 키 문제로 두뇌 판단이 꺼진 판이 있었다. 미티가 조용했던 것이 참은 것으로 나오므로 그 결과로 역할 표를 만들지 않는다
      if (code === 4) return reject(new Error(`live-eval: 두뇌 판단이 꺼진 판이 있어 잰 것이 아니다 (모델 키를 확인한다): ${out.slice(-300)}`));
      const m = /^저장: (.+)$/m.exec(out);
      if (!m) return reject(new Error(`live-eval 실패(${code}): ${out.slice(-500)}`));
      const md = path.resolve(o.root, m[1].trim());
      if (fs.existsSync(json)) fs.renameSync(json, md.replace(/\.md$/, ".json"));
      resolve(md);
    });
  });
}

if (process.argv[1]?.endsWith("roles.ts")) {
  const argv = process.argv.slice(2);
  const opt = (k: string) => {
    const i = argv.indexOf(`--${k}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  if (argv.includes("--slots-md")) {
    const fxs = fs.readdirSync(CLIP_DIR).filter((f) => f.endsWith(".json") && !f.endsWith(".text.json")).sort((a, b) => (a === "15m.json" ? -1 : b === "15m.json" ? 1 : a.localeCompare(b))).map((f) => JSON.parse(fs.readFileSync(path.join(CLIP_DIR, f), "utf8")) as SlotFixture);
    fs.writeFileSync(path.join(CLIP_DIR, "slots.md"), allSlotsMarkdown(fxs));
    console.log(`${path.join(CLIP_DIR, "slots.md")} (구간 ${fxs.length}개)`);
  } else if (opt("from")) console.log(rolesMarkdown(roleRows(readEval(opt("from")!))));
  else if (opt("acts")) console.log(actsMarkdown(roleActs((JSON.parse(fs.readFileSync(opt("acts")!, "utf8")) as { agent?: AgentEv[] }).agent ?? [])));
  else if (argv.includes("--dry")) {
    const code = path.resolve(opt("worktree") ?? process.cwd());
    const root = path.join(process.cwd(), "tests", ".tmp", `roles-dry-${Date.now()}`);
    runRoles({ code, root, db: opt("db") ?? "", ingest: opt("ingest"), dry: true }).then(
      (r) => console.log(`${r}: ${root}`),
      (e) => {
        console.error((e as Error).message);
        process.exit(1);
      },
    );
  } else console.error("--from <eval.md> | --acts <mentoring.json> | --dry --worktree <통합> --db <시험 DB>");
}
