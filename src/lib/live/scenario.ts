// 시나리오 대본(md) 읽기. 재생 평가(scripts/live-replay.ts)와 시험이 같이 쓴다.
import type { AgendaItem, Intensity, MeetingMode, RoleKind } from "./contract";

export interface Expect {
  type: "speak" | "hand_raise" | "change_card" | "settings" | "checklist" | "show" | "private";
  kind?: string; // speak·hand_raise: conflict/ack/answer · settings: high/mid/low
  raw: string;
  statuses?: string[]; // checklist: 안건 항목 상태 순서
  raised?: number; // checklist: 끝에 붙을 손든 항목 수
  needsDoc?: boolean; // "자료 근거": 근거에 자료(docId·loc)가 있어야 맞힘
  mustInclude?: string[]; // "포함: 11월 2일|11/2": 내놓은 글(대사, 손 든 까닭, 카드, 사설)에 이 중 하나가 있어야 맞힘
  window?: number; // "· 허용 +N": 맞힘 구간을 N줄 뒤까지 넓힌다. 없으면 종류별 기본 구간 (scripts/live-lib.ts score)
}

// 참을 칸 (docs/pipeline/contracts/eval-format.md 1절): 이 줄부터 span줄 뒤까지 그 역할은 나서면 안 된다
export interface Hold {
  kinds: RoleKind[]; // "hold all"이면 역할 일곱 모두
  all?: true;
  span: number; // "+N", 안 적으면 HOLD_SPAN
  raw: string;
}

export interface Line {
  speaker: string;
  text: string;
  expects: Expect[];
  holds?: Hold[]; // "[미티 기대] hold …" (있을 때만)
  maybes?: Expect[]; // "[미티 기대] maybe <type> <kind>": 나서도 되고 안 나서도 된다 (있을 때만)
  pauseAfterMs?: number; // 대본의 "(침묵 N초)" — 이 말 뒤에 아무도 말 안 하는 시간 (먼저 꺼내기 채점)
}

export interface Scenario {
  title: string;
  participants: string[];
  intensity: Intensity;
  agenda: AgendaItem[];
  wantsDocs: boolean;
  docHints: string[]; // docIds: [B-plan.md를 읽은 문서] → ["B-plan"]
  lines: Line[];
  // 팀원 역할 (brain-design §5): "- roles: conflict, owner_gap" (켤 것만), "- budget: 3" (10분 자발 소리), "- mode: decision"
  roles?: RoleKind[];
  budget?: number;
  mode?: MeetingMode;
  leadPauseMs?: number; // 첫 말 전 "(침묵 N초)" — 미티가 회의를 여는 틈
}

// 역할 일곱 (hold와 maybe에 쓸 수 있는 kind). 차례는 점수판에 나오는 차례다
export const SLOT_ROLES: RoleKind[] = ["conflict", "owner_gap", "research", "feedback", "structure", "quiet_member", "suggest"];
export const HOLD_SPAN = 2;
const ROLE_ALT = SLOT_ROLES.join("|");
// hold <kind>[, <kind>…] [+N] | hold all [+N] | maybe <type> <kind>
const slotRe = () => new RegExp(`\\bhold\\s+(all\\b|(?:${ROLE_ALT})\\b(?:\\s*,\\s*(?:${ROLE_ALT})\\b)*)(?:\\s*\\+\\s*(\\d+))?|\\bmaybe\\s+(speak|hand_raise|show|private)\\s+(${ROLE_ALT}|answer|ack)\\b`, "g");
// hold나 maybe의 까닭 글 뒤에서 꺼낼 기대가 다시 시작하는 자리: "+ speak owner_gap"처럼 +로 이은 것만
const JOIN_RE = /\+\s*(?=(?:speak|hand_raise|show|private|settings)\s|change_card\b|checklist\b|ack\b)/;

// 꺼낼 기대만 읽는다 (예전 그대로). hold와 maybe까지 읽으려면 parseExpectLine
function parseFire(zone: string, raw: string, window: number | undefined): Expect[] {
  const out: Expect[] = [];
  const win = window === undefined ? {} : { window };
  const re = /speak\s+(conflict|ack|answer|open_item|owner_gap|feedback|structure|suggest)|hand_raise\s+(conflict|open_item|owner_gap|feedback|structure|suggest)|settings\s+(high|mid|low)|change_card|checklist|\back\b|show\s+(research|suggest|structure)|private\s+(quiet_member|structure)/g;
  // "포함:"은 글이 있는 나섬 모두에 건다: 말, 손 들기(까닭 글), 카드, 사설. 12/8 전에는 말과 카드에만 걸려서 손 들기 줄의 "포함:"이 조용히 빠졌다
  const inc = zone.match(/포함:\s*([^()\n]+?)\s*(?:$|\(|·)/)?.[1];
  const must = inc ? { mustInclude: inc.split("|").map((x) => x.trim()).filter(Boolean) } : {};
  for (const m of zone.matchAll(re)) {
    if (m[1]) out.push({ type: "speak", kind: m[1], raw, ...(zone.includes("자료 근거") ? { needsDoc: true } : {}), ...must, ...win });
    else if (m[2]) out.push({ type: "hand_raise", kind: m[2], raw, ...must, ...win });
    else if (m[3]) out.push({ type: "settings", kind: m[3], raw, ...win });
    else if (m[0] === "change_card") out.push({ type: "change_card", raw, ...win });
    else if (m[4]) out.push({ type: "show", kind: m[4], raw, ...must, ...win });
    else if (m[5]) out.push({ type: "private", kind: m[5], raw, ...must, ...win });
    else if (m[0] === "ack") out.push({ type: "speak", kind: "ack", raw, ...win });
    else if (m[0] === "checklist") {
      const tail = zone.slice(zone.indexOf("checklist"));
      const statuses = [...tail.matchAll(/\b(done|open|no_owner)\b/g)].map((x) => x[1]);
      const r = tail.match(/손든 항목\s*(\d+)\s*개/);
      out.push({ type: "checklist", raw, statuses, raised: r ? Number(r[1]) : 0 });
    }
  }
  return out;
}

// 기대 줄 하나를 읽는다: 꺼낼 기대(expects), 참을 칸(holds), 나서도 되는 칸(maybes).
// hold와 maybe 토큰 뒤의 글은 그 칸의 까닭이라 꺼낼 기대로 읽지 않는다. 한 줄에 같이 쓰려면 꺼낼 기대를 앞에 쓰거나 "+ speak …"처럼 +로 잇는다.
// "허용 +N"은 그 줄의 꺼낼 기대와 maybe에 다 걸린다 (hold의 길이는 kind 바로 뒤 "+N")
export function parseExpectLine(raw: string): { expects: Expect[]; holds: Hold[]; maybes: Expect[] } {
  const slots = [...raw.matchAll(slotRe())];
  const w = raw.match(/허용\s*\+\s*(\d+)/)?.[1];
  const window = w === undefined ? undefined : Number(w);
  const holds: Hold[] = [];
  const maybes: Expect[] = [];
  const zones: string[] = [];
  let cursor = 0;
  slots.forEach((m, k) => {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    const next = slots[k + 1]?.index ?? raw.length;
    zones.push(raw.slice(cursor, start).replace(/[\s+·,]+$/, "")); // 끝의 이음표(+, ·)는 "포함:" 값에 섞이지 않게 뗀다
    if (m[1]) {
      const all = m[1] === "all";
      holds.push({ kinds: all ? [...SLOT_ROLES] : (m[1].split(",").map((x) => x.trim()) as RoleKind[]), ...(all ? { all: true as const } : {}), span: m[2] === undefined ? HOLD_SPAN : Number(m[2]), raw });
    } else maybes.push({ type: m[3] as Expect["type"], kind: m[4], raw, ...(window === undefined ? {} : { window }) });
    const join = raw.slice(end, next).search(JOIN_RE);
    cursor = join >= 0 ? end + join : next;
  });
  zones.push(raw.slice(cursor));
  return { expects: zones.flatMap((z) => (z.trim() ? parseFire(z, raw, window) : [])), holds, maybes };
}

export function parseExpect(raw: string): Expect[] {
  return parseExpectLine(raw).expects;
}

// 기대 줄을 쓰려 했는데 못 읽은 것 (역할 이름 오타, 없는 꼴). 못 읽은 칸은 조용히 사라져 그 역할을 안 잰 것이 되므로 돌리기 전에 알린다.
// 첫 낱말이 기대 토큰이 아닌 줄(글로만 쓴 줄)은 그냥 둔다
export function lintExpectLine(raw: string): string[] {
  const p = parseExpectLine(raw);
  const out: string[] = [];
  const head = raw.trim().match(/^[A-Za-z_]+/)?.[0].toLowerCase();
  if (head === "hold" && !p.holds.length) out.push(`hold 뒤의 역할 이름을 못 읽음 (${SLOT_ROLES.join(", ")}, all 가운데서 쓴다)`);
  if (head === "maybe" && !p.maybes.length) out.push("maybe 뒤는 <speak|hand_raise|show|private> <역할>로 쓴다");
  if (head && ["speak", "hand_raise", "show", "private", "settings"].includes(head) && !p.expects.length) out.push(`${head} 뒤의 이름을 못 읽음 (이 꼴로 적을 수 없는 역할이거나 오타)`);
  // "hold research, sugest +1": 앞 이름만 읽히고 뒤 이름과 길이(+N)가 사라진다
  for (const m of raw.matchAll(slotRe())) if (m[1] && /^\s*,\s*[A-Za-z_]/.test(raw.slice((m.index ?? 0) + m[0].length))) out.push("hold의 역할 목록에 못 읽은 이름이 있음 (그 뒤의 이름과 +N이 빠진다)");
  return out;
}

// 대본 파일 전체에서. row는 파일의 몇 번째 줄인지 (1부터)
export function lintScenario(md: string): { row: number; raw: string; problems: string[] }[] {
  const out: { row: number; raw: string; problems: string[] }[] = [];
  md.split("\n").forEach((line, i) => {
    const raw = line.match(/^\[미티 기대\]\s*(.*)$/)?.[1];
    if (raw === undefined) return;
    const problems = lintExpectLine(raw);
    if (problems.length) out.push({ row: i + 1, raw, problems });
  });
  return out;
}

export function parseScenario(md: string): Scenario {
  const field = (name: string) => md.match(new RegExp(`^-\\s*${name}:\\s*(.*)$`, "m"))?.[1]?.trim() ?? "";
  const title = field("title");
  const participants = field("participants")
    .split(/[,，]/)
    .map((s) => s.trim())
    .filter(Boolean);
  const intensity = (field("intensity") || "high") as Intensity;

  let agenda: AgendaItem[] = [];
  const inline = field("agenda");
  if (inline.startsWith("[")) {
    agenda = [...inline.matchAll(/title:\s*"([^"]*)"\s*,\s*expected:\s*\[([^\]]*)\]/g)].map((m) => ({ title: m[1], expected: [...m[2].matchAll(/"([^"]*)"/g)].map((x) => x[1]) }));
  } else {
    const block = md.split(/^-\s*agenda:.*$/m)[1] ?? "";
    for (const line of block.split("\n")) {
      const m = line.match(/^\s+\d+\.\s*(.+?)\s*—\s*expected:\s*\[(.*)\]/);
      if (m) agenda.push({ title: m[1].trim(), expected: [...m[2].matchAll(/"([^"]*)"/g)].map((x) => x[1]) });
      else if (agenda.length && /^\S/.test(line)) break;
    }
  }
  const wantsDocs = /^-\s*docIds:/m.test(md);
  const docHints = [...field("docIds").matchAll(/([A-Za-z][\w-]*?)(?:\.md)?(?=[^\w-]|$)/g)].map((x) => x[1]).filter((x) => x.length > 2);

  const code = md.match(/## 대본[\s\S]*?```[a-z]*\n([\s\S]*?)```/)?.[1] ?? "";
  const lines: Line[] = [];
  let leadPauseMs = 0;
  let last: Expect[] | null = null;
  let lastRaw = "";
  const leadHolds: Hold[] = [];
  for (const row of code.split("\n")) {
    if (!row.trim()) continue;
    const ex = row.match(/^\[미티 기대\]\s*(.*)$/);
    if (ex) {
      const p = parseExpectLine(ex[1]);
      if (!lines.length) {
        // 첫 말 전의 참을 칸(회의 여는 틈에 참기)은 첫 줄에 붙인다. 꺼낼 기대는 예전처럼 버린다
        leadHolds.push(...p.holds);
        continue;
      }
      lastRaw = ex[1];
      const line = lines[lines.length - 1];
      last = line.expects;
      last.push(...p.expects);
      if (p.holds.length) (line.holds ??= []).push(...p.holds);
      if (p.maybes.length) (line.maybes ??= []).push(...p.maybes);
      continue;
    }
    const pause = row.match(/^\(침묵\s*(\d+(?:\.\d+)?)\s*초\)\s*$/);
    if (pause) {
      if (lines.length) lines[lines.length - 1].pauseAfterMs = Number(pause[1]) * 1000;
      else leadPauseMs = Number(pause[1]) * 1000; // 첫 말 전 침묵 — 미티가 회의를 여는지
      continue;
    }
    const sp = row.match(/^([^\s:：][^:：]{0,19})[:：]\s*(.+)$/);
    if (sp) {
      lines.push({ speaker: sp[1].trim(), text: sp[2].trim(), expects: [], ...(!lines.length && leadHolds.length ? { holds: [...leadHolds] } : {}) });
      last = null;
    } else if (last && /^\s+/.test(row)) {
      // 기대 줄의 이어지는 줄 — 체크리스트에 붙는 말 등
      const merged = parseExpect(`${lastRaw} ${row.trim()}`);
      const cl = merged.find((e) => e.type === "checklist");
      const prev = last.find((e) => e.type === "checklist");
      if (cl && prev) Object.assign(prev, cl);
      lastRaw = `${lastRaw} ${row.trim()}`;
    }
  }
  const roles = field("roles")
    .split(/[,，\s]+/)
    .map((x) => x.trim())
    .filter(Boolean) as RoleKind[];
  const budget = field("budget") ? Number(field("budget")) : undefined;
  const mode = (field("mode") || undefined) as MeetingMode | undefined;
  return { title, participants, intensity, agenda, wantsDocs, docHints, lines, ...(roles.length ? { roles } : {}), ...(budget !== undefined && Number.isFinite(budget) ? { budget } : {}), ...(mode ? { mode } : {}), ...(leadPauseMs ? { leadPauseMs } : {}) };
}

// 발화 길이 추정 (초): 공백 뺀 글자당 0.16초
export function speechSec(text: string): number {
  return Math.max(0.6, text.replace(/\s/g, "").length * 0.16);
}

// 긴 실제 회의 전사(멘토링 등) → 대본. "**[mm:ss] 이름:** 글" 문단을 문장 몇 개씩(150자 안쪽) 발화로 나눈다.
// 받아쓰기 그대로라 [미티 기대]는 없다 — 미티가 조용해야 정답.
export function parseLongTranscript(md: string, opts: { limit?: number; maxChars?: number } = {}): Scenario {
  const maxChars = opts.maxChars ?? 150;
  const lines: Line[] = [];
  const speakers = new Set<string>();
  let speaker = "";
  for (const raw of md.split("\n")) {
    const t = raw.trim();
    if (!t || t.startsWith("#") || t.startsWith("- ")) continue;
    const m = t.match(/^\*\*(?:\[[\d:]+\]\s*)?([^*:]+?):\*\*\s*(.*)$/);
    let text = t;
    if (m) {
      speaker = m[1].replace(/\s*멘토$/, "").trim();
      text = m[2];
    }
    if (!speaker || !text) continue;
    speakers.add(speaker);
    // 말로 하는 문장은 마침표가 거의 없다 → 어절 단위로 모으다가, 반쯤 찼을 때 "~요/~다/~죠/~까"로 끝나는 어절에서 끊는다
    let buf = "";
    for (const w of text.split(/\s+/)) {
      buf = buf ? `${buf} ${w}` : w;
      const end = /[.?!]$|(요|다|죠|까)[,.]?$/.test(w);
      if ((end && buf.length >= maxChars * 0.5) || buf.length >= maxChars) {
        lines.push({ speaker, text: buf, expects: [] });
        buf = "";
      }
    }
    if (buf) lines.push({ speaker, text: buf, expects: [] });
  }
  const cut = opts.limit && opts.limit > 0 ? lines.slice(0, opts.limit) : lines;
  return { title: "긴 실제 회의", participants: [...speakers], intensity: "high", agenda: [], wantsDocs: false, docHints: [], lines: cut };
}
