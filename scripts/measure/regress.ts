// 통합 브랜치 정기 회귀 측정: HEAD가 바뀌었을 때만 npm run measure를 돌리고, docs/plan/status/measure.md 맨 위 "통합 회귀 기록" 표에 한 줄씩 쌓는다.
//   nohup npx tsx scripts/measure/regress.ts --every 60 --cap 8 &      (이 측정 체크아웃에서)
// - 판 번갈아: 홀수 판 = 짧은 판(부름, 시나리오 A, 실제 부름 17개), 짝수 판 = 실제 부름 대신 멘토링 15분 (한 판 약 $0.86)
// - --full: 판마다 짧은 판 + 멘토링 15분 (1시간 비용 어림이 멘토링에서 나온다, 한 판 약 $1.2)
// - 돈: docs/plan/status/measure-ledger.json의 누적에 판마다 잰 비용(회의 중 + 회의 끝 정리 + Soniox 어림)을 더한다. 다음 판까지 더해 cap을 넘으면 멈춘다
// - heavy 자리가 없거나 메모리가 모자라면(run.ts가 거절) 10분 뒤 다시
// - 앞 판보다 크게 나빠지면 그 줄에 **나빠짐** (아래 WORSE 기준)
// - 통합 폴더에는 아무것도 쓰지 않는다 (결과·DB 복사본은 이 체크아웃에)
import fs from "node:fs";
import path from "node:path";
import { execSync, spawnSync } from "node:child_process";
import { loadRuns } from "./summarize";
import { pct } from "./layers";

const argv = process.argv.slice(2);
const opt = (k: string, d: string) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : d;
};
const HERE = process.cwd();
const INT = path.resolve(opt("worktree", path.join(HERE, "..", "integration")));
const EVERY_MIN = Number(opt("every", "60"));
const CAP = Number(opt("cap", "8"));
const PER_RUN = Number(opt("per-run", "0.9"));
const STATUS = path.join(HERE, "docs", "plan", "status", "measure.md");
const LEDGER = path.join(HERE, "docs", "plan", "status", "measure-ledger.json");
const HEAD_MARK = "## 통합 회귀 기록";

type Ledger = { spent: number; runs: { at: string; head: string; cost: number; out: string; long: boolean }[] };
type RowM = { at: string; head: string; synth: number; real: number | null; ack: number; aOk: string; wakeOk: string; judge: number | null; cost: number; long: boolean; mentorCer?: number | null; perUtt?: number | null; perUttReal?: number | null; hour?: number | null; hourShort?: number | null; full?: boolean; roles?: { fire: [number, number]; hold: [number, number] } | null; docs?: boolean };
const FULL = argv.includes("--full");

// 이만큼 나빠지면 표시 (판마다 흔들리는 범위는 docs/plan/measure-limits.md: 대답 ±0.1초, 받침말 ±30ms, A 7~8/8)
export function worse(prev: RowM | null, cur: RowM): string[] {
  if (!prev) return [];
  const out: string[] = [];
  if (cur.synth - prev.synth > 300) out.push(`부름 대답 +${Math.round(cur.synth - prev.synth)}ms`);
  if (cur.real != null && prev.real != null && cur.real - prev.real > 400) out.push(`실제 대답 +${Math.round(cur.real - prev.real)}ms`);
  if (cur.ack - prev.ack > 150) out.push(`받침말 +${Math.round(cur.ack - prev.ack)}ms`);
  const num = (s: string) => Number(s.split("/")[0]);
  if (num(prev.aOk) - num(cur.aOk) >= 2) out.push(`A ${prev.aOk}→${cur.aOk}`);
  if (cur.wakeOk !== "–" && prev.wakeOk !== "–" && num(prev.wakeOk) - num(cur.wakeOk) >= 2) out.push(`실제 부름 ${prev.wakeOk}→${cur.wakeOk}`);
  if (cur.judge != null && prev.judge != null && prev.judge - cur.judge >= 0.3) out.push(`대답 점수 ${prev.judge}→${cur.judge}`);
  return out;
}

function readLedger(): Ledger {
  try {
    return JSON.parse(fs.readFileSync(LEDGER, "utf8")) as Ledger;
  } catch {
    return { spent: Number(opt("spent", "0")), runs: [] };
  }
}

function metrics(outDir: string, head: string, long: boolean): RowM & { costRaw: number } {
  const sum = JSON.parse(fs.readFileSync(path.join(outDir, "summary.json"), "utf8")) as { e2e: string[]; wake: string | null; inMeeting: number; endTotal: number; calls?: { perUtt: number }; callRows?: { name: string; c: { perUtt: number } }[]; hour?: { total: number } | null; hourShort?: { total: number } | null; roles?: { fire: [number, number]; hold: [number, number]; cost: number } | null; docs?: boolean };
  const runs = loadRuns(sum.e2e);
  const layers = runs.flatMap((r) => r.layers);
  const fs0 = (k: string) => layers.filter((l) => l.kind === k).map((l) => l.firstSound).filter((x): x is number => x != null);
  const A = sum.e2e.filter((f) => path.basename(f).startsWith("A-")).map((f) => JSON.parse(fs.readFileSync(f, "utf8")) as { checks: { ok: boolean }[] });
  let real: number | null = null;
  let wakeOk = "–";
  let judge: number | null = null;
  if (sum.wake) {
    const w = JSON.parse(fs.readFileSync(sum.wake, "utf8")) as { scores: { expect: string; ok: boolean; web: boolean; answerMs: number | null; judge?: { score: number } }[] };
    const calls = w.scores.filter((s) => s.expect !== "none");
    wakeOk = `${calls.filter((s) => s.ok).length}/${calls.length}`;
    const loc = w.scores.filter((s) => !s.web && s.answerMs != null).map((s) => s.answerMs!);
    real = loc.length ? pct(loc, 0.5) : null;
    const js = w.scores.filter((s) => s.judge).map((s) => s.judge!.score);
    judge = js.length ? Math.round((js.reduce((a, b) => a + b, 0) / js.length) * 100) / 100 : null;
  }
  const mentor = sum.e2e.find((f) => path.basename(f).startsWith("mentoring"));
  const mentorCer = mentor ? (JSON.parse(fs.readFileSync(mentor, "utf8")) as { cer?: number }).cer ?? null : undefined;
  // Soniox: 흘린 길이 어림 (짧은 판 약 5분, 멘토링 +15분) × $0.12/시간
  const soniox = ((sum.wake ? 5 : 2) + (mentor ? 15 : 0)) * (0.12 / 60);
  const num = (n: number | undefined) => (n != null && Number.isFinite(n) ? Math.round(n * 100) / 100 : null);
  const costRaw = sum.inMeeting + sum.endTotal + soniox + (sum.roles?.cost ?? 0);
  const d = new Date();
  const p2 = (n: number) => String(n).padStart(2, "0");
  return {
    at: `${p2(d.getMonth() + 1)}/${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`,
    head,
    synth: pct(fs0("answer"), 0.5),
    real,
    ack: pct(fs0("ack"), 0.5),
    aOk: A.length ? `${A[0].checks.filter((c) => c.ok).length}/${A[0].checks.length}` : "–",
    wakeOk,
    judge,
    cost: Math.round(costRaw * 1000) / 1000,
    long,
    mentorCer,
    perUtt: num(sum.calls?.perUtt),
    perUttReal: num(sum.callRows?.find((r) => r.name.startsWith("실제 부름"))?.c.perUtt),
    hour: sum.hour ? Math.round(sum.hour.total * 1000) / 1000 : null,
    hourShort: sum.hourShort ? Math.round(sum.hourShort.total * 1000) / 1000 : null,
    full: FULL,
    roles: sum.roles ? { fire: sum.roles.fire, hold: sum.roles.hold } : null,
    docs: !!sum.docs,
    costRaw,
  };
}

function rowLine(r: RowM, bad: string[], rel: string): string {
  const ms = (n: number | null) => (n == null || !Number.isFinite(n) ? "–" : `${Math.round(n)}`);
  const per = r.perUtt == null ? "–" : `${r.perUtt.toFixed(2)}${r.perUttReal != null ? ` (실제 부름 ${r.perUttReal.toFixed(2)})` : ""}`;
  return `| ${r.at} | ${r.head} | ${ms(r.synth)} | ${ms(r.real)} | ${ms(r.ack)} | ${r.aOk} | ${r.wakeOk} | ${r.judge ?? "–"} | ${per} | ${[r.hour != null ? `$${r.hour.toFixed(2)} (멘토링)` : "", r.hourShort != null ? `$${r.hourShort.toFixed(2)} (짧은 판)` : ""].filter(Boolean).join(", ") || "–"} | ${r.roles ? `꺼냄 ${r.roles.fire.join("/")}, 참음 ${r.roles.hold.join("/")}` : "–"} | $${r.cost.toFixed(3)} | ${r.long ? `멘토링 오류율 ${r.mentorCer != null ? (r.mentorCer * 100).toFixed(1) + "%" : "–"} · ` : ""}[결과](${rel})${bad.length ? ` **나빠짐: ${bad.join(", ")}**` : ""} |`;
}

const TABLE_HEAD = [
  HEAD_MARK,
  "",
  "`scripts/measure/regress.ts`가 통합 브랜치 HEAD가 바뀌면 약 60분마다 `npm run measure`를 돌려 한 줄씩 쌓는다. 실제 부름 칸이 –인 줄은 실제 부름 대신 멘토링 15분을 돈 판이다.",
  "",
  "| 시각 | HEAD | 부름 대답 첫 소리 (합성, ms) | 실제 부름 대답 (웹 없는 것, ms) | 받침말 (ms) | A 기대 행동 | 실제 부름 알아듣기 | 대답 점수 (0~2) | 마디당 watch (목표 1.1 이하) | 1시간 비용 어림 | 역할 대본 6개 역할 (꺼낼 때 / 참을 때) | 이 판 비용 | 메모 |",
  "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
];

function appendRow(line: string, note?: string) {
  let s = fs.readFileSync(STATUS, "utf8");
  if (!s.includes(HEAD_MARK)) {
    const i = s.indexOf("\n## ");
    s = s.slice(0, i + 1) + TABLE_HEAD.join("\n") + "\n\n" + s.slice(i + 1);
  }
  const start = s.indexOf(HEAD_MARK);
  const end = s.indexOf("\n## ", start + HEAD_MARK.length);
  const sec = s.slice(start, end === -1 ? undefined : end);
  const lines = sec.split("\n");
  // 표 마지막 줄 뒤에 넣는다
  let last = lines.map((l, i) => (l.startsWith("|") ? i : -1)).filter((i) => i >= 0).pop()!;
  lines.splice(last + 1, 0, line);
  last++;
  if (note) lines.splice(last + 1, 0, "", note);
  s = s.slice(0, start) + lines.join("\n") + (end === -1 ? "" : s.slice(end));
  fs.writeFileSync(STATUS, s);
}

function commit(msg: string, paths: string[]) {
  spawnSync("git", ["add", ...paths], { cwd: HERE });
  spawnSync("git", ["commit", "-q", "-m", `${msg}\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`], { cwd: HERE });
}

function lastRow(): RowM | null {
  const l = readLedger();
  const r = l.runs[l.runs.length - 1] as unknown as { row?: RowM } | undefined;
  return r?.row ?? null;
}

async function once(): Promise<"ran" | "same" | "busy" | "cap"> {
  // --commit: 이 커밋으로 고정해서 잰다 (없으면 통합 HEAD). run.ts가 그 커밋을 따로 떠서 돈다 (pin.ts)
  const head = opt("commit", "") ? execSync(`git rev-parse --short ${opt("commit", "")}`, { cwd: INT }).toString().trim() : execSync("git rev-parse --short HEAD", { cwd: INT }).toString().trim();
  const led = readLedger();
  const prevHead = led.runs[led.runs.length - 1]?.head;
  if (head === prevHead && !argv.includes("--again")) return "same"; // --again: 같은 커밋도 다시 (재는 방식을 바꿨을 때)
  // --need a,b: 이 커밋들이 통합 HEAD에 다 들어온 뒤에만 잰다 (예: 앞단 결정이 합쳐진 뒤)
  const need = opt("need", "").split(",").filter(Boolean);
  if (need.some((c) => spawnSync("git", ["merge-base", "--is-ancestor", c, "HEAD"], { cwd: INT }).status !== 0)) return "same";
  if (led.spent + PER_RUN > CAP) return "cap";
  const long = !argv.includes("--short") && (FULL || led.runs.length % 2 === 1); // 두 판에 한 번 멘토링 (--full이면 늘, --short면 안 함)
  const args = ["tsx", "scripts/measure/run.ts", "--worktree", INT, "--commit", head, "--port", opt("port", "3301"), "--voice-port", opt("voice-port", "8901"), ...(long ? ["--long", ...(FULL ? [] : ["--skip", "real-wake"])] : []), ...(opt("skip", "") ? ["--skip", opt("skip", "")] : []), ...(opt("wake-only", "") ? ["--wake-only", opt("wake-only", "")] : []), ...(opt("clip", "") || opt("mentor-clip", "") ? ["--clip", opt("clip", "") || opt("mentor-clip", "")] : [])];
  console.log(`[${new Date().toISOString()}] ${head} ${FULL ? "짧은 판 + 멘토링" : long ? "멘토링 판" : "짧은 판"} 시작`);
  const r = spawnSync("npx", args, { cwd: HERE, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const out = (r.stdout ?? "") + (r.stderr ?? "");
  const m = /→ (.+SUMMARY\.md)/.exec(out);
  if (!m) {
    if (/heavy 자리|메모리 여유/.test(out)) return "busy";
    appendRow(`| ${new Date().toISOString().slice(5, 16).replace("T", " ")} | ${head} | – | – | – | – | – | – | – | – | – | – | **측정 실패**: ${out.split("\n").filter((l) => /✕/.test(l)).slice(-1)[0]?.slice(0, 160) ?? "로그 확인"} |`);
    commit(`measure: 통합 회귀 실패 기록 (${head})`, [STATUS]);
    led.runs.push({ at: new Date().toISOString(), head, cost: 0, out: "", long });
    fs.writeFileSync(LEDGER, JSON.stringify(led, null, 1) + "\n");
    return "ran";
  }
  const outDir = path.dirname(m[1]);
  // 실제 부름은 이 체크아웃의 채점으로 다시 셈 (통합 폴더의 real-wake.ts가 옛것일 수 있다)
  if (fs.existsSync(path.join(outDir, "real-wake", "real-wake.json"))) spawnSync("npx", ["tsx", "scripts/measure/real-wake.ts", "--rescore", path.join(outDir, "real-wake")], { cwd: HERE });
  const row = metrics(outDir, head, long);
  // 견줄 앞 판: 짧은 판 몫(부름·A·실제 부름)은 실제 부름이 있는 판끼리, 멘토링만 판은 멘토링만 판끼리
  const prev = [...led.runs].reverse().map((x) => (x as unknown as { row?: RowM }).row).find((x) => x && (x.wakeOk !== "–") === (row.wakeOk !== "–") && !!x.docs === !!row.docs) ?? (row.docs ? null : lastRow()); // 장면 자료를 넣은 판(11/10 14시~)은 넣은 판끼리만
  const bad = worse(prev ?? null, row);
  const rel = path.relative(path.dirname(STATUS), m[1]);
  led.spent = Math.round((led.spent + row.costRaw) * 1000) / 1000;
  led.runs.push({ at: new Date().toISOString(), head, cost: row.cost, out: outDir, long, ...({ row } as object) });
  fs.writeFileSync(LEDGER, JSON.stringify(led, null, 1) + "\n");
  appendRow(rowLine(row, bad, rel), led.spent + PER_RUN > CAP ? `> 누적 비용 $${led.spent.toFixed(2)}: 다음 판을 돌리면 한도 $${CAP}를 넘어 정기 측정을 멈춘다.` : undefined);
  commit(`measure: 통합 회귀 ${head} ${bad.length ? "(나빠짐) " : ""}— 대답 ${Math.round(row.synth)}ms, 받침말 ${Math.round(row.ack)}ms, A ${row.aOk}, $${row.cost.toFixed(2)}`, [STATUS, LEDGER, path.relative(HERE, outDir)]);
  console.log(`  → ${row.synth}ms / ${row.ack}ms / A ${row.aOk} / 실제 ${row.wakeOk} / $${row.cost}${bad.length ? ` 나빠짐 ${bad.join(", ")}` : ""}`);
  return "ran";
}

async function main() {
  for (;;) {
    let res: Awaited<ReturnType<typeof once>>;
    try {
      res = await once();
    } catch (e) {
      console.error(e);
      res = "busy";
    }
    if (res === "ran" && argv.includes("--once")) return; // 한 판만 (확인 측정)
    if (res === "cap") {
      console.log(`[${new Date().toISOString()}] 한도에 닿아 멈춤`);
      if (!fs.readFileSync(STATUS, "utf8").includes("정기 측정 멈춤")) {
        appendRow(`| ${new Date().toISOString().slice(5, 16).replace("T", " ")} | – | – | – | – | – | – | – | – | – | – | – | **정기 측정 멈춤: 누적 $${readLedger().spent.toFixed(2)}, 한 판 더 돌리면 한도 $${CAP} 넘음** |`);
        commit("measure: 정기 회귀 측정 멈춤 (비용 한도)", [STATUS]);
      }
      return;
    }
    const waitMin = res === "busy" ? 10 : res === "same" ? 10 : EVERY_MIN;
    console.log(`[${new Date().toISOString()}] ${res} — ${waitMin}분 뒤 다시`);
    await new Promise((r) => setTimeout(r, waitMin * 60_000));
  }
}

if (process.argv[1]?.endsWith("regress.ts")) void main();
