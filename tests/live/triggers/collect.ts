// 계기 고정 답 시험의 칸 모으기 (docs/pipeline/target.md 9절 마지막 줄, 11절 M2-fixture).
// 고칠 쪽(dev) 대본의 기대 줄마다 칸 하나를 만든다. 칸은 시험 때마다 대본을 읽어 새로 만든다. 손으로 옮겨 적지 않는다.
// 대본 읽기는 채점기와 같은 parseScenario, 역할 이름 풀기와 참을 때 대본의 "대본 전체" 칸은 채점기의 asRole, holdRolesOf를 그대로 쓴다.
// 구간(몇 줄 뒤까지 맞힘으로 치나)만 여기서 다시 적었다. scripts/live-lib.ts score의 baseOf와 같은 뜻이고, triggers.test.ts가 고칠 쪽 대본 전부에서 score와 견준다.
// 칸에는 대본 글을 넣지 않는다. 대본 이름과 줄 번호만 적는다.
import fs from "node:fs";
import path from "node:path";
import { parseScenario, type Expect, type Scenario } from "../../../src/lib/live/scenario";
import { asRole, holdRolesOf, loadManifest, type ManifestEntry, type RoleCol } from "../../../scripts/live-lib";

export type SlotKind = "fire" | "hold" | "maybe";

export interface Slot {
  id: string; // "<대본>:<줄>:<갈래>:<역할 또는 꼴>:<그 줄 안의 차례>"
  scenario: string; // 대본 목록(tests/live/manifest.json)의 이름
  line: number; // 대본의 몇 번째 말인지 (0부터). 채점 결과의 줄 번호는 이 값 + 1
  kind: SlotKind;
  role: RoleCol | null; // 역할 일곱 가운데 하나. 부르면 답하기, 받침말, 설정, 체크리스트, 바뀐 것 카드는 null
  type: string; // 기대의 꼴 (speak, hand_raise, show, private, settings, change_card, checklist). hold는 "hold"
  other?: string; // role이 null일 때 그 기대가 무엇인지 (answer, ack, high, change_card, checklist 등)
  from: number; // 이 칸이 보는 줄 구간 (0부터, 둘 다 포함)
  to: number;
  whole?: true; // 참을 때 대본인데 그 역할의 hold 줄이 없어 대본 전체를 한 칸으로 본 것 (기대 줄이 아니라 채점기의 뜻에서 온 칸)
  scored: boolean; // 기본 판(live-eval, --all-roles 없이)의 채점기가 이 칸을 세는가. 꺼 둔 역할의 참을 칸, 같은 구간이 겹친 참을 칸은 안 센다
  dup?: true; // 같은 대본, 같은 줄, 같은 구간, 같은 역할의 참을 칸이 앞에 또 있다 (채점기는 하나로 센다)
}

export interface ScenarioInfo {
  name: string;
  file: string; // 저장소 뿌리 기준 경로
  role: string; // 대본 목록의 역할
  polarity: ManifestEntry["polarity"];
  status: ManifestEntry["status"];
  lines: number;
  rolesOn: RoleCol[]; // 기본 판에서 켜는 역할 (대본의 "- roles:", 없으면 conflict)
  parser: { expects: number; holds: number; maybes: number }; // 파서가 읽은 수. holds는 hold 줄의 역할 수를 다 더한 것 ("hold all"은 일곱)
}

export interface DevScenario {
  info: ScenarioInfo;
  sc: Scenario;
  holdRoles: string[];
}

// 꺼낼 기대의 기본 구간 (scripts/live-lib.ts score의 baseOf, loose 아님): 말과 손 들기는 같은 줄, 카드와 사설은 두 줄 뒤까지, 나머지는 한 줄 뒤까지
export function baseWindow(type: string): number {
  return type === "speak" || type === "hand_raise" ? 0 : type === "show" || type === "private" ? 2 : 1;
}

// 고칠 쪽 대본: 목록에서 split이 dev이고 기대 줄을 쓰는 md 대본. 긴 판(long)과 대조 판(control)은 받아쓰기라 기대 줄이 없다 (live-eval.ts의 M, M2와 같은 까닭)
export function devRefs(root: string) {
  const m = loadManifest({ root });
  return [...m.refs.values()]
    .filter((r) => r.manifest === m.base && r.split === "dev" && r.file.endsWith(".md") && r.role !== "long" && r.role !== "control")
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function parserCounts(sc: Scenario): ScenarioInfo["parser"] {
  let expects = 0;
  let holds = 0;
  let maybes = 0;
  for (const l of sc.lines) {
    expects += l.expects.length;
    holds += (l.holds ?? []).reduce((a, h) => a + h.kinds.length, 0);
    maybes += (l.maybes ?? []).length;
  }
  return { expects, holds, maybes };
}

export function loadDev(root: string): DevScenario[] {
  return devRefs(root).map((ref) => {
    const sc = parseScenario(fs.readFileSync(ref.path, "utf8"));
    const rolesOn = [...new Set((sc.roles ?? ["conflict"]).map((k) => asRole(k)).filter((x): x is RoleCol => !!x))];
    return {
      info: { name: ref.name, file: path.relative(root, ref.path).split(path.sep).join("/"), role: ref.role, polarity: ref.polarity, status: ref.status, lines: sc.lines.length, rolesOn, parser: parserCounts(sc) },
      sc,
      holdRoles: holdRolesOf(ref),
    };
  });
}

const roleOfExpect = (e: Expect): RoleCol | null => (e.type === "checklist" ? null : (asRole(e.kind) ?? null));

// 대본 하나의 칸. 차례: 줄마다 꺼낼 기대, hold, maybe. 그 뒤에 대본 전체 칸
export function slotsOf(d: DevScenario): Slot[] {
  const { sc, info } = d;
  const last = Math.max(0, sc.lines.length - 1);
  const on = new Set<RoleCol>(info.rolesOn);
  const out: Slot[] = [];
  const holdSeen = new Set<string>();
  sc.lines.forEach((l, i) => {
    const add = (s: Omit<Slot, "id" | "scenario" | "line">, n: number) => out.push({ id: `${info.name}:${i + 1}:${s.kind}:${s.role ?? s.other ?? s.type}:${n}`, scenario: info.name, line: i, ...s });
    l.expects.forEach((e, n) => {
      const role = roleOfExpect(e);
      const to = Math.min(last, i + Math.max(baseWindow(e.type), e.window ?? 0));
      add({ kind: "fire", role, type: e.type, ...(role ? {} : { other: e.kind ?? e.type }), from: i, to: e.type === "checklist" ? i : to, scored: true }, n);
    });
    let hn = 0;
    for (const h of l.holds ?? [])
      for (const k of h.kinds) {
        const role = asRole(k) as RoleCol;
        const to = Math.min(last, i + h.span);
        const key = `${i}:${to}:${role}`;
        const dup = holdSeen.has(key);
        holdSeen.add(key);
        add({ kind: "hold", role, type: "hold", from: i, to, scored: on.has(role) && !dup, ...(dup ? { dup: true as const } : {}) }, hn++);
      }
    (l.maybes ?? []).forEach((e, n) => {
      const role = roleOfExpect(e);
      add({ kind: "maybe", role, type: e.type, ...(role ? {} : { other: e.kind ?? e.type }), from: i, to: Math.min(last, i + Math.max(baseWindow(e.type), e.window ?? 0)), scored: true }, n);
    });
  });
  // 참을 때 대본인데 그 역할의 hold 줄이 없으면 대본 전체가 한 칸 (score의 holdRoles와 같은 뜻)
  for (const k of d.holdRoles) {
    const role = asRole(k);
    if (!role || out.some((s) => s.kind === "hold" && s.role === role)) continue;
    out.push({ id: `${info.name}:all:hold:${role}:0`, scenario: info.name, line: 0, kind: "hold", role, type: "hold", from: 0, to: last, whole: true, scored: on.has(role) });
  }
  return out;
}

// 기대 줄에서 온 칸 수가 파서가 읽은 수와 같은가 (대본 전체 칸은 기대 줄이 아니라 뺀다)
export function countsFromSlots(slots: Slot[]): ScenarioInfo["parser"] {
  const of = (k: SlotKind) => slots.filter((s) => s.kind === k && !s.whole).length;
  return { expects: of("fire"), holds: of("hold"), maybes: of("maybe") };
}
