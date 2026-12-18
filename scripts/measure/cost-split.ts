// 회의 한 번의 비용을 역할·모델별로 쪼개 1시간으로 늘린다.
//   npx tsx scripts/measure/cost-split.ts <e2e-live 결과 json> [--db 복사본.db] [--soniox-min 15.1]
// 두뇌 호출: 결과 json의 brain.stats (두뇌 /state의 m.stats — 호출마다 역할·모델·입력·캐시 읽기·캐시 쓰기·출력·비용)
// 회의 끝 정리: 복사본 DB sessions.usage_json (회의 뒤 따로 돎, 호출 합만 있다)
// 받아쓰기: Soniox $0.12/시간 (흘린 길이), 목소리: 지금은 이 맥 Qwen3라 0 (Soniox TTS면 미티가 말한 1시간에 약 $0.70)
// 앞단 결정(decide, 01ee4fb~): /state의 decideStats에 따로 쌓인다 (role이 watch로 찍혀 와서) → 여기서 role을 decide로 바꿔 더한다
import fs from "node:fs";

export type Stat = { role: string; model: string; modelId?: string; input: number; output: number; cacheRead: number; cacheWrite: number; cost: number; fallback?: unknown; hedged?: boolean };
export type Row = { key: string; calls: number; input: number; cacheRead: number; cacheWrite: number; output: number; cost: number; perHour: number; share: number };

// 이름: 역할 · 모델 (lead·decide처럼 역할 이름이 없는 호출은 모델로 갈린다)
export function splitStats(stats: Stat[], minutes: number, extra: { key: string; cost: number; input?: number; cacheRead?: number; cacheWrite?: number; output?: number; calls?: number }[] = []): { rows: Row[]; total: number; perHour: number } {
  const by = new Map<string, Row>();
  for (const s of stats) {
    const key = `${s.role} · ${s.modelId ?? s.model}`;
    const r = by.get(key) ?? { key, calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, cost: 0, perHour: 0, share: 0 };
    r.calls++;
    r.input += s.input ?? 0;
    r.cacheRead += s.cacheRead ?? 0;
    r.cacheWrite += s.cacheWrite ?? 0;
    r.output += s.output ?? 0;
    r.cost += s.cost ?? 0;
    by.set(key, r);
  }
  for (const e of extra) by.set(e.key, { key: e.key, calls: e.calls ?? 1, input: e.input ?? 0, cacheRead: e.cacheRead ?? 0, cacheWrite: e.cacheWrite ?? 0, output: e.output ?? 0, cost: e.cost, perHour: 0, share: 0 });
  const rows = [...by.values()].sort((a, b) => b.cost - a.cost);
  const total = rows.reduce((a, r) => a + r.cost, 0);
  const k = minutes > 0 ? 60 / minutes : 0;
  for (const r of rows) {
    r.perHour = r.cost * k;
    r.share = total ? r.cost / total : 0;
  }
  return { rows, total, perHour: total * k };
}

const n0 = (n: number) => (n >= 10000 ? `${(n / 1000).toFixed(0)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(Math.round(n)));

export function splitMarkdown(s: { rows: Row[]; total: number; perHour: number }, minutes: number): string {
  return [
    `회의 ${minutes.toFixed(1)}분 → 1시간으로 늘린 값 (회의 끝 정리는 길이에 비례하지 않아 늘린 값이 크게 나온다 — 아래 본문 참고)`,
    "",
    "| 역할 · 모델 | 호출 | 입력 | 캐시 읽기 | 캐시 쓰기 | 출력 | 비용 | 몫 | 1시간 |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...s.rows.map((r) => `| ${r.key} | ${r.calls} | ${n0(r.input)} | ${n0(r.cacheRead)} | ${n0(r.cacheWrite)} | ${n0(r.output)} | $${r.cost.toFixed(4)} | ${(r.share * 100).toFixed(0)}% | $${r.perHour.toFixed(3)} |`),
    `| **합계** | | | | | | **$${s.total.toFixed(4)}** | | **$${s.perHour.toFixed(3)}** |`,
    "",
  ].join("\n");
}

export async function endUsage(db: string, sessionId: string): Promise<{ cost: number; input: number; output: number; cacheRead: number; cacheWrite: number } | null> {
  const { default: Database } = await import("better-sqlite3");
  const d = new Database(db, { readonly: true, fileMustExist: true });
  const r = d.prepare("SELECT usage_json FROM sessions WHERE id = ?").get(sessionId) as { usage_json: string | null } | undefined;
  d.close();
  if (!r?.usage_json) return null;
  const u = JSON.parse(r.usage_json) as { cost_usd: number; input_tokens: number; output_tokens: number; cache_read_input_tokens: number; cache_creation_input_tokens: number };
  return { cost: u.cost_usd, input: u.input_tokens, output: u.output_tokens, cacheRead: u.cache_read_input_tokens, cacheWrite: u.cache_creation_input_tokens };
}

type RunJson = {
  durationS?: number;
  cost?: number | null; // /state의 cost (decide 포함, 두뇌가 셈)
  sessionId?: string | null;
  brain?: { stats: Stat[]; decideStats?: Stat[] };
  finals?: { text: string; echo?: boolean }[];
  log?: { kind: string; data?: unknown }[];
};

// 두뇌 호출 기록 전부 (decide는 role을 decide로)
export const allStats = (j: RunJson): Stat[] => [...(j.brain?.stats ?? []), ...(j.brain?.decideStats ?? []).map((s) => ({ ...s, role: "decide" }))];

// 사람 마디 수: 빈 것과 미티 자기 소리(echo)를 뺀 final. 자유 모드 결과는 finals, 시나리오 A 결과는 log에 있다
export function uttsOf(j: RunJson): number {
  const fin = j.finals ?? (j.log ?? []).filter((l) => l.kind === "voice" && (l.data as { type?: string }).type === "final").map((l) => l.data as { text: string; echo?: boolean });
  return fin.filter((f) => (f.text ?? "").trim() && !f.echo).length;
}

// 판단 호출 수: watch(partial 미리 판단 포함, m.stats의 role watch)와 decide, 마디당 watch. decide 기록이 없는 옛 결과·옛 측정 스크립트면 decide는 null
export type Calls = { watch: number; decide: number | null; utts: number; perUtt: number };
export function callCounts(j: RunJson): Calls {
  const watch = (j.brain?.stats ?? []).filter((s) => s.role === "watch").length;
  const utts = uttsOf(j);
  return { watch, decide: j.brain?.decideStats ? j.brain.decideStats.length : null, utts, perUtt: utts ? watch / utts : NaN };
}
export function addCalls(xs: Calls[]): Calls {
  const watch = xs.reduce((a, x) => a + x.watch, 0);
  const utts = xs.reduce((a, x) => a + x.utts, 0);
  const ds = xs.map((x) => x.decide);
  return { watch, decide: ds.some((d) => d == null) ? null : (ds as number[]).reduce((a, d) => a + d, 0), utts, perUtt: utts ? watch / utts : NaN };
}
export const callsText = (c: Calls) => `watch ${c.watch} / decide ${c.decide ?? "–"} / 마디 ${c.utts} → 마디당 watch ${Number.isFinite(c.perUtt) ? c.perUtt.toFixed(2) : "–"}`;

// 1시간 비용 어림: 회의 중 두뇌(decide 포함)를 흘린 길이로 1시간까지 늘리고, Soniox $0.12/시간과 회의 끝 정리 한 번을 더한다 (정리는 길이에 비례하지 않는다고 봄)
export function hourCost(j: RunJson, endCost: number | null): { brain: number; soniox: number; end: number; total: number } | null {
  const min = (j.durationS ?? 0) / 60;
  if (!min) return null;
  const brain = ((j.cost ?? allStats(j).reduce((a, s) => a + (s.cost ?? 0), 0)) * 60) / min;
  const end = endCost ?? 0;
  return { brain, soniox: 0.12, end, total: brain + 0.12 + end };
}

// 멘토링 없이 짧은 판(부름, A, 실제 부름 클립)으로 1시간 비용 어림.
// 짧은 판은 부름이 몰려 있어 "마디당 비용 × 1시간 마디"로 늘리면 6~15배로 나온다 (11/10 기록으로 확인).
// 그래서 둘로 나눈다: 늘 도는 판단(watch·decide·summarize)은 마디당 비용 × 1시간 마디, 말하기(speak)와 확인(verify)은 한 번 비용 × 1시간 횟수.
// 1시간 마디 612, speak·verify 각 10번은 멘토링 15분 두 판(3a1695e, d1c46e0)에서: 마디 10.2/분, 15분에 2~3번씩.
// d1c46e0 짧은 판으로 $0.613, 같은 판 멘토링 어림 $0.675 (−9%). 3a1695e는 $0.673 대 $0.592 (+14%).
export const HOUR_MODEL = { utts: 612, speak: 10, verify: 10 };
const BACKGROUND = new Set(["watch", "decide", "summarize"]);
export function hourFromShort(runs: RunJson[], endCost: number | null, model = HOUR_MODEL) {
  const st = runs.flatMap(allStats);
  const utts = runs.reduce((a, j) => a + uttsOf(j), 0);
  if (!utts) return null;
  const sum = (f: (s: Stat) => boolean) => st.filter(f).reduce((a, s) => a + (s.cost ?? 0), 0);
  const per = (role: string) => {
    const n = st.filter((s) => s.role === role).length;
    return n ? sum((s) => s.role === role) / n : 0;
  };
  const background = (sum((s) => BACKGROUND.has(s.role)) / utts) * model.utts;
  const speak = per("speak") * model.speak;
  const verify = per("verify") * model.verify;
  const end = endCost ?? 0;
  const brain = background + speak + verify;
  return { background, speak, verify, brain, soniox: 0.12, end, total: brain + 0.12 + end };
}

export async function splitRun(file: string, opts: { db?: string; sonioxMin?: number } = {}) {
  const j = JSON.parse(fs.readFileSync(file, "utf8")) as RunJson;
  const minutes = (j.durationS ?? 0) / 60;
  const extra: Parameters<typeof splitStats>[2] = [];
  if (opts.db && j.sessionId) {
    const u = await endUsage(opts.db, j.sessionId);
    if (u) extra.push({ key: "회의 끝 정리 (processSession, 여러 호출 합)", ...u });
  }
  const sm = opts.sonioxMin ?? minutes;
  extra.push({ key: "받아쓰기 Soniox ($0.12/시간)", cost: (sm / 60) * 0.12, calls: 0 });
  return { minutes, split: splitStats(allStats(j), minutes, extra) };
}

if (process.argv[1]?.endsWith("cost-split.ts")) {
  const argv = process.argv.slice(2);
  const opt = (k: string) => {
    const i = argv.indexOf(`--${k}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  splitRun(argv[0], { db: opt("db"), sonioxMin: opt("soniox-min") ? Number(opt("soniox-min")) : undefined }).then(({ minutes, split }) => console.log(splitMarkdown(split, minutes)));
}
