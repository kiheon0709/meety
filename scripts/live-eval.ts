// 모델 시나리오 채점 (같은 프로세스에서 두뇌를 직접 부른다 — Next 서버가 필요 없다).
//   LIVE_LLM=1 npx tsx scripts/live-eval.ts                  기본 묶음(A·B·변형 3·결정 바꾸기·실제 근거·오탐 2·부름) 각 3회
//   LIVE_LLM=1 npx tsx scripts/live-eval.ts --only A,P --repeat 1
//   LIVE_LLM=1 npx tsx scripts/live-eval.ts --only M        멘토링 71분 (긴 실제 대화, 빠르게)
//   LIVE_LLM=1 npx tsx scripts/live-eval.ts --only RF,RS    실제 녹음 받아쓰기 71분(빠르게) · 오탐 났던 구간(실제 시각대로)
//   LIVE_CACHE=1 …                                           같은 입력이면 모델을 다시 안 부름 (지연 숫자는 의미 없음)
//   LIVE_FAKE_LLM=1 npx tsx scripts/live-eval.ts --only OG1  가짜 모델로 (밖으로 안 나감, 돈 0. 도구와 출력 꼴, 예산 멈춤만 확인. LIVE_LLM 없이 돈다)
// 대본 목록은 tests/live/manifest.json 하나다 (이름 → 파일, 역할, 꺼낼 때/참을 때, 깨짐). 대본을 더하면 거기에만 적는다.
//   --only 이름,이름 | roles(여섯 역할 대본) | default(어긋남과 부르면 답하기) | all(둘 다, 안 주면 이것) | role:<역할>
//   --manifest <파일>    목록을 하나 더 읽는다 (홀드아웃. 파일 경로는 그 목록이 있는 폴더 기준). 이름이 저장소 목록과 겹치면 더한 목록의 대본이 그 이름을 갖는다 (저장소 것은 <이름>@dev)
//   --split dev|holdout  roles, default, all, role:이 고르는 쪽 (기본 dev). 결과의 opts.split은 고른 대본이 실제로 어느 쪽인지로 적는다
//                        홀드아웃 대본이 든 판은 보고서(md)를 tests/live/results가 아니라 --json 옆(없으면 그 목록 폴더의 results)에 쓰고, 화면에는 미티가 한 말을 찍지 않는다
//   --watch <이름>       watch 모델을 하나로 덮는다 (실험용). 안 주면 제품과 같은 라우팅 줄로 돈다
//   --json <파일>        계약(docs/pipeline/contracts/eval-format.md 3절)의 meety.eval.v1 꼴로도 쓴다. 대본 하나가 끝날 때마다 덮어쓴다
//   --budget <달러>      판을 시작하기 전에, 지금까지 쓴 돈에 판 평균 값을 더해 이 값을 넘으면 멈춘다. 그때까지의 JSON에 "aborted": "budget"을 적고 3으로 끝난다
//   모델 키가 없거나 틀려 두뇌 판단이 꺼진 판이 나오면 거기서 멈추고 "aborted": "brain_down"을 적고 4로 끝난다 (조용했던 것이 참은 것으로 세어지지 않게)
//   --include-broken     목록에 깨짐(broken)으로 적혔거나 자료가 안 묶인 대본도 돌린다 (기본은 까닭을 찍고 건너뛰어 "안 쟀다"로 남긴다)
// DB는 data/ctxgit.db를 tests/.tmp/live-eval.db로 복사해서 쓴다(원본엔 안 씀). 결과는 tests/live/results/eval-<시각>.md
import "./env";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const FAKE = process.env.LIVE_FAKE_LLM === "1";
if (!FAKE && process.env.LIVE_LLM !== "1") {
  console.error("모델을 부르는 채점이라 LIVE_LLM=1일 때만 돌아요.");
  process.exit(1);
}
const ROOT = process.cwd();
const dbCopy = process.env.LIVE_EVAL_DB ?? path.join(ROOT, "tests", ".tmp", "live-eval.db"); // 동시에 두 채점을 돌리면 서로 다른 파일로
fs.mkdirSync(path.dirname(dbCopy), { recursive: true });
for (const f of [dbCopy, `${dbCopy}-wal`, `${dbCopy}-shm`]) fs.rmSync(f, { force: true });
fs.copyFileSync(path.join(ROOT, "data", "ctxgit.db"), dbCopy);
process.env.GALPI_DB_PATH = dbCopy;
process.env.LIVE_AUTO_PROCESS = "0";

const args = process.argv.slice(2);
const opt = (name: string, def: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};

// 긴 판: 한 번만 돌리고, 시간순 대신 긴 회의 메모를 남긴다. 읽는 법이 이름마다 달라(아래 load) 이름으로 가른다
const LONG = new Set(["M", "M2", "R", "RF", "RS"]);

async function main() {
  const { parseScenario, parseLongTranscript, lintScenario } = await import("../src/lib/live/scenario");
  const meeting = await import("../src/lib/live/meeting");
  const llm = await import("../src/lib/live/llm");
  const docs = await import("../src/lib/live/docs");
  const { getDb } = await import("../src/lib/db");
  const lib = await import("./live-lib");
  const { ROLE_MODELS, roleOverride } = await import("../src/lib/live/models");
  const { ROUTES, routeOf, usableChain } = await import("../src/lib/ai/routes");
  const { meetyRoleOf } = await import("../src/server/usage");
  // 호출이 어느 미티 역할 몫인가: 두뇌가 단 표시(stat.meety)가 있으면 그것, 없으면 라우팅 줄로 어림
  const tagOf = lib.meetyTagger((st) => meetyRoleOf(st));
  // 대본 목록 (저장소 것 + --manifest로 더한 것)
  const extraManifests = args.flatMap((a, i) => (a === "--manifest" && args[i + 1] ? [args[i + 1]] : []));
  const manifest = lib.loadManifest({ extra: extraManifests });
  for (const w of manifest.warnings) console.warn(w);
  // 읽는 법이 따로 있는 판(M, R, AV …)은 저장소 목록에 그 이름으로 적힌 대본뿐이다. 더한 목록(홀드아웃)에 같은 이름이 있어도 보통 대본으로 읽는다
  const baseKey = (n: string) => {
    const r = manifest.refs.get(n);
    return r && r.manifest === manifest.base ? r.key : "";
  };
  const isLong = (n: string) => LONG.has(baseKey(n));

  // watch 모델 바꿔 보기 (P1 실험): --watch haiku | haiku-think | sonnet
  const WATCH_VARIANTS: Record<string, typeof ROLE_MODELS.watch> = {
    haiku: ROLE_MODELS.watch,
    "haiku-think": { provider: "anthropic", model: "claude-haiku-5-5", effort: "low", hedgeMs: 1300 },
    sonnet: { provider: "anthropic", model: "claude-sonnet-5-5", thinkingOff: "between_tools", effort: "low", hedgeMs: 1800 },
  };
  const watchVariant = opt("watch", "haiku");
  if (!WATCH_VARIANTS[watchVariant]) throw new Error(`모르는 --watch: ${watchVariant}`);
  // --watch를 줬을 때만 덮는다. 덮으면 watch는 그 모델 하나로만 돌아서(예비 모델과 다음 모델로 넘기기가 없다) 제품과 다른 것을 재게 된다.
  // 12/8 전에는 --watch가 없어도 늘 덮었다 (제품은 routes.ts의 watch 줄 전체로 돈다)
  const watchGiven = args.includes("--watch");
  if (watchGiven) ROLE_MODELS.watch = WATCH_VARIANTS[watchVariant];

  const only = opt("only", "").split(",").filter(Boolean);
  const allRoles = args.includes("--all-roles");
  const dial = opt("participation", "") === "" ? undefined : Number(opt("participation", ""));
  const rolesMod = await import("../src/lib/live/roles");
  const { ROLE_KINDS } = rolesMod;
  const splitAsked = args.includes("--split") ? opt("split", "dev") : undefined;
  const split = splitAsked ?? "dev";
  const names = lib.selectNames(manifest, only, split);
  if (!names.length) throw new Error(`돌릴 대본이 없어요 (--only ${only.join(",") || "all"}, --split ${split})`);
  const includeBroken = args.includes("--include-broken");
  const budget = opt("budget", "") === "" ? undefined : Number(opt("budget", ""));
  if (budget !== undefined && !Number.isFinite(budget)) throw new Error(`--budget은 달러 숫자여야 해요: ${opt("budget", "")}`);
  const jsonOut = opt("json", "");
  const repeat = Number(opt("repeat", names.some(isLong) ? "1" : "3"));
  if (!Number.isInteger(repeat) || repeat < 1) throw new Error(`--repeat는 1 이상의 정수여야 해요: ${opt("repeat", "")}`);
  // --partials: partial 선판단을 켜고 실제 시각 재생(RS 등)에 받아쓰기 중간 결과를 흘린다 (다이얼 7 이상에서만 쓰임)
  const partials = args.includes("--partials");
  const soloRun = args.includes("--solo"); // 참석자를 첫 사람 하나로 — 1:1로 돌려 보기
  if (partials) meeting.TIMING.partialEnabled = true;
  const soniox = args.includes("--soniox");
  const runOpts = { soniox, speed: Number(opt("speed", "2")), patience: Number(opt("patience", "4000")), pauseMs: Number(opt("pause", "1200")), loose: dial !== undefined, partials };

  // 가짜 모델 (LIVE_FAKE_LLM=1): 밖으로 안 나가고, 출력 꼴에 맞는 가장 작은 값으로 답한다 (scripts/fake-llm.ts minimal). 미티는 거의 조용하다.
  // 품질이 아니라 도구, 출력 꼴, 호출 수 세기, 예산 멈춤을 돈 없이 본다. LIVE_FAKE_COST=0.01이면 호출마다 그만큼 든 것으로 친다
  if (FAKE) {
    const { minimal } = await import("./fake-llm");
    const { z } = await import("zod");
    const fakeCost = Number(process.env.LIVE_FAKE_COST ?? "0");
    llm.setLlm((async (role, input) => {
      const out = input.schema ? input.schema.parse(minimal(z.toJSONSchema(input.schema, { io: "input", unrepresentable: "any" }) as Record<string, unknown>)) : "가짜 모델이에요.";
      const text = typeof out === "string" ? out : JSON.stringify(out);
      input.onText?.(text);
      return { text, out, stat: { role, model: "fake", ms: 0, firstTokenMs: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: fakeCost } };
    }) as typeof llm.call);
  }
  // 같은 입력이면 다시 안 부르는 캐시 (LIVE_CACHE=1)
  else if (process.env.LIVE_CACHE === "1") {
    const dir = path.join(ROOT, "tests", ".tmp", "live-cache");
    fs.mkdirSync(dir, { recursive: true });
    llm.setLlm((async (role, input) => {
      const key = crypto.createHash("sha256").update(JSON.stringify([role, ROLE_MODELS[role].model, input.system, input.user, !!input.strict])).digest("hex").slice(0, 32);
      const file = path.join(dir, `${key}.json`);
      if (fs.existsSync(file)) {
        const hit = JSON.parse(fs.readFileSync(file, "utf8"));
        input.onText?.(hit.text);
        const out = input.schema ? (input.strict ? hit.out : input.schema.parse(JSON.parse(hit.text.slice(hit.text.indexOf("{"), hit.text.lastIndexOf("}") + 1)))) : hit.text;
        return { text: hit.text, out, stat: { ...hit.stat, ms: 0, firstTokenMs: 0, cost: 0 } };
      }
      const r = await llm.direct(role, input);
      fs.writeFileSync(file, JSON.stringify({ text: r.text, out: input.strict ? r.out : undefined, stat: r.stat }));
      return r;
    }) as typeof llm.call);
  }

  const space = getDb().prepare(`SELECT id FROM spaces WHERE is_demo = 1 AND name LIKE '%5조%' ORDER BY created_at LIMIT 1`).get() as { id: string } | undefined;
  if (!space) throw new Error("예시 스페이스가 없어요 (npm run seed && npm run process)");
  const myDocs = docs.docsForSpace(space.id);

  // 같은 프로세스 드라이버
  const inProcess = (): import("./live-lib").Driver => {
    let m: import("../src/lib/live/meeting").Meeting;
    const events: import("./live-lib").Got[] = [];
    let unsub = () => {};
    return {
      events,
      async start(sc, docIds) {
        // 역할: 대본에 "- roles:"가 있으면 그것만, 없으면(어긋남 대본) 어긋남만 — --all-roles면 두뇌 기본값(반드시 넷)
        const roles = allRoles ? undefined : Object.fromEntries(ROLE_KINDS.map((k) => [k, (sc.roles ?? ["conflict"]).includes(k)]));
        // --participation N: 대본의 강도 대신 참여도 다이얼로 (판단 리듬·채널을 바꿔 채점)
        m = meeting.startMeeting({ spaceId: space.id, title: sc.title, agenda: sc.agenda, intensity: sc.intensity, participants: soloRun ? sc.participants.slice(0, 1) : sc.participants, docIds, ...(roles ? { roles } : {}), ...(sc.budget !== undefined ? { budget: { voicePer10Min: sc.budget } } : {}), ...(sc.mode ? { mode: sc.mode } : {}), ...(dial !== undefined ? { participation: dial } : {}) });
        unsub = meeting.subscribe(m, (ev) => events.push({ at: Date.now(), ev }));
      },
      templatesReady: () => m.templatesReady,
      async utter(u) {
        meeting.onUtterance(m, u);
      },
      async gap(afterId, ms) {
        meeting.onGap(m, afterId, ms);
      },
      async partial(id, text, stable) {
        meeting.onPreAnswer(m, id, text, stable);
        void meeting.onPartial(m, id, text, stable).catch(() => {});
      },
      async speech() {
        meeting.onSpeechStart(m);
      },
      end: () => meeting.endMeeting(m),
      async snapshot() {
        return meeting.snapshot(m) as unknown as import("./live-lib").Snap;
      },
      close: () => unsub(),
    };
  };

  const out: string[] = [];
  const summary: string[] = [];
  const stageRows: import("./live-lib").StageRow[] = [];
  const allSnaps: import("./live-lib").Snap[] = [];
  const answerRows: string[] = [];
  const planRows: { name: string; run: number; judged: number; said: number; perMin: number }[] = [];
  const voiceRows: ({ name: string; run: number; partials: boolean } & import("./live-lib").VoiceTiming)[] = [];
  let total = 0;
  const started = Date.now();

  // M2: 멘토링 전사를 두 번 이어 붙여 2시간 상당
  // 예전에 current-plan 자료를 맥락으로 주던 판(RF, RS, WV): 지금 스페이스에 안 묶여 있으면 자료 없이 돈다고 알린다
  const planDocs = (name: string) => {
    const ids = myDocs.filter((d) => d.id.startsWith("current-plan")).map((d) => d.id);
    if (!ids.length) console.warn(`${name}: current-plan 자료가 이 스페이스에 묶여 있지 않아 자료 없이 돌려요`);
    return ids;
  };
  const load = (name: string) => {
    const ref = manifest.refs.get(name);
    if (!ref) throw new Error(`모르는 묶음: ${name}`);
    const file = ref.file;
    const raw = fs.readFileSync(ref.path, "utf8");
    // R: 실제 녹화 받아쓰기 원문(화자 없음) 그대로 — 미티가 조용해야 정답
    const key = baseKey(name);
    if (key === "R") {
      const finals = (JSON.parse(raw) as { finals: { text: string; speaker?: string }[] }).finals.filter((u) => u.text.trim());
      const sc = { title: "실제 녹화 받아쓰기 15분", participants: ["멘토", "기헌", "태은", "지호"], intensity: "high" as const, agenda: [], wantsDocs: false, docHints: [], lines: finals.map((u) => ({ speaker: u.speaker ?? "?", text: u.text, expects: [] })) };
      return { file, sc, docIds: [] as string[], opts: { ...runOpts, fast: true } };
    }
    // RF: S7 실제 녹음 E2E(70.7분)의 final 전부, 그 실행과 같게 강도 중·기획 문서 · RS: 그중 오탐이 났던 980~1180초를 실제 시각대로
    // AV: 시나리오 A 녹음(A-meeting.wav)을 S2 음성 서버(partial.stable 있음)에 실제로 흘린 이벤트 그대로 — S2 voice/recordings/stable/
    // WV: 부름 녹음(wake.wav, "미티야 지난주에 뭐 정했었지?" 등)을 S2 음성 서버에 흘린 이벤트 그대로 — 부름 → 첫 소리 재기
    if (key === "WV") {
      const voice = raw.split("\n").filter(Boolean).map((l) => JSON.parse(l) as import("./live-lib").VoiceEv);
      const finals = voice.filter((e): e is Extract<import("./live-lib").VoiceEv, { type: "final" }> => e.type === "final" && "t1" in e);
      const sc = { title: "부름 실제 음성 (음성 서버 이벤트 재생)", participants: ["기헌", "태은", "준영", "지호"], intensity: "mid" as const, agenda: [], wantsDocs: true, docHints: [], lines: finals.map((f) => ({ speaker: "?", text: f.text, expects: [] })) };
      const docIds = planDocs(name);
      return { file, sc, docIds, opts: { ...runOpts, voice } };
    }
    if (key === "AV") {
      const voice = raw.split("\n").filter(Boolean).map((l) => JSON.parse(l) as import("./live-lib").VoiceEv);
      const aRef = [...manifest.refs.values()].find((r) => r.manifest === manifest.base && r.key === "A");
      if (!aRef) throw new Error("AV는 저장소 목록의 A 대본이 있어야 돌아요");
      const a = parseScenario(fs.readFileSync(aRef.path, "utf8"));
      const finals = voice.filter((e): e is Extract<import("./live-lib").VoiceEv, { type: "final" }> => e.type === "final" && "t1" in e);
      const sc = { ...a, title: "시나리오 A 실제 음성 (음성 서버 이벤트 재생)", lines: finals.map((f) => ({ speaker: "?", text: f.text, expects: [] })) };
      const docIds = a.docHints.flatMap((h) => myDocs.filter((d) => d.path.includes(h) || d.id.includes(h)).map((d) => d.id));
      return { file, sc, docIds, opts: { ...runOpts, voice } };
    }
    if (key === "RF" || key === "RS") {
      const all = (JSON.parse(raw) as { finals: { t0: number; t1: number; text: string }[] }).finals;
      const finals = key === "RS" ? all.filter((u) => u.t0 >= 980 && u.t0 < 1180) : all;
      const lines = finals.map((u) => ({ speaker: "?", text: u.text, expects: [], t0: u.t0, t1: u.t1 }));
      const sc = { title: key === "RF" ? "실제 녹음 받아쓰기 71분" : "실제 녹음 받아쓰기 980~1180초", participants: ["기헌", "준영", "태은", "지호"], intensity: "mid" as const, agenda: [], wantsDocs: true, docHints: [], lines };
      const docIds = planDocs(name);
      return { file, sc, docIds, opts: key === "RF" ? { ...runOpts, fast: true } : { ...runOpts, real: true } };
    }
    const long = key === "M" || key === "M2";
    // 못 읽은 기대 줄(역할 이름 오타 등)이 있으면 돈을 쓰기 전에 멈춘다: 그 칸이 조용히 사라져 안 잰 것이 재진 것처럼 보인다.
    // 고칠 쪽이 아닌 대본(홀드아웃)은 줄 글을 찍지 않는다
    if (!long) {
      const bad = lintScenario(raw);
      if (bad.length) throw new Error(`${name}: 못 읽은 기대 줄 ${bad.length}개 — ${bad.map((b) => `${b.row}번째 줄${ref.split === "dev" ? ` "${b.raw.slice(0, 60)}"` : ""}: ${b.problems.join(", ")}`).join(" / ")}`);
    }
    const sc = long ? parseLongTranscript(key === "M2" ? `${raw}\n${raw}` : raw, { limit: Number(opt("limit", "0")) }) : parseScenario(raw);
    if (key === "M2") sc.title = "긴 실제 회의 (멘토링 ×2, 약 2시간)";
    const docIds = sc.docHints.flatMap((h) => myDocs.filter((d) => d.path.includes(h) || d.id.includes(h)).map((d) => d.id));
    // 참을 때 대본인데 그 역할의 hold 줄이 없으면 대본 전체를 그 역할의 hold 한 칸으로 채점한다 (계약 1절)
    // 대본에 적힌 역할만 켜고 돌릴 때(--all-roles 없이)는 켠 역할을 채점에 알린다: 꺼 둔 역할의 참을 칸은 세지 않는다 (아래 inProcess.start와 같은 규칙)
    // 역할을 다 켜고 돌릴 때도 다이얼이 끈 역할(예: 강도 low에서 피드백, 갈등 구조, 제안)은 나설 수가 없다. 그 역할의 참을 칸도 세지 않는다 (제품 기본값 그대로: roles를 안 주면 다이얼이 정한다)
    const onAtDial = (): string[] => {
      const d = rolesMod.dialFrom({ participation: dial, mode: sc.mode, intensity: sc.intensity });
      const on = rolesMod.resolveRoles(rolesMod.profileOf(d.participation), undefined);
      return ROLE_KINDS.filter((k) => on[k]);
    };
    const scored = { ...runOpts, holdRoles: lib.holdRolesOf(ref), rolesOn: allRoles ? onAtDial() : (sc.roles ?? ["conflict"]) };
    return { file, sc, docIds, opts: long ? { ...scored, fast: true } : scored };
  };

  // 돌릴 것과 안 돌릴 것을 먼저 가른다 (모르는 이름은 여기서 바로 알린다). 안 돌린 대본은 까닭과 함께 남아 그 역할이 "안 쟀다"가 된다
  type Loaded = ReturnType<typeof load>;
  type Job = { name: string; ref: import("./live-lib").ScenarioRef; x?: Loaded; skipped?: string; runs: { r: import("./live-lib").RunResult; ms: number }[] };
  const jobs: Job[] = names.map((name) => {
    const ref = manifest.refs.get(name);
    if (!ref) throw new Error(`모르는 묶음: ${name}`);
    if (ref.status === "broken" && !includeBroken) return { name, ref, skipped: `깨짐: ${ref.why ?? "까닭이 안 적혀 있음"}`, runs: [] };
    const x = load(name);
    if (x.sc.wantsDocs && x.sc.docHints.length && !x.docIds.length && !includeBroken) return { name, ref, skipped: `자료 없음: 대본이 바라는 자료(${x.sc.docHints.join(", ")})가 이 스페이스에 묶여 있지 않음`, runs: [] };
    return { name, ref, x, runs: [] };
  });
  for (const j of jobs) if (j.skipped) console.log(`${j.name}: 건너뜀 (안 쟀다) — ${j.skipped}`);
  const live = jobs.filter((j): j is Job & { x: Loaded } => !!j.x);
  const timed = async (x: Loaded) => {
    const t = Date.now();
    const r = await lib.runScenario(x.sc, inProcess(), x.docIds, x.opts);
    r.startedAt = t; // 호출 기록(callLog)의 시작 시각 바탕 (H33)
    return { r, ms: Date.now() - t };
  };
  // 예산: 판을 시작하기 전에 본다. 넘을 것 같으면 멈추고 그때까지의 결과를 쓴다
  // 중간에 멈춘 까닭. budget: 예산에 닿음 (끝 코드 3). brain_down: 모델 키 문제로 두뇌 판단이 꺼진 판이 나옴 (끝 코드 4).
  // 판단이 꺼진 판은 미티가 끝까지 조용해서 참을 칸이 전부 "바르게 참음"으로 나온다. 잰 것이 아니므로 더 돌리지 않고 결과에 표시한다
  let aborted: false | "budget" | "brain_down" = false;
  let downWhy = "";
  const stopWhy = () => (aborted === "brain_down" ? `두뇌 판단이 꺼져(${downWhy}) 못 돌림` : `예산 $${budget}에 닿아 못 돌림`);
  let ranRuns = 0;
  const git = lib.gitState();
  const routes = Object.fromEntries(
    (Object.keys(ROUTES) as (keyof typeof ROUTES)[]).map((name) => {
      const ov = (roleOverride as Partial<Record<string, import("../src/lib/live/models").ModelChoice>>)[name];
      if (ov) return [name, [ov.id ?? `${ov.provider}:${ov.model}`]]; // 덮은 역할은 그 모델 하나로만 부른다 (--watch)
      const route = routeOf(name);
      const usable = usableChain(route).map((m) => m.id);
      return [name, usable.length ? usable : route.chain];
    }),
  );
  const evalJson = () =>
    lib.buildEvalJson({
      head: git.head,
      dirty: git.dirty,
      at: new Date().toISOString(),
      // split은 고른 대본이 실제로 어느 쪽인지로 적는다 (--split 없이 홀드아웃 이름만 골라도 holdout)
      opts: { repeat, allRoles, participation: dial ?? null, cache: process.env.LIVE_CACHE === "1", split: lib.splitOf(jobs.map((j) => j.ref), splitAsked) },
      routes,
      promptHash: lib.promptHash(),
      scenarios: jobs.map((j) => ({ ref: j.ref, lines: j.x?.sc.lines.length ?? 0, runs: j.runs, ...(j.skipped ? { skipped: j.skipped } : {}) })),
      ms: Date.now() - started,
      tagOf,
      ...(aborted ? { aborted } : {}),
    });
  const writeJson = () => {
    if (!jsonOut) return;
    fs.mkdirSync(path.dirname(path.resolve(jsonOut)), { recursive: true });
    fs.writeFileSync(path.resolve(jsonOut), JSON.stringify(evalJson(), null, 1));
  };
  // --concurrent: 묶음들을 회차마다 동시에 돌린다 (회의 여러 개가 한 서버에서 섞이지 않는지)
  const concurrent = args.includes("--concurrent");
  const pre = new Map<string, { r: import("./live-lib").RunResult; ms: number }[]>();
  let preCost = 0;
  if (concurrent) {
    for (let k = 0; k < repeat; k++) {
      // 한 회차를 통째로 시작하기 전에 예산을 본다 (대본 수만큼의 판이 같이 돈다)
      if (lib.overBudget(budget, preCost, k * live.length, live.length)) {
        aborted = "budget";
        break;
      }
      const rs = await Promise.all(live.map((j) => timed(j.x)));
      live.forEach((j, i) => (pre.get(j.name) ?? pre.set(j.name, []).get(j.name)!).push(rs[i]));
      preCost += rs.reduce((a, x) => a + x.r.snap.cost, 0);
    }
  }

  for (const job of jobs) {
    const { name } = job;
    if (!job.x) {
      summary.push(`| ${name} | ${path.basename(job.ref.file, ".md")} | 안 돌림 | – | – | – | – |`);
      continue;
    }
    if (aborted && !concurrent) {
      job.skipped = stopWhy();
      summary.push(`| ${name} | ${path.basename(job.ref.file, ".md")} | 안 돌림 | – | – | – | – |`);
      continue;
    }
    const { file, sc } = job.x;
    const hush = job.ref.split !== "dev"; // 고칠 쪽이 아닌 대본(홀드아웃): 화면에는 수만 찍는다 (미티가 한 말에 대본 내용이 비친다)
    const results: import("./live-lib").RunResult[] = [];
    for (let k = 0; k < repeat; k++) {
      if (aborted === "brain_down" && !concurrent) break;
      if (concurrent ? !pre.get(name)?.[k] : lib.overBudget(budget, total, ranRuns)) {
        if (!aborted) aborted = "budget";
        console.log(`예산 $${budget}에 닿아 멈춰요 (지금까지 $${total.toFixed(4)}, ${ranRuns}판). ${name} ${k + 1}회차부터 안 돌림`);
        break;
      }
      const run = concurrent ? pre.get(name)![k] : await timed(job.x);
      const r = run.r;
      job.runs.push(run);
      const down = lib.brainDown(r);
      if (down) {
        if (aborted !== "brain_down") console.log(`두뇌 판단이 꺼진 판이에요 (${down}: 모델 키를 확인하세요). 미티가 조용했던 것은 참은 것이 아니라 못 돈 것이라 이 결과는 잰 것이 아니에요. 여기서 멈춰요 (${name} ${k + 1}회차)`);
        aborted = "brain_down";
        downWhy = down;
      }
      ranRuns++;
      results.push(r);
      total += r.snap.cost;
      allSnaps.push(r.snap);
      stageRows.push(...lib.stages(name, k + 1, r.snap));
      const s = lib.runSummary(r);
      console.log(`${name} ${k + 1}회차: 맞힘 ${s.hit}/${s.total} 오탐 ${s.offense} 추가카드 ${s.cards}${s.holds ? ` 바르게 참음 ${s.held}/${s.holds}` : ""}${r.checklistOk === undefined ? "" : ` 체크리스트 ${r.checklistOk ? "맞음" : "다름"}`} 말로 끼어듦 ${r.speaks}${partials ? ` 미리 생각 ${r.drafts.thinking}(거둠 ${r.drafts.dropped}, final보다 ${r.drafts.leadMs.map((x) => (x / 1000).toFixed(1)).join("/") || "—"}초 앞)` : ""} · $${r.snap.cost.toFixed(4)} (누적 $${total.toFixed(3)})`);
      if (r.voice) {
        const sec = (x?: number) => (x === undefined ? "—" : (x / 1000).toFixed(2));
        const rel = (x: number | undefined, base: number) => (x === undefined ? "—" : ((x - base) / 1000).toFixed(2));
        for (const v of r.voice) console.log(`  #${v.uttId} 말 끝 ${sec(v.speechEnd)} · final ${sec(v.final)} · draft ${rel(v.draft, v.final)} · queued ${rel(v.queued, v.final)} · ${v.actType ?? "행동 없음"} ${rel(v.act, v.final)} (final 기준 초)${v.reused ? " · partial 이어씀" : ""}`);
        voiceRows.push(...r.voice.map((v) => ({ name, run: k + 1, partials, ...v })));
      }
      // 이 판의 보고서 줄 (대답까지, 먼저 꺼내기, 1:1, partial). 판의 제목(runSection) 뒤에 붙인다.
      // 예전에는 제목보다 먼저 out에 넣어 앞 판 제목 아래에 찍혔다 (H33)
      const extra: string[] = [];
      // 부름·1:1 대답: 그 말을 보낸 때부터 받침말·prepare·대답(speak)까지 (초)
      {
        const rows: string[] = [];
        for (const c of r.snap.cands.filter((x) => x.kind === "answer" || x.kind === "ack")) {
          const sent = r.lineSentAt[c.uttId - 1];
          const ev = (type: string) => lib.findEv(r, c.actionId, type);
          const sp = ev("speak");
          const pre = ev("prepare");
          const endAt = r.speechEndAt?.get(c.uttId);
          if (sent && sp) rows.push(`#${c.uttId} ${c.kind} ${((sp - sent) / 1000).toFixed(2)}${pre ? ` (prepare ${((pre - sent) / 1000).toFixed(2)})` : ""}${endAt ? ` [말 끝부터 ${((sp - endAt) / 1000).toFixed(2)}]` : ""}`);
        }
        if (rows.length) {
          console.log(`  대답까지(초): ${rows.join(" · ")}`);
          extra.push(`대답까지(초, 말 보낸 때부터): ${rows.join(" · ")}`, "");
          answerRows.push(...rows.map((x) => `${name} ${k + 1}회차 ${x}`));
        }
      }
      // 먼저 꺼내기: 꺼낸 말·NONE·접음·중복 막음, 분당
      if (r.snap.planLog?.length) {
        const pl = r.snap.planLog;
        const said = pl.filter((x) => x.text && !x.note);
        const mins = Math.max(0.5, (r.lineSentAt.at(-1)! - r.lineSentAt[0]) / 60000);
        const tags = [...new Set(said.map((x) => x.tag))].map((t) => `${t} ${said.filter((x) => x.tag === t).length}`).join("·");
        const line = `먼저 꺼내기: 판단 ${pl.length} → 꺼냄 ${said.length}${tags ? ` (${tags})` : ""} · NONE ${pl.filter((x) => x.tag === "NONE").length} · 접음 ${pl.filter((x) => x.note?.includes("접음")).length} · 중복 막음 ${pl.filter((x) => x.note?.includes("이미 꺼낸")).length} · 분당 ${(said.length / mins).toFixed(2)}`;
        console.log(`  ${line}`);
        if (!hush) for (const x of said) console.log(`    #${x.uttId} ${x.tag} (${x.trigger}): ${x.text}`);
        const thinks = pl.filter((x) => x.tag === "THINK").map((x) => `#${x.uttId} ${x.note?.match(/최고 ([\d.-]+)/)?.[1] ?? "-"}`);
        const thr = pl.find((x) => x.tag === "THINK")?.note?.match(/임계 ([\d.]+)/)?.[1];
        if (thinks.length) console.log(`    속생각 최고점(임계 ${thr}): ${thinks.join(" · ")}`);
        const held = pl.filter((x) => x.tag !== "THINK" && x.note && x.trigger === "말할 틈").map((x) => `${x.tag} ${x.note}`);
        if (held.length && !hush) console.log(`    참음: ${held.join(" · ")}`);
        extra.push(line, "", ...said.map((x) => `- #${x.uttId} ${x.tag} (${x.trigger}): ${x.text}`), "");
        planRows.push({ name, run: k + 1, judged: pl.length, said: said.length, perMin: said.length / mins });
      }
      if (r.snap.soloLog?.length) {
        const line = `1:1 대답 판단: ${r.snap.soloLog.map((x) => `#${x.uttId} ${x.reply === null ? "NONE" : "대답"}`).join(" · ")}`;
        console.log(`  ${line}`);
        extra.push(line, "");
      }
      const reasons = new Map<string, number>();
      for (const x of r.snap.partialLog ?? []) reasons.set(x.reason, (reasons.get(x.reason) ?? 0) + 1);
      if (reasons.size) {
        console.log(`  partial: ${[...reasons].map(([k2, v]) => `${k2} ${v}`).join(" · ")}`);
        extra.push(`partial 까닭별: ${[...reasons].map(([k2, v]) => `${k2} ${v}`).join(" · ")}`, "");
      }
      out.push(...lib.runSection(name, k, r), ...extra);
      if (isLong(name)) out.push(...mentoringNotes(r, sc.lines.length));
      else out.push("<details><summary>시간순</summary>", "", "```", ...r.timeline, "```", "</details>", "");
    }
    if (!results.length) {
      job.skipped = stopWhy();
      summary.push(`| ${name} | ${path.basename(file, ".md")} | 안 돌림 | – | – | – | – |`);
      continue;
    }
    writeJson(); // 대본 하나가 끝날 때마다: 중간에 죽어도 돈 들인 결과가 남는다
    const sums = results.map(lib.runSummary);
    const same = new Set(results.map((r) => JSON.stringify(r.rows.map((x) => x.ok)) + JSON.stringify(r.holds.map((x) => x.ok)) + JSON.stringify(r.extras.map((x) => x.got.ev.type)))).size === 1;
    summary.push(`| ${name} | ${path.basename(file, ".md")} | ${sums.map((s) => `${s.hit}/${s.total}`).join(" · ")} | ${sums.map((s) => s.offense).join(" · ")} | ${results.map((r) => r.speaks).join(" · ")} | ${same ? "같음" : "다름"} | $${results.reduce((a, r) => a + r.snap.cost, 0).toFixed(3)} |`);
  }

  // 지연 표
  const sp = stageRows.filter((r) => r.kind === "speak" && r.via !== "respond");
  const col = (k: keyof import("./live-lib").StageRow, rows = sp) => rows.map((r) => r[k] as number).filter((x) => typeof x === "number");
  const p = (xs: number[]) => (xs.length ? `${lib.pct(xs, 50)} / ${lib.pct(xs, 90)}` : "—");
  const tpl = sp.filter((r) => r.template);
  const lat = [
    `| 단계 | 전체 p50 / p90 (ms) | 미리 만든 말 p50 / p90 |`,
    `| --- | --- | --- |`,
    `| final → 어긋남 알아챔 (watch 앞부분) | ${p(col("watch"))} | ${p(col("watch", tpl))} |`,
    `| 알아챔 → 대사 준비 | ${p(col("prep"))} | ${p(col("prep", tpl))} |`,
    `| 준비 → 말함 (조용해지길 기다림) | ${p(col("wait"))} | ${p(col("wait", tpl))} |`,
    `| **final → speak** | **${p(col("total"))}** | **${p(col("total", tpl))}** |`,
    `| (참고) verify | ${p(col("verifyMs"))} | ${p(col("verifyMs", tpl))} |`,
    ``,
    `말로 끼어든 ${sp.length}건 중 미리 만든 말 ${tpl.length}건, 말한 뒤 verify가 아니라고 한 것 ${sp.filter((r) => r.lateNo).length}건. 손들기 ${stageRows.filter((r) => r.kind === "hand_raise").length}건.`,
    ``,
    `<details><summary>건별 (ms)</summary>`,
    ``,
    `| 묶음 | 회차 | 발화 | 행동 | 미리 만든 말 | watch | 준비 | 기다림 | final→행동 | verify |`,
    `| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |`,
    ...stageRows.map((r) => `| ${r.scenario} | ${r.run} | #${r.uttId} | ${r.kind}${r.via ? ` (${r.via})` : ""} | ${r.template ? "예" : "아니오"} | ${r.watch} | ${r.prep} | ${r.wait} | ${r.total} | ${r.verifyMs ?? "—"}${r.lateNo ? " ✗" : ""} |`),
    ``,
    `</details>`,
  ];
  const roles: Record<string, { ms: number[]; first: number[]; hedged: number }> = {};
  for (const s of allSnaps) for (const st of s.stats) {
    const r = (roles[st.role] ??= { ms: [], first: [], hedged: 0 });
    r.ms.push(st.ms);
    if (st.firstTokenMs !== undefined) r.first.push(st.firstTokenMs);
  }
  for (const s of allSnaps) for (const [role, v] of Object.entries(s.byRole)) if (roles[role]) roles[role].hedged += v.hedged;
  const roleTable = [`| 역할 | 모델 | 호출 | 첫 토큰 p50 | 전체 p50 / p90 | 재요청 |`, `| --- | --- | --- | --- | --- | --- |`, ...Object.entries(roles).map(([role, v]) => `| ${role} | ${ROLE_MODELS[role as keyof typeof ROLE_MODELS].model} | ${v.ms.length} | ${lib.pct(v.first, 50)} | ${lib.pct(v.ms, 50)} / ${lib.pct(v.ms, 90)} | ${v.hedged} |`)];

  // 역할별 네 갈래 (계약 2절): 맞게 나섬, 놓침, 바르게 참음, 헛나섬, 기대 밖. 참을 기회는 hold 칸만 센다
  const finalJson = evalJson();
  const pctOf = (a: number, b: number) => (b ? `${((a / b) * 100).toFixed(1)}%` : "—");
  const rateTable = lib.fourTable(finalJson.roles);
  const skippedJobs = jobs.filter((j) => j.skipped);

  // 비용 분해 (cost-design ①): 역할 × 토큰 종류. 재요청(hedge)은 진 쪽 비용이 stat에 안 들어가므로 입력·캐시 몫을 한 번 더 셈 [추정]
  const cost: Record<string, { n: number; hedged: number; input: number; cacheRead: number; cacheWrite: number; output: number; cIn: number; cRead: number; cWrite: number; cOut: number; hedgeEst: number; model: string }> = {};
  const { PRICES } = await import("../src/lib/live/models");
  for (const sn of allSnaps) for (const st of sn.stats) {
    const x = (cost[st.role] ??= { n: 0, hedged: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, cIn: 0, cRead: 0, cWrite: 0, cOut: 0, hedgeEst: 0, model: st.model });
    const pr = PRICES[st.model] ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    x.n++;
    x.input += st.input;
    x.cacheRead += st.cacheRead;
    x.cacheWrite += st.cacheWrite;
    x.output += st.output;
    x.cIn += (st.input * pr.input) / 1e6;
    x.cRead += (st.cacheRead * pr.cacheRead) / 1e6;
    x.cWrite += (st.cacheWrite * pr.cacheWrite) / 1e6;
    x.cOut += (st.output * pr.output) / 1e6;
    if (st.hedged) {
      x.hedged++;
      x.hedgeEst += (st.input * pr.input + st.cacheRead * pr.cacheRead) / 1e6;
    }
  }
  const usd = (v: number) => `$${v.toFixed(4)}`;
  const costRows = Object.entries(cost).sort((a, b) => b[1].cIn + b[1].cRead + b[1].cWrite + b[1].cOut - (a[1].cIn + a[1].cRead + a[1].cWrite + a[1].cOut));
  const sumAll = costRows.reduce((a, [, v]) => a + v.cIn + v.cRead + v.cWrite + v.cOut, 0);
  const costTable = [
    `| 역할 | 모델 | 호출 (재요청) | 입력 토큰/호출 | 캐시 읽기/호출 | 캐시 쓰기/호출 | 출력/호출 | 입력 $ | 캐시 읽기 $ | 캐시 쓰기 $ | 출력 $ | 합 (비중) | 재요청 진 쪽 추정 |`,
    `| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |`,
    ...costRows.map(([role, v]) => {
      const t = v.cIn + v.cRead + v.cWrite + v.cOut;
      return `| ${role} | ${v.model} | ${v.n} (${v.hedged}) | ${Math.round(v.input / v.n)} | ${Math.round(v.cacheRead / v.n)} | ${Math.round(v.cacheWrite / v.n)} | ${Math.round(v.output / v.n)} | ${usd(v.cIn)} | ${usd(v.cRead)} | ${usd(v.cWrite)} | ${usd(v.cOut)} | ${usd(t)} (${pctOf(t, sumAll)}) | +${usd(v.hedgeEst)} |`;
    }),
  ];

  const head = [
    `# 모델 시나리오 채점 — ${new Date().toISOString()}`,
    ``,
    ...(dial !== undefined ? [`- **참여도 다이얼 ${dial}** (대본 강도 대신) — 채널은 다이얼이 정하므로 같은 역할의 소리·손들기를 같게 셈, 카드는 8줄 늦게까지 맞힘`] : []),
    `- watch: ${watchGiven ? watchVariant : "제품과 같은 라우팅 줄"} (${ROLE_MODELS.watch.model}${ROLE_MODELS.watch.thinkingOff ? `, 생각 끔(${ROLE_MODELS.watch.thinkingOff})` : ", 생각 켬"})`,
    `- 묶음: ${names.join(", ")} · 각 ${repeat}회${concurrent ? " · **동시에**" : ""} · 사람 말 ${runOpts.speed}배 빠르게 · 기다려 줌 ${runOpts.patience}ms · 기본 침묵 ${runOpts.pauseMs}ms${process.env.LIVE_CACHE === "1" ? " · **캐시 사용(지연 숫자 의미 없음)**" : ""}`,
    `- 타이밍은 S2 음성 서버 흉내: gap 300(말 끝+0.6초) → gap 800(+0.82초) → final(+0.9초) → gap 1500(+1.8초)`,
    `- 걸린 시간 ${Math.round((Date.now() - started) / 1000)}초 · 비용 **$${total.toFixed(4)}**`,
    `- 코드 ${git.head.slice(0, 12)}${git.dirty ? " (고친 것 있음)" : ""} · 프롬프트와 모델 배치 ${finalJson.promptHash} · 대본 쪽 ${finalJson.opts.split}${FAKE ? " · **가짜 모델(모델을 안 부름)**" : ""}`,
    ...(aborted === "budget" ? [`- **예산 $${budget}에 닿아 중간에 멈춤.** 아래는 그때까지의 결과다`] : []),
    ...(aborted === "brain_down" ? [`- **두뇌 판단이 꺼진 판이 있어 멈춤 (${downWhy}).** 미티가 조용했던 것은 참은 것이 아니라 못 돈 것이다. 아래 숫자는 잰 것이 아니다`] : []),
    ...(skippedJobs.length ? [`- 안 돌린 대본 (그 역할에 다른 대본이 없으면 "안 쟀다"): ${skippedJobs.map((j) => `${j.name} (${j.skipped})`).join(" · ")}`] : []),
    ``,
    `## 결과`,
    ``,
    `| 묶음 | 대본 | 맞힘 (회차별) | 오탐 | 말로 끼어듦 | 3회 같음 | 비용 |`,
    `| --- | --- | --- | --- | --- | --- | --- |`,
    ...summary,
    ``,
    ...(voiceRows.length
      ? [
          `## 실제 음성 재생 — 어긋남마다 시각 (초, final 받은 때 기준. 말 끝은 회의 시작 기준)`,
          ``,
          `| 묶음 | 회차 | partial | 발화 | 말 끝 | final | draft | queued | 행동 | partial 이어씀 |`,
          `| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |`,
          ...voiceRows.map((v) => {
            const rel = (x?: number) => (x === undefined ? "—" : ((x - v.final) / 1000).toFixed(2));
            return `| ${v.name} | ${v.run} | ${v.partials ? "켬" : "끔"} | #${v.uttId} | ${v.speechEnd === undefined ? "—" : (v.speechEnd / 1000).toFixed(2)} | ${(v.final / 1000).toFixed(2)} | ${rel(v.draft)} | ${rel(v.queued)} | ${v.actType ?? "—"} ${rel(v.act)} | ${v.reused ? "예" : "아니오"} |`;
          }),
          ``,
        ]
      : []),
    `## 역할별 네 갈래${allRoles ? " — 모든 대본에 두뇌 기본 역할을 켬" : " — 어긋남 대본은 어긋남만, 역할 대본은 그 역할만 켬"}`,
    ``,
    ...rateTable,
    ``,
    `- 참을 때 칸은 대본의 hold 줄만 센다 (hold 줄이 없는 옛 참을 때 대본은 대본 전체가 그 역할의 한 칸). 그 밖에서 나선 것은 기대 밖으로 따로 센다.`,
    `- 부르면 답하기: 맞힘 ${finalJson.surfaces.answer.hit}, 놓침 ${finalJson.surfaces.answer.miss} · 회의 끝 체크리스트: 맞음 ${finalJson.surfaces.checklist.ok}, 다름 ${finalJson.surfaces.checklist.bad}`,
    ``,
    `## 비용 분해 (역할 × 토큰 종류)`,
    ``,
    ...costTable,
    ``,
    `## 지연 (말로 끼어든 것, 단계별)`,
    ``,
    ...lat,
    ``,
    ...roleTable,
    ``,
    `## 회차별`,
    ``,
  ];
  // 고칠 쪽이 아닌 대본(홀드아웃)이 든 판의 보고서는 결과 폴더가 아니라 --json 옆(없으면 그 목록 폴더의 results)에 쓴다
  const dir = lib.reportDir(jobs.map((j) => j.ref), ROOT, jsonOut);
  fs.mkdirSync(dir, { recursive: true });
  // 파일 이름: 대본 이름을 이어 붙이되, 길면 앞 셋과 개수만 (대본이 늘어도 이름 길이 한도를 안 넘게)
  const tag = names.join("").length > 100 ? `${names.slice(0, 3).join("")}-${names.length}sets` : names.join("");
  const outFile = path.join(dir, `eval-${tag}${concurrent ? "-concurrent" : ""}${!watchGiven || watchVariant === "haiku" ? "" : `-${watchVariant}`}-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}.md`);
  fs.writeFileSync(outFile, [...head, ...out].join("\n"));
  console.log([...head.slice(6)].join("\n"));
  console.log(`\n저장: ${path.relative(ROOT, outFile)}`);
  if (jsonOut) {
    fs.mkdirSync(path.dirname(path.resolve(jsonOut)), { recursive: true });
    fs.writeFileSync(path.resolve(jsonOut), JSON.stringify(finalJson, null, 1));
    console.log(`JSON: ${path.relative(ROOT, path.resolve(jsonOut))}`);
  }
  // 예산에 닿아 멈췄으면 3, 두뇌 판단이 꺼진 판이 있어 멈췄으면 4로 끝난다 (결과 파일은 위에서 다 썼다)
  if (aborted) process.exit(aborted === "budget" ? 3 : 4);
}

function mentoringNotes(r: import("./live-lib").RunResult, n: number): string[] {
  const tl = r.snap.tokenLog;
  const pick = (i: number) => tl[Math.min(tl.length - 1, Math.floor(i))];
  const pts = [0, tl.length * 0.25, tl.length * 0.5, tl.length * 0.75, tl.length - 1].map(pick).filter(Boolean);
  const calls = Object.entries(r.snap.byRole).map(([k, v]) => `${k} ${v.n}`).join(", ");
  const spoken = r.timeline.filter((l) => l.includes("🗣") || l.includes("✋"));
  // 회의가 길어져도 watch가 느려지지 않는지: 앞에서부터 4등분해 각 구간의 watch 지연 중앙값
  const w = r.snap.stats.filter((x) => x.role === "watch").map((x) => x.ms);
  const q = (i: number) => w.slice(Math.floor((w.length * i) / 4), Math.floor((w.length * (i + 1)) / 4));
  const med = (xs: number[]) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] : NaN);
  return [
    `- 발화 ${n}개 · 호출 ${calls} · 비용 $${r.snap.cost.toFixed(4)}`,
    `- 맥락 토큰(추정, 고정 + 요약 + 최근): ${pts.map((x) => `#${x.uttId} ${x.fixed}+${x.summary}+${x.recent}`).join(" → ")}`,
    `- watch 지연 중앙값(앞 1/4 → 끝 1/4): ${[0, 1, 2, 3].map((i) => `${med(q(i))}ms`).join(" → ")} · 판단 건너뜀 ${r.snap.health?.skipped ?? 0} · 상태 ${r.snap.health?.state ?? "?"}`,
    `- 미티가 말하거나 손든 것 ${spoken.length}개:`,
    ...spoken.map((l) => `  - ${l.trim()}`),
    ``,
  ];
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
