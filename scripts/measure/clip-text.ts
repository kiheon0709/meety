// 구간을 글로 흘려 잰다 (11/10 지휘, 기헌 지적: 역할 판단 품질을 재는 데는 음성이 필요 없다).
// - 받아쓴 글: tests/fixtures/clips/<구간>.text.json — 음성 판(e2e-live) 기록에서 한 번 뜬 final(글, 시각, 화자). 판마다 받아쓰기 흔들림이 없다
//     npx tsx scripts/measure/clip-text.ts --extract <e2e-live 결과 json> --clip <구간>        (구간 시각으로 맞춰 뜬다, alignClip)
//     npx tsx scripts/measure/clip-text.ts --extract-whisper <segments.json> --clip <구간>      (음성 판이 없으면 Whisper 전사에서)
// - 흘리기: clip-replay-worker.ts를 고정 코드 폴더의 tsx로 띄워 구간을 동시에 돌린다 (run.ts --clip 기본. 음성으로는 --clip-voice)
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { alignClip, CLIP_DIR, prepareRoot, type SlotFixture } from "./roles";

export type TextFin = { t0: number; t1: number; text: string; speaker?: string; temp?: boolean };
export type ClipText = { source: string; tOffset: number; finals: TextFin[] };

const r2 = (n: number) => Math.round(n * 100) / 100;

// e2e-live 결과의 final → 구간 시각 (turns가 있으면 --settle로 밀린 만큼 당김). 빈 것만 뺀다.
// echo 표시(미티가 말하던 때 들어온 말)도 넣는다: e2e-live는 --echo 없이는 미티 소리를 마이크에 안 섞어, echo 표시가 붙은 것도 사람 말이다 (s3 테이크 8개 중 3개)
export function textFromRun(run: { tag?: string; finals: { t0: number; t1: number; text: string; echo?: boolean; speaker?: string; speaker_temp?: boolean }[] }, fx: SlotFixture, source: string): ClipText {
  const fins = run.finals.filter((f) => (f.text ?? "").trim());
  const al = fx.turns?.length ? alignClip(fins, fx.turns) : null;
  const off = al?.tOffset ?? 0;
  return {
    source,
    tOffset: r2(off),
    finals: fins
      .map((f) => ({ t0: r2(f.t0 - off), t1: r2(f.t1 - off), text: f.text, ...(f.speaker ? { speaker: f.speaker, temp: f.speaker_temp ?? /^화자 \d+$/.test(f.speaker) } : {}) }))
      .filter((f) => f.t1 > 0 && f.t0 < (fx.seconds ?? Infinity) + 2),
  };
}

// Whisper 전사 조각(start, end, text) → 구간 시각
export function textFromWhisper(segs: { start: number; end: number; text: string }[], fx: SlotFixture, source: string): ClipText {
  const s0 = fx.start ?? 0;
  const len = fx.seconds ?? Infinity;
  return { source, tOffset: 0, finals: segs.filter((x) => x.start >= s0 && x.start < s0 + len && x.text.trim()).map((x) => ({ t0: r2(x.start - s0), t1: r2(x.end - s0), text: x.text.trim() })) };
}

// e2e-live args에서 회의 설정 (스페이스, 강도, 참여도, 안건)
export function setupFromArgs(args: string[] = []) {
  const get = (k: string) => {
    const i = args.indexOf(`--${k}`);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const agenda = get("agenda")
    ?.split(";")
    .map((a) => {
      const [title, exp = ""] = a.split("=");
      return { title: title.trim(), expected: exp.split("|").map((x) => x.trim()).filter(Boolean) };
    });
  return { space: get("space-name"), intensity: get("intensity"), participation: get("participation") ? Number(get("participation")) : undefined, agenda };
}

export type TextResult = { name: string; durationS?: number; cost?: number; agent?: { at: number; ev: unknown }[]; finals?: unknown[]; brain?: unknown; error?: string };

// 구간들을 글로 흘린다. 결과는 구간마다 <out>/clip-<이름>-text.json (e2e-live 결과와 같은 꼴: agent, finals, brain, cost)
export async function runClipsText(o: { code: string; here: string; root: string; db: string; ingest?: string; clips: string[]; outDir: string; tempToBrain?: boolean }): Promise<{ files: string[]; wallS: number; results: TextResult[] }> {
  prepareRoot(o.root, o.code, o.db, o.ingest);
  const clips = o.clips.map((name) => {
    const fx = JSON.parse(fs.readFileSync(path.join(o.here, CLIP_DIR, `${name}.json`), "utf8")) as SlotFixture;
    const tx = JSON.parse(fs.readFileSync(path.join(o.here, CLIP_DIR, `${name}.text.json`), "utf8")) as ClipText;
    const st = setupFromArgs(fx.args);
    return { name, title: fx.title ?? "회의", participants: (fx.participants ?? "기헌").split(","), ...st, docs: !!o.ingest, finals: tx.finals, tempToBrain: !!o.tempToBrain };
  });
  fs.mkdirSync(o.outDir, { recursive: true });
  const job = path.join(o.outDir, "clips-text-job.json");
  const out = path.join(o.outDir, "clips-text-out.json");
  fs.writeFileSync(job, JSON.stringify({ code: o.code, clips, out }, null, 1));
  await new Promise<void>((resolve, reject) => {
    const p = spawn(path.join(o.code, "node_modules", ".bin", "tsx"), [path.join(o.here, "scripts", "measure", "clip-replay-worker.ts"), job], {
      cwd: o.root,
      env: { ...process.env, LIVE_LLM: "1", LIVE_AUTO_PROCESS: "0", GALPI_DB_PATH: path.join(o.root, "data", "ctxgit.db"), GALPI_INGEST_DIR: path.join(o.root, "data", "ingest"), GALPI_EMBED: "0", TSX_TSCONFIG_PATH: path.join(o.code, "tsconfig.json") },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let log = "";
    p.stdout.on("data", (b) => (log += b));
    p.stderr.on("data", (b) => (log += b));
    p.on("close", (code) => (fs.existsSync(out) ? resolve() : reject(new Error(`글로 흘리기 실패(${code}): ${log.slice(-600)}`))));
  });
  const res = JSON.parse(fs.readFileSync(out, "utf8")) as { wallS: number; results: TextResult[] };
  const files = res.results
    .filter((r) => !r.error)
    .map((r) => {
      const f = path.join(o.outDir, `clip-${r.name}-text.json`);
      fs.writeFileSync(f, JSON.stringify({ tag: `clip-${r.name}-text`, mode: "text", ...r }, null, 1));
      return f;
    });
  return { files, wallS: res.wallS, results: res.results };
}

if (process.argv[1]?.endsWith("clip-text.ts")) {
  const argv = process.argv.slice(2);
  const opt = (k: string) => {
    const i = argv.indexOf(`--${k}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const name = opt("clip");
  if (!name) throw new Error("--clip <구간>");
  const fx = JSON.parse(fs.readFileSync(path.join(CLIP_DIR, `${name}.json`), "utf8")) as SlotFixture;
  const src = opt("extract") ?? opt("extract-whisper");
  if (!src) throw new Error("--extract <e2e json> | --extract-whisper <segments json>");
  const rel = path.relative(process.cwd(), path.resolve(src));
  const tx = opt("extract") ? textFromRun(JSON.parse(fs.readFileSync(src, "utf8")), fx, rel) : textFromWhisper(JSON.parse(fs.readFileSync(src, "utf8")), fx, path.basename(src));
  const file = path.join(CLIP_DIR, `${name}.text.json`);
  fs.writeFileSync(file, JSON.stringify(tx, null, 1) + "\n");
  console.log(`${file}: final ${tx.finals.length}개, ${tx.tOffset}초 당김, 화자 표시 ${tx.finals.filter((f) => f.speaker).length}개`);
}
