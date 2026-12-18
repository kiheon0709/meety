// 지연 500ms 측정 묶기 (11/13): tests/realtime/results/bench-new-d{한쪽}-{태그}*.json 을 태그와 한쪽 지연마다 모아
// 대답 종류별(받침말 ack, 부름 대답 answer, 그 밖) 홉 중앙값과 범위, 사람이 처음 듣는 소리(firstHeard)를 낸다.
//   npx tsx services/realtime/bench-500.ts 태그앞부분 [태그앞부분 …]   → 마크다운 표
import fs from "node:fs";
import path from "node:path";
import { analyze, answerFirst, firstHeard, type Mark } from "./bench-analyze";
import { hasWakeWord, isCommaCall, isVocative } from "../../src/lib/live/rules";

const dir = path.join("tests", "realtime", "results");
const tags = process.argv.slice(2).filter((a) => !a.startsWith("--"));
// --clean: 바깥 서비스 탓인 말은 뺀다 — Soniox 확정이 1.5초 넘게 늦었거나 빈 final인 사람 말(그 말에 대한 받침말·대답 포함),
// 모델 실패로 낸 사과 말("대답을 못 만들었어요"). 회차는 그대로 두고, 뺀 말 수를 표 아래에 적는다
const CLEAN = process.argv.includes("--clean");
const dropped: string[] = [];
const q = (a: number[], p: number) => {
  const s = a.filter((x) => Number.isFinite(x)).sort((x, y) => x - y);
  if (!s.length) return NaN;
  const i = (s.length - 1) * p;
  const lo = Math.floor(i);
  return Math.round(s[lo] + (s[Math.min(lo + 1, s.length - 1)] - s[lo]) * (i - lo));
};
const stat = (a: number[]) => (a.length ? `${q(a, 0.5)} (${q(a, 0)}~${q(a, 1)})` : "-");
type Row = ReturnType<typeof analyze>[number];
const num = (rows: Row[], k: keyof Row) => rows.map((r) => r[k] as number | null).filter((x): x is number => x !== null && x !== undefined);

console.log("| 태그 | 한쪽 | 회 | 종류 | n | SE 말끝판단 | A 확정 | B 두뇌 | C | D 목소리 | Eh 사람말끝→첫소리 | Eh p90 | Eh≤500 |");
console.log("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
const heard: string[] = [];
const content: string[] = [];
const sound: string[] = [];
const extra: string[] = [];
for (const tag of tags) {
  const groups = new Map<number, { file: string; j: { delayMs: number; costUsd: number; marks: Mark[] } }[]>();
  for (const f of fs.readdirSync(dir).filter((f) => f.startsWith("bench-new-") && f.includes(`-${tag}`)).sort()) {
    const j = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
    groups.set(j.delayMs, [...(groups.get(j.delayMs) ?? []), { file: f, j }]);
  }
  for (const [d, runs] of [...groups].sort((a, b) => a[0] - b[0])) {
    const all = runs.flatMap((r) => analyze(r.j.marks));
    const rows = CLEAN ? all.filter((r) => !r.stall && !r.noAnswer) : all;
    const kinds = [["ack", (r: Row) => r.kind === "ack"], ["answer", (r: Row) => r.kind === "answer"], ["먼저 꺼냄 등", (r: Row) => r.kind !== "ack" && r.kind !== "answer"]] as const;
    for (const [name, pick] of kinds) {
      const rs = rows.filter(pick);
      if (!rs.length) continue;
      const eh = num(rs, "Eh");
      console.log(`| ${tag} | ${d} | ${runs.length} | ${name} | ${rs.length} | ${stat(num(rs, "SE"))} | ${stat(num(rs, "A"))} | ${stat(num(rs, "B"))} | ${q(num(rs, "C"), 0.5)} | ${stat(num(rs, "D"))} | ${stat(eh)} | ${q(eh, 0.9)} | ${eh.filter((x) => x <= 500).length}/${eh.length} |`);
    }
    // 소리가 빈 것 (bench 폰 스피커가 같은 도착 순서로 예전/새 재생기를 견줌, 11/14)
    const clips = runs.flatMap((r) => r.j.marks.filter((m) => m.kind === "phone_clip").map((m) => m.data as { gaps: number; gapMs: number; oldGaps: number; oldGapMs: number; startDelayMs: number | null }));
    if (clips.length) {
      const sum = (k: "gaps" | "gapMs" | "oldGaps" | "oldGapMs") => clips.reduce((a, c) => a + (c[k] ?? 0), 0);
      const sd = clips.map((c) => c.startDelayMs).filter((x): x is number => typeof x === "number");
      sound.push(`| ${tag} | ${d} | ${clips.length} | ${sum("oldGaps")} / ${Math.round(sum("oldGapMs"))}ms (${clips.filter((c) => c.oldGaps).length}개) | ${sum("gaps")} / ${Math.round(sum("gapMs"))}ms (${clips.filter((c) => c.gaps).length}개) | ${q(sd, 0.5)} / ${q(sd, 0.9)} / ${q(sd, 1)} |`);
    }
    const afAll = runs.flatMap((r) => answerFirst(r.j.marks));
    const af = CLEAN ? afAll.filter((x) => !x.stall) : afAll;
    const pick = (k: "Eh" | "D" | "toReq" | "model" | "toSpeak" | "gap") => af.map((x) => x[k]).filter((x): x is number => typeof x === "number");
    content.push(`| ${tag} | ${d} | ${af.length} | ${stat(pick("Eh"))} | ${q(pick("Eh"), 0.9)} | ${q(pick("toReq"), 0.5)} | ${q(pick("model"), 0.5)} | ${q(pick("toSpeak"), 0.5)} | ${q(pick("D"), 0.5)} | ${q(pick("gap"), 0.5)} |`);
    const fhAll = runs.flatMap((r) => firstHeard(r.j.marks));
    const fh = CLEAN ? fhAll.filter((x) => !x.stall) : fhAll;
    if (CLEAN) dropped.push(`${tag} 한쪽 ${d}: 대답 줄 ${all.length - rows.length}/${all.length}개, 사람 말 ${fhAll.length - fh.length}/${fhAll.length}개 뺌`);
    const byKind = (k?: string) => fh.filter((x) => !k || x.kind === k).map((x) => x.Eh);
    heard.push(`| ${tag} | ${d} | ${fh.length} | ${stat(byKind())} | ${q(byKind(), 0.9)} | ${byKind().filter((x) => x <= 500).length}/${fh.length} | ${fh.filter((x) => x.cut).length} | ${["ack", "think", "answer"].map((k) => `${k} ${byKind(k).length}개 ${q(byKind(k), 0.5)}`).join(", ")} |`);
    const finals = runs.map((r) => r.j.marks.filter((m) => m.kind === "cond_final").length);
    const barge = runs.map((r) => r.j.marks.filter((m) => m.kind === "cond_barge_in").length);
    const cost = runs.reduce((a, r) => a + r.j.costUsd, 0);
    // 미리 돌린 것: 받침말 미리(그중 final이 부르는 꼴이 아닌 것 = 잘못 낸 받침말), 대답 미리 시작/씀/버림 (두뇌 partialLog)
    let early = 0;
    let wrong = 0;
    let preStart = 0;
    let preUsed = 0;
    let preDrop = 0;
    for (const r of runs) {
      const log = (r.j as unknown as { partialLog?: { uttId: number; reason: string }[] }).partialLog ?? [];
      const finalText = new Map(r.j.marks.filter((m) => m.kind === "phone_final").map((m) => [(m.data as { id: number }).id, (m.data as { text: string }).text]));
      for (const x of log) {
        if (x.reason === "받침말 미리") {
          early++;
          const t = finalText.get(x.uttId) ?? "";
          if (t && !(hasWakeWord(t) && (isVocative(t) || isCommaCall(t)))) wrong++; // 빈 final(받아쓰기 멎음)은 셀 수 없어 뺀다
        }
        if (x.reason.startsWith("대답 미리 시작")) preStart++;
        if (x.reason === "대답 미리 씀") preUsed++;
        if (x.reason.startsWith("대답 미리 버림")) preDrop++;
      }
    }
    extra.push(`| ${tag} | ${d} | ${finals.join(",")} | ${barge.join(",")} | ${early} (잘못 ${wrong}) | ${preStart}/${preUsed}/${preDrop} | $${cost.toFixed(3)} |`);
  }
}
console.log("\n사람이 처음 듣는 소리 (사람 말 하나마다, 받침말·생각 소리·대답 중 먼저 닿은 것)\n");
console.log("| 태그 | 한쪽 | 말 수 | Eh 중앙 (범위) | p90 | ≤500 | 말 사이 끼어듦 | 종류별 중앙 |");
console.log("| --- | --- | --- | --- | --- | --- | --- | --- |");
for (const l of heard) console.log(l);
if (sound.length) {
  console.log("\n폰에서 소리가 빈 것 (같은 도착 순서로 예전 재생기와 흔들림 받이를 견줌). 빈 횟수 / 빈 시간 합 (빈 일이 있던 소리 수)\n");
  console.log("| 태그 | 한쪽 | 소리 수 | 예전 재생기 | 흔들림 받이 | 첫 소리 늦어짐 중앙/p90/최대 ms |");
  console.log("| --- | --- | --- | --- | --- | --- |");
  for (const l of sound) console.log(l);
}
console.log("\n대답 내용의 첫 소리 (사람 말마다 첫 대답 문장, 사람 말 끝 → 폰). 두뇌 몫: final→호출, 모델 첫 구, 첫 구→speak\n");
console.log("| 태그 | 한쪽 | 말 수 | Eh 중앙 (범위) | p90 | final→호출 | 모델 첫 구 | 첫 구→speak | 목소리 D | 받침말 뒤 |");
console.log("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
for (const l of content) console.log(l);
console.log("\n| 태그 | 한쪽 | 회차별 final 수 | 회차별 barge_in | 받침말 미리 (잘못) | 대답 미리 시작/씀/버림 | 모델 값 |");
console.log("| --- | --- | --- | --- | --- | --- | --- |");
for (const l of extra) console.log(l);
if (dropped.length) {
  console.log("\n뺀 것 (--clean: Soniox 멎음·빈 final인 말, 모델 실패 사과)\n");
  for (const l of dropped) console.log(`- ${l}`);
}
