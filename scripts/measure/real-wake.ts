// 실제 목소리 부름 시험: tests/fixtures/real-wake/의 클립마다 회의를 하나 열고(정리 없이), 클립 + 조용함을 실제 속도로 흘려
// 미티가 부름을 알아들었는지, 받침말과 대답 첫 소리가 얼마나 걸렸는지, 대답에 들어가야 할 것이 들었는지 잰다.
//   npx tsx scripts/measure/real-wake.ts --brain http://127.0.0.1:3201 --voice ws://127.0.0.1:8801/ws [--only k-hello,r2-avg] [--rtt-ms 60] [--judge] [--out DIR]
// 앱은 scenes DB 복사본(상황별 스페이스가 든 것)으로 띄워야 한다. LIVE_LLM=1은 이 스크립트가 넣는다 (모델 호출 → 돈이 든다).
import "../env";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { pct, type LayerRow } from "./layers";

export type WakeCase = {
  id: string;
  speaker: string;
  said: string;
  script?: string | null;
  call: boolean;
  expect: "answer" | "ack" | "none";
  include?: string | null;
  space: string;
  participants: string[];
  humanEnd: number;
  turns: { speaker: string; t0: number; t1: number; text: string }[];
  note?: string | null;
};
type RunJson = {
  lead?: number;
  reconnects?: number;
  cost?: number | null;
  layers: LayerRow[];
  agent: { at: number; ev: { type: string; kind?: string; text?: string; actionId?: string } }[];
  finals: { at: number; text: string; t0: number; t1: number }[];
};
export type WakeScore = {
  id: string;
  expect: WakeCase["expect"];
  heardName: boolean; // 받아쓰기에 미티가 들었나
  responded: boolean; // 부름 말 뒤에 미티가 말(ack·answer)을 냈나
  ok: boolean; // 기대대로 (answer: 대답함, ack: 무엇이든 대꾸, none: 대답 안 함)
  ackMs: number | null; // 사람 말 끝 → 받침말 첫 소리
  thinkMs: number | null; // 사람 말 끝 → 생각 소리("음...", 1:1 맞장구). 화면이 받은 때 (소리는 캐시라 수십 ms 뒤)
  answerMs: number | null; // 사람 말 끝 → 대답 첫 소리
  answer: string;
  web: boolean; // 대답이 웹 검색을 거쳤나 ("한번 찾아볼게요", 웹 출처) — 첫 소리가 크게 늦다
  includeOk: boolean | null; // 들어가야 할 것 (정규식). 기대가 없으면 null
  heard: string; // 이번에 받아쓴 부름 말
  judge?: { score: number; why: string };
  cost: number | null;
  reconnects: number;
};

const NAME = /미티|미띠|밋티/;

// 부름 말 = 클립의 마지막 사람 말(turns 끝). 이번 판에서 그 말에 걸친 final들(받아쓰기가 여러 마디로 나눌 수 있다)
export function scoreWake(c: WakeCase, run: RunJson): WakeScore {
  const finals = run.finals.filter((f) => f.text.trim());
  const call = c.turns[c.turns.length - 1];
  // 서버 오디오 시계 = lead + 클립 시각. 부름 말 시작 0.1초 뒤보다 늦게 끝난 final은 부름 말에 걸친다.
  // r2-rate처럼 부름이 앞 마디(같은 사람이 이어 말함)에 있으면 그 앞 마디도: 이름이 든 바로 앞 turn부터
  const prev = c.turns[c.turns.length - 2];
  const startT = (run.lead ?? 0) + (prev && prev.speaker === "?" && NAME.test(prev.text) && call.t0 - prev.t1 < 1 ? prev.t0 : call.t0) + 0.1;
  const callFinals = finals.filter((f) => f.t1 >= startT);
  const heardName = callFinals.some((f) => NAME.test(f.text));
  const from = callFinals[0]?.at ?? Infinity;
  const after = run.agent.filter((a) => a.at >= from && a.ev.type === "speak");
  // 부름에 대한 대답: answer, 또는 찾아본 뒤 말하는 research ("아까 그거 찾아봤는데요…" — 통합 브랜치는 부름 물음을 이 길로 답하기도 한다)
  const answers = after.filter((a) => a.ev.kind === "answer" || a.ev.kind === "research");
  const acks = after.filter((a) => a.ev.kind === "ack");
  const responded = answers.length + acks.length > 0;
  const ok = c.expect === "none" ? answers.length === 0 : c.expect === "ack" ? responded : answers.length > 0;
  const rows = run.layers.filter((r) => r.firstSound != null);
  const rowFor = (kind: "answer" | "ack") => rows.find((r) => r.kind === kind && (kind === "answer" ? answers : acks).some((a) => a.ev.actionId === r.actionId));
  const answer = answers.map((a) => a.ev.text ?? "").join(" ");
  const think = run.agent.find((a) => a.at >= from && a.ev.type === "backchannel");
  const humanEnd = run.layers.find((r) => [...answers, ...acks].some((a) => a.ev.actionId === r.actionId))?.humanEnd;
  const inc = c.include ? new RegExp(c.include) : null;
  return {
    id: c.id,
    expect: c.expect,
    heardName,
    responded,
    ok,
    ackMs: rowFor("ack")?.firstSound ?? null,
    thinkMs: think && humanEnd != null ? Math.round(think.at - humanEnd) : null,
    answerMs: rowFor("answer")?.firstSound ?? null,
    answer,
    web: run.agent.some((a) => a.at >= from && (a.ev.type === "show" || /찾아볼게요|웹에서/.test(a.ev.text ?? ""))),
    includeOk: inc && c.expect === "answer" ? inc.test(answer) : null,
    heard: callFinals.map((f) => f.text).join(" / "),
    cost: run.cost ?? null,
    reconnects: run.reconnects ?? 0,
  };
}

const f0 = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? "–" : String(Math.round(n)));

export function wakeMarkdown(scores: WakeScore[], cases: WakeCase[]): string {
  const calls = scores.filter((s) => s.expect !== "none");
  const negs = scores.filter((s) => s.expect === "none");
  const acks = scores.map((s) => s.ackMs).filter((x): x is number => x != null);
  const ans = scores.map((s) => s.answerMs).filter((x): x is number => x != null);
  const ansLocal = scores.filter((s) => !s.web).map((s) => s.answerMs).filter((x): x is number => x != null);
  // 사람이 처음 듣는 소리: 받침말이든 대답이든 먼저 난 것
  const heardFirst = calls.map((s) => Math.min(s.ackMs ?? Infinity, s.thinkMs ?? Infinity, s.answerMs ?? Infinity)).filter((x) => Number.isFinite(x));
  const inc = scores.filter((s) => s.includeOk != null);
  const judged = scores.filter((s) => s.judge);
  const cost = scores.reduce((a, s) => a + (s.cost ?? 0), 0);
  const out = [
    "| 잰 것 | 값 |",
    "| --- | --- |",
    `| 부름 알아듣기 (기대대로 대꾸) | ${calls.filter((s) => s.ok).length}/${calls.length} |`,
    `| 받아쓰기에 이름이 들어감 | ${calls.filter((s) => s.heardName).length}/${calls.length} |`,
    `| 부름 아닌데 대답함 (오탐) | ${negs.filter((s) => !s.ok).length}/${negs.length} |`,
    `| 처음 들리는 소리 (받침말, 생각 소리, 대답 중 먼저) 중앙값 / p90 (ms) | ${f0(pct(heardFirst, 0.5))} / ${f0(pct(heardFirst, 0.9))} (${heardFirst.length}번: 받침말 ${calls.filter((s) => s.ackMs != null).length}, 생각 소리 ${calls.filter((s) => s.thinkMs != null).length}) |`,
    `| 대답 전에 아무 소리도 없음 | ${calls.filter((s) => s.ackMs == null && s.thinkMs == null && s.answerMs != null).length}/${calls.length} |`,
    `| 받침말 첫 소리 중앙값 / p90 (ms) | ${f0(pct(acks, 0.5))} / ${f0(pct(acks, 0.9))} (${acks.length}번) |`,
    `| 대답 첫 소리 중앙값 / p90 (ms) | ${f0(pct(ans, 0.5))} / ${f0(pct(ans, 0.9))} (${ans.length}번) |`,
    `| 　웹 검색 없는 대답만 | ${f0(pct(ansLocal, 0.5))} / ${f0(pct(ansLocal, 0.9))} (${ansLocal.length}번) |`,
    `| 대답에 들어가야 할 것이 들어감 | ${inc.filter((s) => s.includeOk).length}/${inc.length} |`,
    ...(judged.length ? [`| 대답 채점 (Haiku, 0~2) 평균 | ${(judged.reduce((a, s) => a + s.judge!.score, 0) / judged.length).toFixed(2)} (${judged.length}개) |`] : []),
    `| 두뇌 비용 (회의 중) | $${cost.toFixed(4)} |`,
    "",
    "| 클립 | 누가 | 기대 | 결과 | 이름 들음 | 받침말 ms | 생각 소리 ms | 대답 ms | 들어갈 것 | 채점 | 받아쓴 말 | 미티 대답 |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...scores.map((s) => {
      const c = cases.find((x) => x.id === s.id)!;
      const cell = (t: string) => t.replace(/\|/g, "/").replace(/\n/g, " ");
      return `| ${s.id}${s.web ? " (웹)" : ""} | ${c.speaker} | ${s.expect} | ${s.ok ? "✅" : "❌"}${s.reconnects ? " (다시 붙음)" : ""} | ${s.heardName ? "예" : "아니오"} | ${f0(s.ackMs)} | ${f0(s.thinkMs)} | ${f0(s.answerMs)} | ${s.includeOk == null ? "–" : s.includeOk ? "✅" : "❌"} | ${s.judge ? `${s.judge.score} ${cell(s.judge.why).slice(0, 40)}` : "–"} | ${cell(s.heard).slice(0, 40)} | ${cell(s.answer).slice(0, 80) || "–"} |`;
    }),
    "",
  ];
  return out.join("\n");
}

// ── 대답 채점 (선택): 두뇌의 watch 모델(Haiku)에게 물음과 대답을 주고 0~2점 ─────────
// 밖으로 나가는 호출은 정해진 파일에서만 (tests/security/static.test.ts) — 두뇌와 같은 연결부(llm.ts call)를 쓴다
async function judge(c: WakeCase, answer: string): Promise<{ score: number; why: string; cost: number }> {
  const { call } = await import("../../src/lib/live/llm");
  const q = c.script ?? c.said;
  const r = await call("watch", {
    system: ['회의에 참석한 AI 팀원 "미티"가 사람 말에 한 대답을 채점한다. JSON 한 줄만 쓴다: {"score": 0|1|2, "why": "한 줄 이유"}'],
    user: `사람 말: ${q}\n${c.include ? `대답에 있어야 할 사실(정규식): ${c.include}\n` : ""}${c.note ? `참고: ${c.note}\n` : ""}미티 대답: ${answer || "(대답 없음)"}\n\n2 = 물음에 맞게 답함, 1 = 관련은 있지만 물음에 답하지 못함(모른다, 되물음 등), 0 = 대답 없음이나 엉뚱함.`,
    maxTokens: 200,
  });
  const m = /\{[\s\S]*\}/.exec(r.text);
  const j = m ? (JSON.parse(m[0]) as { score: number; why: string }) : { score: 0, why: `채점 실패: ${r.text.slice(0, 40)}` };
  return { ...j, cost: r.stat.cost };
}

// ── wav 만들기: 클립 + 조용함 ──────────────────────────────────────
function withSilence(src: string, dst: string, tailS: number) {
  const b = fs.readFileSync(src);
  // 16kHz mono PCM16, 44바이트 머리(real_wake_cut.py가 soundfile로 씀) — data 덩이를 찾아 붙인다
  let off = 12;
  let data: Buffer | null = null;
  while (off + 8 <= b.length) {
    const id = b.toString("ascii", off, off + 4);
    const size = b.readUInt32LE(off + 4);
    if (id === "data") data = b.subarray(off + 8, off + 8 + size);
    off += 8 + size + (size % 2);
  }
  if (!data) throw new Error(`wav data 없음: ${src}`);
  const pcm = Buffer.concat([data, Buffer.alloc(Math.round(tailS * 16000) * 2)]);
  const h = Buffer.alloc(44);
  h.write("RIFF", 0);
  h.writeUInt32LE(36 + pcm.length, 4);
  h.write("WAVEfmt ", 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(16000, 24);
  h.writeUInt32LE(32000, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36);
  h.writeUInt32LE(pcm.length, 40);
  fs.writeFileSync(dst, Buffer.concat([h, pcm]));
}

function runOne(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn("npx", ["tsx", "scripts/e2e-live.ts", ...args], { env: { ...process.env, LIVE_LLM: "1" }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (out += d));
    p.on("close", (code) => {
      const m = /^json: (.+)$/m.exec(out);
      if (m) resolve(m[1].trim());
      else reject(new Error(`e2e-live 실패(${code}): ${out.slice(-400)}`));
    });
  });
}

async function main() {
  const argv = process.argv.slice(2);
  const opt = (k: string, d?: string) => {
    const i = argv.indexOf(`--${k}`);
    return i >= 0 ? argv[i + 1] : d;
  };
  const flag = (k: string) => argv.includes(`--${k}`);
  const dir = opt("cases-dir", path.join("tests", "fixtures", "real-wake"))!;
  const all = (JSON.parse(fs.readFileSync(path.join(dir, "cases.json"), "utf8")) as { cases: WakeCase[] }).cases;
  const only = opt("only")?.split(",");
  const cases = only ? all.filter((c) => only.includes(c.id)) : all;
  const d = new Date();
  const p2 = (n: number) => String(n).padStart(2, "0");
  const stamp = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}`;
  const rtt = opt("rtt-ms");
  const out = opt("out", path.join("tests", "e2e", "results", `real-wake-${stamp}${rtt ? `-rtt${rtt}` : ""}`))!;
  // 조용함을 붙인 클립은 결과 폴더가 아니라 임시 폴더에 (클립 원본은 시험셋에 있다)
  fs.mkdirSync(out, { recursive: true });
  const clipDir = fs.mkdtempSync(path.join(os.tmpdir(), "meety-real-wake-"));
  const tail = Number(opt("tail", "12"));
  const scores: WakeScore[] = [];
  let judgeCost = 0;
  // --rescore DIR: 다시 돌리지 않고 DIR/raw의 결과로 채점만 다시 (Haiku 점수는 DIR/real-wake.json에서 가져옴)
  const again = opt("rescore");
  if (again) {
    const old = JSON.parse(fs.readFileSync(path.join(again, "real-wake.json"), "utf8")) as { scores: WakeScore[]; judgeCost?: number; stamp: string };
    const raws = fs.readdirSync(path.join(again, "raw")).filter((f) => f.endsWith(".json")).sort();
    for (const c of cases) {
      const f = raws.filter((x) => x.startsWith(`${c.id}-live-`)).pop();
      if (!f) continue;
      const s = scoreWake(c, JSON.parse(fs.readFileSync(path.join(again, "raw", f), "utf8")) as RunJson);
      const j = old.scores.find((x) => x.id === c.id)?.judge;
      if (j && c.expect === "answer") s.judge = j;
      scores.push(s);
    }
    const md = [`# 실제 목소리 부름 시험 — ${old.stamp} (다시 채점)`, "", `클립 ${scores.length}개, 회의 끝 정리는 안 부름${old.judgeCost ? `, 채점 비용 $${old.judgeCost.toFixed(4)}` : ""}`, "", wakeMarkdown(scores, all)].join("\n");
    fs.writeFileSync(path.join(again, "real-wake.md"), md + "\n");
    fs.writeFileSync(path.join(again, "real-wake.json"), JSON.stringify({ ...old, scores }, null, 1));
    console.log(md);
    return;
  }
  for (const c of cases) {
    const wav = path.join(clipDir, `${c.id}.wav`);
    withSilence(path.join(dir, `${c.id}.wav`), wav, tail);
    fs.writeFileSync(wav.replace(/\.wav$/, ".turns.json"), JSON.stringify(c.turns));
    const args = ["--free", "--no-end", "--no-wait", "--settle", "--wav", wav, "--out", path.join(out, "raw"), "--space-name", c.space, "--participants", c.participants.join(","), "--participation", "9", "--docs", "all", "--title", "팀 회의"];
    for (const k of ["brain", "voice", "rtt-ms"]) if (opt(k)) args.push(`--${k}`, opt(k)!);
    let s: WakeScore;
    try {
      const run = JSON.parse(fs.readFileSync(await runOne(args), "utf8")) as RunJson;
      s = scoreWake(c, run);
      if (flag("judge") && c.expect === "answer") {
        const j = await judge(c, s.answer || s.heard);
        judgeCost += j.cost;
        s.judge = { score: j.score, why: j.why };
      }
    } catch (e) {
      console.error(`${c.id}: ${(e as Error).message}`);
      continue;
    }
    scores.push(s);
    console.log(`${c.id.padEnd(16)} ${s.ok ? "✅" : "❌"} 받침말 ${f0(s.ackMs)} 대답 ${f0(s.answerMs)} ${s.answer.slice(0, 60)}`);
  }
  const md = [`# 실제 목소리 부름 시험 — ${stamp}${rtt ? ` (폰 왕복 ${rtt}ms 흉내)` : ""}`, "", `클립 ${scores.length}개 (tests/fixtures/real-wake), 회의 끝 정리는 안 부름${judgeCost ? `, 채점 비용 $${judgeCost.toFixed(4)}` : ""}`, "", wakeMarkdown(scores, all)].join("\n");
  fs.writeFileSync(path.join(out, "real-wake.md"), md + "\n");
  fs.writeFileSync(path.join(out, "real-wake.json"), JSON.stringify({ stamp, rtt: rtt ? Number(rtt) : 0, scores, judgeCost }, null, 1));
  console.log(md);
  console.log(`json: ${path.join(out, "real-wake.json")}`);
}

if (process.argv[1]?.endsWith("real-wake.ts")) main().catch((e) => {
  console.error(e);
  process.exit(2);
});
