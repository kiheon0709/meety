// 부름 대답 묶기 (11/14 call-answer): bench 결과에서 부르는 말마다 대답을 받았나, 첫 소리(받침말 포함)와 대답 내용 첫 소리를 사람 말 끝부터 잰다.
//   npx tsx services/realtime/bench-call.ts <결과 폴더> 태그앞부분 [태그앞부분 …]
// 부르는 말: 새 규칙(rules.ts)으로 부르는 꼴이거나, 물음 없는 부름 바로 뒤 8초 안의 말. "대답 내용"은 kind answer의 첫 소리(받침말 ack 말고).
// 같은 자: bench-analyze.ts의 Eh (사람 말 끝 = 음성 서버 t1 − 164ms → 폰 첫 조각). 재는 자리는 latency-500과 같다
import fs from "node:fs";
import path from "node:path";
import { analyze, firstHeard, type Mark } from "./bench-analyze";
import { callWithoutQuestion, hasWakeWord, isBareCall, isCommaCall, isTrailingCall, isVocative, joinWakeSplits } from "../../src/lib/live/rules";

const [dir, ...tags] = process.argv.slice(2);
const q = (a: number[], p: number) => {
  const s = [...a].sort((x, y) => x - y);
  if (!s.length) return NaN;
  const i = (s.length - 1) * p;
  const lo = Math.floor(i);
  return Math.round(s[lo] + (s[Math.min(lo + 1, s.length - 1)] - s[lo]) * (i - lo));
};
const st = (a: number[]) => (a.length ? `${q(a, 0.5)} (${q(a, 0)}~${q(a, 1)})` : "-");
const callShaped = (t: string) => {
  const x = joinWakeSplits(t);
  return hasWakeWord(x) && (isVocative(x) || isCommaCall(x) || isBareCall(x) || isTrailingCall(x));
};
console.log("| 태그 | 한쪽 | 회 | 부름 | 대답 받음 | 첫 소리 Eh 중앙 (범위) | ≤500 | 대답 내용 첫 소리 Eh 중앙 (범위) | ≤500 | 말 사이 끼어듦 | 초안 시작/말함/버림/틀림 | 모델 값 |");
console.log("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
const missed: string[] = [];
for (const tag of tags) {
  const files = fs.readdirSync(dir).filter((f) => f.startsWith("bench-new-") && f.includes(`-${tag}-`)).sort();
  const byDelay = new Map<number, { f: string; j: { delayMs: number; costUsd: number; marks: Mark[]; partialLog?: { uttId: number; reason: string }[] } }[]>();
  for (const f of files) {
    const j = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
    byDelay.set(j.delayMs, [...(byDelay.get(j.delayMs) ?? []), { f, j }]);
  }
  for (const [d, runs] of byDelay) {
    let calls = 0;
    let got = 0;
    const first: number[] = [];
    const content: number[] = [];
    let cut = 0;
    let heardN = 0;
    const dr = { start: 0, said: 0, drop: 0, wrong: 0 };
    let cost = 0;
    for (const { f, j } of runs) {
      cost += j.costUsd;
      const rows = analyze(j.marks);
      const fh = firstHeard(j.marks);
      heardN += fh.length;
      cut += fh.filter((x) => x.cut).length;
      const finals = j.marks.filter((m) => m.kind === "phone_final").map((m) => m.data as { id: number; text: string; t1: number }).filter((x) => x.text);
      for (let i = 0; i < finals.length; i++) {
        const fin = finals[i];
        if (!callShaped(fin.text)) continue;
        calls++;
        // 물음 없는 부름이면 다음 말까지 대답으로 친다 (맨 부름 "네?" 뒤 물음의 대답)
        const ids = [fin.id];
        if (callWithoutQuestion(joinWakeSplits(fin.text)) && finals[i + 1]) ids.push(finals[i + 1].id);
        const mine = rows.filter((r) => r.finalId !== null && ids.includes(r.finalId) && r.Eh !== null);
        if (!mine.length) {
          missed.push(`${f}: "${fin.text}"`);
          continue;
        }
        got++;
        const own = mine.filter((r) => r.finalId === fin.id);
        if (own.length) first.push(Math.min(...own.map((r) => r.Eh as number)));
        // 대답 내용: 물음이 있는 그 말(물음 없는 부름이면 다음 말)의 첫 answer
        const qid = ids[ids.length - 1];
        const ans = mine.filter((r) => r.kind === "answer" && r.finalId === qid);
        if (ans.length) content.push(Math.min(...ans.map((r) => r.Eh as number)));
      }
      for (const x of j.partialLog ?? []) {
        if (x.reason.startsWith("초안 시작")) dr.start++;
        if (x.reason.startsWith("초안 말함")) dr.said++;
        if (x.reason.startsWith("초안 버림")) dr.drop++;
        if (x.reason.startsWith("초안 틀림")) dr.wrong++;
      }
    }
    const le = (a: number[]) => `${a.filter((x) => x <= 500).length}/${a.length}`;
    console.log(`| ${tag} | ${d} | ${runs.length} | ${calls} | ${got} | ${st(first)} | ${le(first)} | ${st(content)} | ${le(content)} | ${cut}/${heardN} | ${dr.start}/${dr.said}/${dr.drop}/${dr.wrong} | $${cost.toFixed(3)} |`);
  }
}
if (missed.length) {
  console.log("\n대답 없는 부름\n");
  for (const x of missed) console.log(`- ${x}`);
}
