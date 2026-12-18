// 회귀 측정 한 명령: npm run measure [-- 옵션]
// 음성 서버와 앱을 띄우고(복사본 DB), 부름 녹음·시나리오 A·실제 목소리 부름 시험셋을 돌려 표 하나로 낸다. 긴 판은 멘토링 15분도.
//
//   npm run measure                         짧은 판 (약 15분, 약 $0.8): 부름(맥 목소리) 1판, 시나리오 A 1판(회의 끝 정리까지), 실제 부름 17개
//   npm run measure -- --long               긴 판 (약 35분, 약 $1.3): + 멘토링 앞 15분 (받아쓰기 오류율 포함)
//   npm run measure -- --worktree ../integration   다른 폴더(통합 브랜치)의 코드로 띄우고 그 폴더의 측정 스크립트로 돈다
//   --repeat 3        부름·시나리오 A를 몇 판씩 (기본 1)
//   --rtt-ms 60       폰 왕복 지연 흉내
//   --skip real-wake,A,wake   빼고 돌기
//   --port 3201 --voice-port 8801   (기본 3201, 8801)
//   --recordings DIR  wake.wav·A-meeting.wav·mentoring-15m.wav를 찾을 폴더 (기본: 아래 RECORDING_DIRS에서 찾음)
//   --scenes-db FILE  상황별 스페이스가 든 DB (기본: competition-demo 워크트리의 data/scenes.db). 원본은 읽기만, 복사본으로 돈다
//   --no-slot         heavy 자리(.claude/heavy/slot-N)를 잡지 않음
// 결과: <폴더>/tests/e2e/results/measure-<시각>/SUMMARY.md, summary.json (+ 판마다 원래 결과)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execSync, spawn, type ChildProcess } from "node:child_process";
import { loadRuns, summarizeRuns } from "./summarize";
import { checkSceneDocs, sceneDocsLine } from "./scene-docs";
import { runClipsText } from "./clip-text";
import { headOf, pinTree } from "./pin";
import { actsMarkdown, alignClip, CLIP_DIR, clipOf, parseEval, roleActs, scoreSlots, speakerCheck, slotScoreMarkdown, type SlotFixture, roleRows, rolesMarkdown, rolesTotal, runRoles } from "./roles";
import { addCalls, callCounts, callsText, hourCost, hourFromShort, splitMarkdown, splitRun, type Calls } from "./cost-split";

const argv = process.argv.slice(2);
const opt = (k: string, d?: string) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : d;
};
const flag = (k: string) => argv.includes(`--${k}`);

// 결과와 DB 복사본은 명령을 친 폴더에 둔다 — --worktree 폴더(통합 브랜치)에는 아무것도 쓰지 않게
const HERE = process.cwd();
// 코드 고정 (pin.ts): --worktree 폴더의 커밋(--commit, 없으면 지금 HEAD)을 고정 폴더(.claude/pins/pin-<커밋>)에 떠서 그 폴더에서 서버와 측정 스크립트를 돌린다.
// 판 도중 --worktree 폴더가 바뀌어도 한 커밋 결과가 된다 (11/10 15:16 판 도중 통합이 바뀐 일). --no-pin이면 그 폴더 그대로
const SRC_ROOT = path.resolve(opt("worktree", process.cwd())!);
const PIN_SHA = SRC_ROOT !== HERE && !flag("no-pin") ? (opt("commit") ?? headOf(SRC_ROOT)) : null;
// 고정 폴더는 본 저장소의 .claude/pins/pin-<커밋> (heavy 자리와 같은 곳). 이 체크아웃의 tests 아래에 두면 vitest가 그 안 시험까지 읽는다
const PIN_BASE = path.resolve(execSync("git rev-parse --git-common-dir", { cwd: SRC_ROOT }).toString().trim(), "..", ".claude", "pins");
const ROOT = PIN_SHA ? pinTree(SRC_ROOT, PIN_SHA, PIN_BASE) : SRC_ROOT;
// 측정 스크립트(e2e-live, real-wake)를 어느 체크아웃 것으로 돌리나. 기본은 --worktree 폴더 것 (그 폴더의 화면 연결 코드로 재려고)
const SCRIPTS = path.resolve(opt("scripts", ROOT)!);
const MAIN = path.resolve(execSync("git rev-parse --git-common-dir", { cwd: ROOT }).toString().trim(), "..");
const WT = path.join(MAIN, ".claude", "worktrees");
const PORT = opt("port", "3201")!;
const VPORT = opt("voice-port", "8801")!;
const LONG = flag("long");
const REPEAT = Number(opt("repeat", "1"));
const RTT = opt("rtt-ms");
// --wake-only k-hello,k-perm: 실제 부름 클립 가운데 이것만 (real-wake.ts --only)
const WAKE_ONLY = opt("wake-only");
const SKIP = new Set((opt("skip", "") ?? "").split(",").filter(Boolean));
const RECORDING_DIRS = [opt("recordings"), path.join(ROOT, "voice", "recordings"), path.join(HERE, "voice", "recordings"), path.join(WT, "s2-voice-d3869e", "voice", "recordings"), path.join(WT, "s2-voice-d3869e", "voice", "recordings", "stable"), path.join(WT, "competition-demo-strategy-835b09", "voice", "recordings")].filter(Boolean) as string[];
// 장면 자료: scenes.db와 짝인 자료 저장소(이미 읽어 둔 사실과 캐시, 스페이스별 묶음 owners.json). 복사본을 앱에 준다.
// 통합 폴더의 자료 파일 내용이 캐시와 같으면 회의 시작 때 다시 읽어도 모델을 안 부른다 (11/10 일곱 개 모두 같음 확인). --no-docs면 자료 없이 (11/10 14시 전 판과 같게)
const DOCS = !flag("no-docs");
const SCENE_INGEST = opt("scenes-ingest", path.join(WT, "competition-demo-strategy-835b09", "data", "ingest"))!;
const SCENES = opt("scenes-db", path.join(WT, "competition-demo-strategy-835b09", "data", "scenes.db"))!;
const PY = process.env.VOICE_PYTHON ?? [path.join(ROOT, "voice", ".venv", "bin", "python"), path.join(WT, "s2-voice-d3869e", "voice", ".venv", "bin", "python")].find((p) => fs.existsSync(p));

const p2 = (n: number) => String(n).padStart(2, "0");
const d = new Date();
const STAMP = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}`;
const TAG = SRC_ROOT === HERE ? "" : `-${path.basename(SRC_ROOT)}`;
const OUT = path.join(HERE, "tests", "e2e", "results", `measure-${STAMP}${TAG}${LONG ? "-long" : ""}${RTT ? `-rtt${RTT}` : ""}`);
const DB = path.join(HERE, "data", `measure-${STAMP}${TAG}.db`);
const INGEST = path.join(HERE, "tests", ".tmp", `ingest-${STAMP}${TAG}`); // 장면 자료 저장소 복사본 (git 무시)

function die(msg: string): never {
  console.error(`✕ ${msg}`);
  process.exit(1);
}
function find(name: string): string | undefined {
  for (const dir of RECORDING_DIRS) if (fs.existsSync(path.join(dir, name))) return path.join(dir, name);
  return undefined;
}

// ── 시작 전 확인 ─────────────────────────────────────────
if (!fs.existsSync(path.join(SCRIPTS, "scripts", "measure", "real-wake.ts"))) die(`${SCRIPTS}에 측정 스크립트(scripts/measure)가 없어요. 측정 브랜치를 합치거나 --scripts로 측정 체크아웃을 주세요`);
if (!PY) die("음성 서버 파이썬이 없어요 (VOICE_PYTHON)");
if (DOCS && !fs.existsSync(path.join(SCENE_INGEST, "owners.json"))) die(`장면 자료 저장소가 없어요: ${SCENE_INGEST} (--scenes-ingest, 자료 없이 재려면 --no-docs)`);
if (!fs.existsSync(SCENES)) die(`상황별 스페이스 DB가 없어요: ${SCENES} (--scenes-db)`);
if (!fs.existsSync(path.join(ROOT, ".env.local"))) die(`${ROOT}/.env.local이 없어요 (키)`);
const wakeWav = find("wake.wav");
const aWav = find("A-meeting.wav") && fs.existsSync(path.join(path.dirname(find("A-meeting.wav")!), "A-meeting.turns.json")) ? find("A-meeting.wav") : undefined;
const mentorWav = find("mentoring-15m.wav");
if (!SKIP.has("wake") && !wakeWav) die("wake.wav를 못 찾았어요 (--recordings)");
if (!SKIP.has("A") && !aWav) die("A-meeting.wav(+turns.json)를 못 찾았어요 (--recordings)");
if (LONG && !mentorWav) die("mentoring-15m.wav를 못 찾았어요 (--recordings)");
// --clip c1-schedule,s2-take (예전 이름 --mentor-clip): 구간(tests/fixtures/clips/<이름>.json)의 기대 자리와 견준다.
// 기본은 글로 흘린다(clip-text.ts): <이름>.text.json의 받아쓴 글을 두뇌에 바로, 구간을 동시에. 음성 서버, Soniox, 앱 서버를 안 띄운다.
// --clip-voice면 예전처럼 녹음(voice/recordings의 wav)을 e2e-live로 실제 속도로 흘린다(회의 끝 정리는 안 부름).
// 값(모델만): 11/10 음성 판 구간 회의 중 $0.02~0.13 (6분 멘토링 $0.07~0.11, 2분 테이크 $0.02~0.13 — 웹 검색과 1:1 대답이 크다)
const CLIP_VOICE = flag("clip-voice");
const MENTOR_CLIPS = (opt("clip", "") || opt("mentor-clip", "") || "").split(",").filter(Boolean).map((name) => {
  const file = path.join(HERE, CLIP_DIR, `${name}.json`);
  if (!fs.existsSync(file)) die(`구간이 없어요: ${file}`);
  const fx = JSON.parse(fs.readFileSync(file, "utf8")) as SlotFixture;
  if (!CLIP_VOICE) {
    if (!fs.existsSync(path.join(HERE, CLIP_DIR, `${name}.text.json`))) die(`구간 글이 없어요: ${name}.text.json (clip-text.ts --extract로 뜨거나 --clip-voice)`);
    return { name, fx, wav: "" };
  }
  const wav = fx.wav ? find(fx.wav) : undefined;
  if (!wav) die(`구간 녹음을 못 찾았어요: ${fx.wav} (voice/recordings, --recordings)`);
  return { name, fx, wav };
});
// 서버(음성 서버 + 앱)가 필요한 단계가 하나도 없으면 heavy 자리도 안 잡고 서버도 안 띄운다 (글로 흘리는 구간, 역할 대본은 같은 프로세스)
const NEED_SERVERS = !SKIP.has("wake") || !SKIP.has("A") || !SKIP.has("real-wake") || LONG || (MENTOR_CLIPS.length > 0 && CLIP_VOICE);
if (NEED_SERVERS) try {
  const free = Number(/free percentage: (\d+)%/.exec(execSync("memory_pressure").toString())?.[1]);
  if (free < 25) die(`메모리 여유 ${free}% — 25% 밑이면 무거운 실행을 안 해요`);
} catch {
  /* memory_pressure 없는 곳 */
}

// heavy 자리 (같은 맥에서 음성 서버+앱 두 벌까지)
let slot: string | null = null;
if (NEED_SERVERS && !flag("no-slot")) {
  for (const s of ["slot-1", "slot-2"]) {
    try {
      fs.mkdirSync(path.join(MAIN, ".claude", "heavy", s));
      slot = path.join(MAIN, ".claude", "heavy", s);
      // 누가 잡았는지 owner에 적는다 (다른 세션도 이 파일을 본다). 풀 때 결과 폴더로 옮긴다
      fs.writeFileSync(path.join(slot, "owner"), `1번 측정 (${path.basename(HERE)}) ${new Date().toISOString()} pid ${process.pid}: npm run measure, 앱 ${PORT}, 음성 서버 ${VPORT}, 코드 ${ROOT}\n`);
      break;
    } catch {
      /* 차 있음 */
    }
  }
  if (!slot) die("heavy 자리가 둘 다 차 있어요 (.claude/heavy/slot-1, slot-2). 나중에 다시");
}

let servers: ChildProcess | null = null;
function cleanup() {
  if (servers && servers.exitCode == null) {
    try {
      process.kill(-servers.pid!, "SIGTERM");
    } catch {
      /* 이미 끝남 */
    }
  }
  if (slot) {
    try {
      // owner(다른 세션이 쓴 것 포함)는 지우지 않고 결과 폴더로 옮긴 뒤 자리를 푼다
      fs.mkdirSync(OUT, { recursive: true });
      for (const f of fs.readdirSync(slot)) fs.renameSync(path.join(slot, f), path.join(OUT, `heavy-${path.basename(slot)}-${f}.txt`));
      fs.rmdirSync(slot);
    } catch {
      /* 이미 없음 */
    }
    slot = null;
  }
}
process.on("exit", cleanup);
process.on("SIGINT", () => process.exit(130));
process.on("SIGTERM", () => process.exit(143));

function run(args: string[], env: Record<string, string> = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn("npx", ["tsx", ...args], { cwd: SCRIPTS, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    p.stdout.on("data", (b) => (out += b));
    p.stderr.on("data", (b) => (out += b));
    p.on("close", (code) => {
      const m = /^json: (.+)$/m.exec(out);
      if (m) resolve(path.resolve(SCRIPTS, m[1].trim()));
      else reject(new Error(`${args.join(" ")} 실패(${code}): ${out.slice(-500)}`));
    });
  });
}

async function startServers() {
  const log = path.join(OUT, "servers.log");
  const fd = fs.openSync(log, "a");
  servers = spawn("bash", ["scripts/meeting.sh"], {
    cwd: ROOT,
    detached: true, // 프로세스 묶음째 끈다
    stdio: ["ignore", fd, fd],
    // MEETING_DOCS는 빈 값: meeting.sh가 같은 목록을 모든 스페이스에 다시 묶지 않게 (장면별 묶음은 INGEST의 owners.json에 이미 있다)
    env: { ...process.env, PORT, VOICE_PORT: VPORT, VOICE_PYTHON: PY!, GALPI_SOURCE_DB: SCENES, MEETING_DB: DB, MEETING_DOCS: "", MEETING_FRESH: "1", ...(DOCS ? { GALPI_INGEST_DIR: INGEST } : {}) },
  });
  for (let i = 0; i < 600; i++) {
    const s = fs.readFileSync(log, "utf8");
    if (/준비됐어요/.test(s)) return;
    if (servers.exitCode != null) die(`서버를 못 띄웠어요 (meeting.sh 끝남). 로그: ${log}\n${s.slice(-600)}`);
    await new Promise((r) => setTimeout(r, 1000));
  }
  die(`서버가 10분 안에 안 떴어요. 로그: ${log}`);
}

// 회의 끝 정리(processSession)가 끝나면 sessions.usage_json에 비용이 남는다 — 그 회의의 정리 비용
async function endCost(sessionIds: string[]): Promise<{ id: string; cost: number | null }[]> {
  if (!sessionIds.length) return [];
  const { default: Database } = await import("better-sqlite3");
  const out: { id: string; cost: number | null }[] = [];
  for (const id of sessionIds) {
    let cost: number | null = null;
    for (let i = 0; i < 120 && cost == null; i++) {
      const db = new Database(DB, { readonly: true, fileMustExist: true });
      const r = db.prepare("SELECT status, usage_json FROM sessions WHERE id = ?").get(id) as { status: string; usage_json: string | null } | undefined;
      db.close();
      if (r?.usage_json) cost = (JSON.parse(r.usage_json) as { cost_usd: number }).cost_usd;
      else await new Promise((res) => setTimeout(res, 2000));
    }
    out.push({ id, cost });
  }
  return out;
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  console.log(`측정 ${LONG ? "긴" : "짧은"} 판 → ${OUT}\n코드: ${ROOT} (${execSync("git log --oneline -1", { cwd: ROOT }).toString().trim()})${SCRIPTS !== ROOT ? `\n측정 스크립트: ${SCRIPTS}` : ""}`);
  const t0 = Date.now();
  // 자료를 다시 읽어야 하면(파일이 바뀌어 캐시 없음) 돈이 든다 → 미리 알린다
  const docsNote = DOCS ? sceneDocsLine(checkSceneDocs(SCENE_INGEST, ROOT)) : "";
  if (DOCS) {
    console.log(`장면 자료: ${docsNote}`);
    fs.cpSync(SCENE_INGEST, INGEST, { recursive: true });
  }
  if (NEED_SERVERS) {
    await startServers();
    console.log(`서버 준비 (${Math.round((Date.now() - t0) / 1000)}초)`);
  }
  const common = ["--brain", `http://127.0.0.1:${PORT}`, "--voice", `ws://127.0.0.1:${VPORT}/ws`, ...(RTT ? ["--rtt-ms", RTT] : [])];
  const env = { LIVE_LLM: "1", GALPI_DB_PATH: DB };
  const raw = path.join(OUT, "e2e");
  const docsArg = ["--docs", DOCS ? "all" : "none"]; // 통합 폴더 e2e-live가 옛것(기본 current-plan)이어도 같게 돌도록 늘 준다
  const e2e: string[] = [];
  const errors: string[] = [];
  const step = async (name: string, f: () => Promise<void>) => {
    const s = Date.now();
    try {
      await f();
      console.log(`  ✓ ${name} (${Math.round((Date.now() - s) / 1000)}초)`);
    } catch (e) {
      errors.push(`${name}: ${(e as Error).message.slice(0, 300)}`);
      console.log(`  ✕ ${name}: ${(e as Error).message.slice(0, 200)}`);
    }
  };
  // 실제 부름 먼저 (지연과 대답 품질이 가장 중요해서, 돈 한도로 중간에 멈춰도 남게)
  let wake: string | null = null;
  if (!SKIP.has("real-wake")) await step("실제 부름 17개", async () => void (wake = await run(["scripts/measure/real-wake.ts", "--judge", ...(WAKE_ONLY ? ["--only", WAKE_ONLY] : []), "--out", path.join(OUT, "real-wake"), ...common], env)));
  for (let i = 0; i < REPEAT; i++) {
    // 부름(맥 목소리): 판마다 회의 끝 정리는 안 부른다 (비용은 시나리오 A에서 한 번 잰다)
    if (!SKIP.has("wake")) await step(`부름 ${i + 1}`, async () => void e2e.push(await run(["scripts/e2e-live.ts", "--free", "--no-end", "--wav", wakeWav!, "--title", "팀 회의", "--out", raw, ...docsArg, ...common], env)));
    if (!SKIP.has("A")) await step(`시나리오 A ${i + 1}`, async () => void e2e.push(await run(["scripts/e2e-live.ts", "--wav", aWav!, "--out", raw, ...docsArg, ...common], env)));
  }
  // 팀원 역할 일곱 개: 역할별 대본을 통합 폴더 live-eval로 (서버 없이 같은 프로세스, 한 번 약 $0.22 어림, roles.ts ROLES_COST_EST). --skip roles로 뺀다
  let rolesFile: string | null = null;
  if (!SKIP.has("roles"))
    await step("역할 대본", async () => {
      const f = await runRoles({ code: ROOT, root: path.join(HERE, "tests", ".tmp", `roles-${STAMP}`), db: SCENES, ingest: DOCS ? SCENE_INGEST : undefined });
      fs.mkdirSync(path.join(OUT, "roles"), { recursive: true });
      rolesFile = path.join(OUT, "roles", path.basename(f));
      fs.renameSync(f, rolesFile);
    });
  if (LONG) {
    const ref = path.join(ROOT, "docs", "mentoring", "2026-10-29-멘토링-전사.md");
    await step("멘토링 15분", async () => void e2e.push(await run(["scripts/e2e-live.ts", "--free", "--wav", mentorWav!, "--participants", "재훈,기헌,태은,지호", "--title", "멘토링", "--out", raw, ...docsArg, ...(fs.existsSync(ref) ? ["--ref", ref] : []), ...common], env)));
  }
  // 구간: 글로 (기본, 동시에) 또는 음성으로 (--clip-voice, 하나씩)
  const textFiles: string[] = [];
  let textWall: number | null = null;
  if (MENTOR_CLIPS.length && !CLIP_VOICE)
    await step(`구간 ${MENTOR_CLIPS.length}개 글로`, async () => {
      const r = await runClipsText({ code: ROOT, here: HERE, root: path.join(HERE, "tests", ".tmp", `clips-${STAMP}`), db: SCENES, ingest: DOCS ? SCENE_INGEST : undefined, clips: MENTOR_CLIPS.map((c) => c.name), outDir: raw });
      textFiles.push(...r.files);
      textWall = r.wallS;
      for (const x of r.results.filter((x) => x.error)) errors.push(`구간 ${x.name}: ${x.error}`);
    });
  if (CLIP_VOICE) for (const c of MENTOR_CLIPS)
    await step(`구간 ${c.name}`, async () => void e2e.push(await run(["scripts/e2e-live.ts", "--free", "--no-end", "--wav", c.wav, "--participants", c.fx.participants ?? "재훈,기헌,태은,지호", "--title", c.fx.title ?? "멘토링", ...(c.fx.args ?? []), "--out", raw, ...docsArg, ...common], env)));

  // ── 모으기 ──
  const runs = loadRuns(e2e);
  const sessions = e2e.map((f) => JSON.parse(fs.readFileSync(f, "utf8")) as { tag: string; checks?: { name: string; ok: boolean }[]; cost?: number | null; cer?: number; sessionId?: string | null });
  const sessionIds = sessions.map((s) => s.sessionId).filter((x): x is string => typeof x === "string");
  const ends = await endCost([...new Set(sessionIds)]);
  const A = sessions.filter((s) => s.tag?.startsWith("A-"));
  const mentor = sessions.find((s) => s.tag?.startsWith("mentoring-15m"));
  // 두뇌 호출 기록이 있는 판(멘토링, 시나리오 A)은 역할·모델별로 쪼갠다
  const splits: string[] = [];
  for (const f of e2e) {
    const tag = path.basename(f, ".json");
    if (!/^(mentoring|A-)/.test(tag)) continue;
    try {
      const { minutes, split } = await splitRun(f, { db: DB });
      if (split.rows.length > 1) splits.push(`### ${tag}`, "", splitMarkdown(split, minutes));
    } catch {
      /* 옛 결과(brain 기록 없음) */
    }
  }
  const wj = wake ? (JSON.parse(fs.readFileSync(wake, "utf8")) as { scores: unknown[] }) : null;
  const wmd = wake ? fs.readFileSync(path.join(path.dirname(wake), "real-wake.md"), "utf8") : "";
  const firstTable = wmd.split("\n\n").find((b) => b.startsWith("| 잰 것")) ?? "";
  const textCost = textFiles.reduce((a, f) => a + ((JSON.parse(fs.readFileSync(f, "utf8")) as { cost?: number }).cost ?? 0), 0);
  const inMeeting = textCost + sessions.reduce((a, s) => a + (s.cost ?? 0), 0) + ((wj as { scores: { cost: number | null }[] } | null)?.scores.reduce((a, s) => a + (s.cost ?? 0), 0) ?? 0);
  const endTotal = ends.reduce((a, e) => a + (e.cost ?? 0), 0);
  // 판단 호출 수 (마디당 watch, 목표 1.1 이하): 부름·A·멘토링 결과와 실제 부름 클립마다의 결과(real-wake/raw)
  const rawWake = wake ? path.join(path.dirname(wake), "raw") : null;
  const groups: { name: string; files: string[] }[] = [
    { name: "부름 (맥 목소리)", files: e2e.filter((f) => !/^(A-|mentoring)/.test(path.basename(f))) },
    { name: "시나리오 A", files: e2e.filter((f) => path.basename(f).startsWith("A-")) },
    { name: "실제 부름 클립 합", files: rawWake && fs.existsSync(rawWake) ? fs.readdirSync(rawWake).filter((f) => f.endsWith(".json")).map((f) => path.join(rawWake, f)) : [] },
    { name: "멘토링 (15분, 구간)", files: e2e.filter((f) => clipOf(f)) },
    { name: "구간 (글로 흘림)", files: textFiles },
  ].filter((g) => g.files.length);
  const callRows: { name: string; c: Calls }[] = groups.map((g) => ({ name: g.name, c: addCalls(g.files.map((f) => callCounts(JSON.parse(fs.readFileSync(f, "utf8"))))) }));
  const calls = addCalls(callRows.map((r) => r.c));
  // 1시간 비용 어림: 멘토링 15분 판이 있을 때만 (회의 중 두뇌를 1시간으로 늘림 + Soniox + 회의 끝 정리 한 번)
  const mentorFile = e2e.find((f) => clipOf(f) === "15m");
  const hour = mentorFile ? hourCost(JSON.parse(fs.readFileSync(mentorFile, "utf8")), ends.find((e) => e.id === mentor?.sessionId)?.cost ?? null) : null;
  // 멘토링 없이도: 짧은 판(부름, A, 실제 부름 클립)으로 나눠 어림 (cost-split.ts hourFromShort, 회의 끝 정리는 A 판 것)
  const shortFiles = groups.filter((g) => !g.name.startsWith("멘토링") && !g.name.startsWith("구간")).flatMap((g) => g.files);
  const aSession = sessions.find((s) => s.tag?.startsWith("A-"))?.sessionId;
  const hourShort = shortFiles.length ? hourFromShort(shortFiles.map((f) => JSON.parse(fs.readFileSync(f, "utf8"))), ends.find((e) => e.id === aSession)?.cost ?? null) : null;
  const rolesEval = rolesFile ? parseEval(fs.readFileSync(rolesFile, "utf8")) : null;
  const rolesRowsV = rolesEval ? roleRows(rolesEval) : null;
  const roles = rolesEval && rolesRowsV ? { ...rolesTotal(rolesRowsV), cost: rolesEval.cost ?? 0, file: rolesFile, rows: rolesRowsV } : null;
  // 멘토링 판(15분, 구간)마다: 역할별로 한 일, 기대 자리와 견줌 (tests/fixtures/clips/<구간>.json, 이 체크아웃 것)
  const mentorRuns = [...e2e, ...textFiles]
    .filter((f) => clipOf(f))
    .map((f) => {
      const j = JSON.parse(fs.readFileSync(f, "utf8")) as { tag: string; cer?: number; cost?: number | null; agent?: Parameters<typeof scoreSlots>[0]; finals?: { at?: number; t0: number; t1: number; text: string; speaker?: string }[] };
      const clip = clipOf(f);
      const fxFile = clip ? path.join(HERE, CLIP_DIR, `${clip}.json`) : "";
      const fx = fxFile && fs.existsSync(fxFile) ? (JSON.parse(fs.readFileSync(fxFile, "utf8")) as SlotFixture) : null;
      // --settle로 밀린 시각을 turns로 맞춰 당긴다 (alignClip). turns가 없으면 그대로
      const al = fx?.turns?.length ? alignClip(j.finals ?? [], fx.turns) : null;
      const agent = (j.agent ?? []).map((a) => ({ ...a, at: (a.at ?? 0) - (al?.atShift ?? 0) * 1000 }));
      const finals = (j.finals ?? []).map((f) => ({ ...f, t0: f.t0 - (al?.tOffset ?? 0) }));
      return { clip, tag: j.tag, cer: j.cer, cost: j.cost, stoppedAt: (j as { stoppedAt?: number }).stoppedAt, text: (j as { mode?: string }).mode === "text", durationS: (j as { durationS?: number }).durationS, acts: roleActs(agent), fx, align: al, slots: fx ? scoreSlots(agent, fx) : null, speakers: fx?.turns?.length ? speakerCheck(finals, fx.turns) : null };
    });
  const md = [
    `# 회귀 측정 ${STAMP}${LONG ? " (긴 판)" : ""}${RTT ? ` · 폰 왕복 ${RTT}ms` : ""}`,
    "",
    `- 코드: \`${ROOT}\` ${execSync("git log --oneline -1", { cwd: ROOT }).toString().trim()}${PIN_SHA ? ` (\`${SRC_ROOT}\`의 ${PIN_SHA}를 고정해 돌림${headOf(SRC_ROOT) !== headOf(ROOT) ? `. 판 도중 그 폴더가 ${headOf(SRC_ROOT)}로 바뀌었지만 이 판은 ${headOf(ROOT)}다` : ""})` : ""}`,
    ...(SCRIPTS !== ROOT ? [`- 측정 스크립트: \`${SCRIPTS}\` ${execSync("git log --oneline -1", { cwd: SCRIPTS }).toString().trim()}`] : []),
    `- 걸린 시간 ${Math.round((Date.now() - t0) / 60000)}분, 맥 ${os.cpus()[0]?.model ?? ""}, 같은 맥의 다른 일 영향 있음`,
    DOCS
      ? `- 회의 자료: 장면 자료 (스페이스마다 묶인 것 전부, \`${path.relative(MAIN, SCENE_INGEST)}\` 복사본). 5조는 meety-plan, pivot 결정, 제출 안내, 산책일기는 s1-interview, 온결은 s2-ads-oct. ${docsNote}`
      : "- 회의 자료: 없음 (--no-docs). 실제 부름 r1-share(9명, 사진)와 r2-rate(2.3%)의 들어갈 것은 장면 자료에 있어, 이 판에선 회의 기록에 없으면 못 맞힌다.",
    ...(errors.length ? ["", "## ⚠️ 실패", "", ...errors.map((e) => `- ${e}`)] : []),
    "",
    "## 말 끝 → 첫 소리 (부름 녹음, 시나리오 A)",
    "",
    summarizeRuns(runs),
    ...(A.length ? ["## 시나리오 A 기대 행동", "", ...A.map((s) => `- ${s.tag}: ${s.checks?.filter((c) => c.ok).length}/${s.checks?.length}${s.checks?.some((c) => !c.ok) ? ` (틀림: ${s.checks.filter((c) => !c.ok).map((c) => c.name.split(" ")[0]).join(", ")})` : ""}`), ""] : []),
    ...(wake ? ["## 실제 목소리 부름 (tests/fixtures/real-wake)", "", firstTable, "", `자세히: ${path.relative(ROOT, path.join(path.dirname(wake), "real-wake.md"))}`, ""] : []),
    ...(roles && rolesRowsV ? ["## 팀원 역할 일곱 개 (역할별 대본, live-eval 같은 프로세스)", "", rolesMarkdown(rolesRowsV, { aOk: A[0] ? `${A[0].checks?.filter((c) => c.ok).length}/${A[0].checks?.length}` : undefined, cost: roles.cost, file: path.relative(OUT, rolesFile!) })] : []),
    ...mentorRuns.flatMap((m) => [
      `## ${m.clip === "15m" ? "멘토링 15분" : `구간 ${m.clip}${m.fx?.kind ? ` (${m.fx.kind})` : ""}`}`,
      "",
      `- ${m.clip === "15m" ? `받아쓰기 글자 오류율 ${Number.isFinite(m.cer) ? `${((m.cer ?? 0) * 100).toFixed(1)}%` : "–"}, ` : ""}회의 중 두뇌 비용 $${(m.cost ?? 0).toFixed(3)}`,
      "",
      "미티가 한 일, 역할별:",
      "",
      actsMarkdown(m.acts),
      ...((m as { stoppedAt?: number }).stoppedAt != null ? [`- **예산(CLIP_BUDGET)에 닿아 구간 ${(m as { stoppedAt?: number }).stoppedAt}초에서 흘리기를 멈췄다.** 그 뒤 자리는 안 쟀다`, ""] : []),
      ...(m.text ? [`- 글로 흘림 (받아쓴 글 \`${CLIP_DIR}/${m.clip}.text.json\`, 음성 서버와 Soniox 없이), 구간 ${m.durationS != null ? `${Math.round(m.durationS)}초` : "–"}${textWall != null ? `, 구간 전부 동시에 ${Math.round(textWall)}초` : ""}`, ""] : []),
      ...(m.slots && m.fx ? [`기대 자리와 견줌${m.align ? ` (시각을 ${m.align.atShift.toFixed(1)}초 당김, 사람 말 ${m.align.matched}개로 맞춤)` : ""}:`, "", slotScoreMarkdown(m.slots, m.fx)] : []),
      ...(m.fx?.turns?.length ? [m.speakers ? `화자: final ${m.speakers.total}개 가운데 ${m.speakers.labeled}개에 화자 표시, 사람 말 ${m.speakers.turns}개 가운데 ${m.speakers.matched}개를 찾아 ${m.speakers.correct}개 맞음 (임시 화자 → 실제: ${Object.entries(m.speakers.map).map(([a, b]) => `${a}=${b}`).join(", ")})` : "화자: final에 화자 표시가 없다 (조용한 멤버, 갈등 구조가 켜질 수 없음)", ""] : []),
    ]),
    ...(callRows.length ? ["## 판단 호출 수 (watch는 partial 미리 판단 포함, 목표 마디당 1.1 이하)", "", "| 판 | 호출 |", "| --- | --- |", ...callRows.map((r) => `| ${r.name} | ${callsText(r.c)} |`), `| **합** | ${callsText(calls)} |`, ""] : []),
    ...(splits.length ? ["## 비용 쪼개기 (역할 · 모델)", "", ...splits, ""] : []),
    ...(hourShort ? [`1시간 비용 어림 (짧은 판으로, 멘토링 결과와 ±15%): 늘 도는 판단 $${hourShort.background.toFixed(3)} + 말하기 $${hourShort.speak.toFixed(3)} + 확인 $${hourShort.verify.toFixed(3)} + Soniox $0.120 + 회의 끝 정리 $${hourShort.end.toFixed(3)} = **$${hourShort.total.toFixed(3)}** (추정, 1시간 마디 612·말하기 10번·확인 10번 가정)`, ""] : []),
    ...(hour ? [`1시간 비용 어림 (멘토링으로): 회의 중 두뇌 $${hour.brain.toFixed(3)} + Soniox $${hour.soniox.toFixed(3)} + 회의 끝 정리 $${hour.end.toFixed(3)} = **$${hour.total.toFixed(3)}** (추정)`, ""] : []),
    "## 비용",
    "",
    `- 회의 중 두뇌: $${inMeeting.toFixed(3)}`,
    `- 회의 끝 정리: $${endTotal.toFixed(3)} (${ends.map((e) => `${e.id} ${e.cost == null ? "못 읽음" : `$${e.cost.toFixed(3)}`}`).join(", ") || "없음"})`,
    ...(roles ? [`- 역할 대본: $${roles.cost.toFixed(3)}`] : []),
    `- 합계 $${(inMeeting + endTotal + (roles?.cost ?? 0)).toFixed(3)} + Soniox (음성 서버 로그 servers.log 아래 data/meeting-logs)`,
    "",
  ].join("\n");
  fs.writeFileSync(path.join(OUT, "SUMMARY.md"), md);
  fs.writeFileSync(path.join(OUT, "summary.json"), JSON.stringify({ stamp: STAMP, root: ROOT, long: LONG, rtt: RTT ? Number(RTT) : 0, e2e, wake, ends, inMeeting, endTotal, calls, callRows, hour, hourShort, roles, mentorRuns: mentorRuns.map((m) => ({ clip: m.clip, acts: m.acts, slots: m.slots?.roles ?? null, speakers: m.speakers })), docs: DOCS, clipMode: MENTOR_CLIPS.length ? (CLIP_VOICE ? "voice" : "text") : null, textWall, errors }, null, 1));
  console.log("\n" + md);
  console.log(`→ ${path.join(OUT, "SUMMARY.md")}`);
  cleanup();
  process.exit(errors.length ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  cleanup();
  process.exit(2);
});
