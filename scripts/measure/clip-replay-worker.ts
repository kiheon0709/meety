// 구간을 글로 흘리는 일꾼 (clip-text.ts가 고정 코드 폴더의 tsx로 띄운다. 음성 서버, Soniox, 앱 서버 없이 두뇌만 같은 프로세스로).
//   <code>/node_modules/.bin/tsx scripts/measure/clip-replay-worker.ts <job.json>   (cwd = data/ctxgit.db와 data/ingest가 있는 자리)
// 구간마다 회의를 열고, 받아쓴 글(final 시각)대로 화면이 두뇌에 넘기는 것을 그대로 흘린다:
//   말 시작(speech_start) → 0.7초 뒤부터 0.83초마다 받아쓰기 중간 결과(partial, 말한 만큼 앞부분) → 말 끝 0.6초 gap 300 → 0.82초 gap 800
//   → 0.9초 final(utterance) → 1.8초 gap 1500 (다음 말이 그 전에 시작하면 그 gap은 없다). live-lib runReal과 같은 박자, speech_start만 더함
// 구간은 동시에 돈다(회의마다 따로). 시각은 실제 빠르기다 — 조용한 틈과 말 겹침은 시계로 재는 판단이라 줄이면 달라진다.
import fs from "node:fs";
import path from "node:path";

type Fin = { t0: number; t1: number; text: string; speaker?: string; temp?: boolean };
type Clip = { name: string; title: string; participants: string[]; space?: string; intensity?: string; participation?: number; agenda?: { title: string; expected: string[] }[]; docs: boolean; finals: Fin[]; tempToBrain?: boolean };
type Job = { code: string; clips: Clip[]; out: string };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, Math.max(0, ms)));

async function main() {
  const job = JSON.parse(fs.readFileSync(process.argv[2], "utf8")) as Job;
  const env = path.join(process.cwd(), ".env.local");
  if (fs.existsSync(env))
    for (const line of fs.readFileSync(env, "utf8").split("\n")) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  // CLIP_FAKE_LLM=1: 모델을 부르면 바로 실패 (돈 없이 흘리기, 시각, 결과 파일만 확인)
  if (process.env.CLIP_FAKE_LLM === "1") (await import(path.join(job.code, "src/lib/live/llm.ts"))).setLlm(async () => {
    throw new Error("가짜 모델 (CLIP_FAKE_LLM)");
  });
  const mt = await import(path.join(job.code, "src/lib/live/meeting.ts"));
  const docs = await import(path.join(job.code, "src/lib/live/docs.ts"));
  const { getDb } = await import(path.join(job.code, "src/lib/db.ts"));

  // CLIP_BUDGET(달러): 구간들 회의 중 비용 합이 이만큼 되면 더 흘리지 않고 닫는다 (11/10 판들이 어림보다 2~4배 들어)
  const budget = Number(process.env.CLIP_BUDGET ?? "0");
  const live = new Set<{ snapshot: () => { cost: number } }>();
  let over = false;
  const guard = budget > 0 ? setInterval(() => {
    const spent = [...live].reduce((a, x) => a + (x.snapshot().cost ?? 0), 0) + doneCost;
    if (spent >= budget && !over) {
      over = true;
      console.log(`예산 ${budget}달러에 닿아 멈춤 (${spent.toFixed(3)})`);
    }
  }, 2000) : null;
  let doneCost = 0;
  const one = async (c: Clip) => {
    const db = getDb();
    const sp = (c.space ? db.prepare("SELECT id FROM spaces WHERE name = ?").get(c.space) : null) ?? db.prepare("SELECT id FROM spaces WHERE is_demo = 1 AND name LIKE '%5조%' ORDER BY created_at LIMIT 1").get();
    if (!sp) throw new Error(`스페이스가 없어요: ${c.space}`);
    const docIds = c.docs ? docs.docsForSpace(sp.id).map((d: { id: string }) => d.id) : [];
    const started = Date.now();
    const m = mt.startMeeting({ spaceId: sp.id, title: c.title, agenda: c.agenda ?? [{ title: c.title, expected: [] }], intensity: c.intensity ?? "mid", participants: c.participants, docIds, ...(c.participation != null ? { participation: c.participation } : {}) });
    const abs: { t: number; ev: unknown }[] = [];
    const unsub = mt.subscribe(m, (ev: unknown) => abs.push({ t: Date.now(), ev }));
    const handle = { snapshot: () => mt.snapshot(m) };
    live.add(handle);
    await m.templatesReady;
    // 여는 말이 끝나길 기다린다 (e2e-live --settle처럼). 그 뒤가 구간 0초
    await sleep(1500);
    for (let k = 0; k < 300 && mt.snapshot(m).busy > 0; k++) await sleep(50);
    const zero = Date.now();
    const evs: { sec: number; run: () => unknown }[] = [];
    c.finals.forEach((l, i) => {
      const id = i + 1;
      const next = c.finals[i + 1]?.t0 ?? l.t1 + 5;
      const silence = next - l.t1;
      evs.push({ sec: l.t0, run: () => mt.onSpeechStart(m) });
      for (let s = l.t0 + 0.7, prev = 0; s < l.t1 + 0.9; s += 0.83) {
        const text = l.text.slice(0, Math.round((l.text.length * (s - l.t0)) / Math.max(0.1, l.t1 - l.t0)));
        const stable = prev;
        prev = text.length;
        evs.push({ sec: s, run: () => (mt.onPreAnswer(m, id, text, stable), void mt.onPartial(m, id, text, stable).catch(() => {})) });
      }
      if (silence >= 0.3) evs.push({ sec: l.t1 + 0.6, run: () => mt.onGap(m, id, 300) });
      if (silence >= 0.5) evs.push({ sec: l.t1 + 0.82, run: () => mt.onGap(m, id, 800) });
      // 화자: 화면은 임시 화자("화자 N")를 두뇌에 안 넘긴다(TEMP_SPEAKERS_TO_BRAIN 기본 끔) → tempSpeaker로만. tempToBrain이면 speaker로도
      const who = l.speaker && (!l.temp || c.tempToBrain) ? { speaker: l.speaker } : {};
      evs.push({ sec: l.t1 + 0.9, run: () => mt.onUtterance(m, { id, t0: l.t0, t1: l.t1, text: l.text, ...who, ...(l.temp ? { tempSpeaker: l.speaker } : {}) }) });
      if (silence >= 1.5) evs.push({ sec: l.t1 + 1.8, run: () => mt.onGap(m, id, 1500) });
    });
    evs.sort((a, b) => a.sec - b.sec);
    let stoppedAt: number | null = null;
    for (const e of evs) {
      await sleep(zero + e.sec * 1000 - Date.now());
      if (over) {
        stoppedAt = e.sec;
        break;
      }
      e.run();
    }
    // 마지막 말 뒤 8초는 더 듣는다 (조용한 틈에 나서는 것까지)
    if (!over) await sleep(8000);
    for (let k = 0; k < 600 && mt.snapshot(m).busy > 0; k++) await sleep(50);
    const end = await mt.endMeeting(m).catch((e: Error) => ({ error: e.message }));
    await sleep(300);
    const snap = mt.snapshot(m);
    unsub();
    live.delete(handle);
    doneCost += snap.cost ?? 0;
    return {
      name: c.name,
      durationS: (Date.now() - started) / 1000,
      cost: snap.cost,
      agent: abs.map((a) => ({ at: a.t - zero, ev: a.ev })),
      finals: c.finals.map((f, i) => ({ at: Math.round((f.t1 + 0.9) * 1000), type: "final", id: i + 1, t0: f.t0, t1: f.t1, text: f.text, ...(f.speaker ? { speaker: f.speaker } : {}) })),
      brain: { stats: snap.stats, ...(snap.decideStats ? { decideStats: snap.decideStats } : {}) },
      byRole: snap.byRole,
      end: end && "error" in end ? end : undefined,
      ...(stoppedAt != null ? { stoppedAt } : {}),
    };
  };
  const t0 = Date.now();
  const results = await Promise.all(job.clips.map((c) => one(c).catch((e: Error) => ({ name: c.name, error: e.message }))));
  if (guard) clearInterval(guard);
  fs.writeFileSync(job.out, JSON.stringify({ wallS: (Date.now() - t0) / 1000, over, results }, null, 1));
  console.log(`json: ${job.out}`);
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
