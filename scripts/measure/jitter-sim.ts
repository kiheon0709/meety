// 미티 소리 흔들림 흉내 (11/14): 실제 Soniox 조각 도착(tests/realtime/results/soniox-chunks-jiwoo-20261114.json, Jiwoo 12문장)을
// 작업자가 0.1초 덩어리로 나눠 흔들리는 망으로 폰에 보낸다고 치고, 예전 재생기(오는 대로 지금+20ms)와 흔들림 받이(jitter.ts)가
// 같은 도착 순서로 소리를 걸었을 때 소리가 빈 횟수, 빈 시간, 첫 소리 늦어짐을 견준다. 모델·목소리를 안 부른다(돈 0).
//   npx tsx scripts/measure/jitter-sim.ts [--trials 200]
import fs from "node:fs";
import { JITTER, JitterSchedule, newJitterState } from "../../src/components/live/jitter";

const trials = Number(process.argv[process.argv.indexOf("--trials") + 1] || 200);
const sentences = JSON.parse(fs.readFileSync("tests/realtime/results/soniox-chunks-jiwoo-20261114.json", "utf8")) as [number, number][][];
const FRAME = 4800; // 작업자 폰 덩어리 (24kHz 0.1초)
type Net = { name: string; base: number; jitter: number; stallEveryMs?: number; stallMs?: number; spikeP?: number; spike?: [number, number] };
const NETS: Net[] = [
  { name: "N0 흔들림 없음 (한쪽 50ms)", base: 50, jitter: 0 },
  { name: "N1 한쪽 50±40ms, 20초마다 300ms 멎음", base: 50, jitter: 40, stallEveryMs: 20000, stallMs: 300 },
  { name: "N2 핫스팟 흉내: 50±40ms, 덩어리마다 2%로 300~600ms 튐", base: 50, jitter: 40, spikeP: 0.02, spike: [300, 600] },
];

function run(net: Net, rnd: () => number) {
  const state = newJitterState();
  let tGlobal = rnd() * 20000; // 멎음 위상
  const out: { oldGaps: number; oldMs: number; newGaps: number; newMs: number; delay: number }[] = [];
  for (const ch of sentences) {
    // 덩어리마다 보낸 때 → 폰에 닿는 때 (차례 지킴)
    const arrivals: { at: number; dur: number }[] = [];
    let last = 0;
    for (const [ms, bytes] of ch) {
      for (let o = 0; o < bytes; o += FRAME) {
        const n = Math.min(FRAME, bytes - o);
        let at = tGlobal + ms + net.base + (rnd() * 2 - 1) * net.jitter;
        if (net.stallEveryMs) {
          const ph = at % net.stallEveryMs;
          if (ph > net.stallEveryMs - net.stallMs!) at += net.stallEveryMs - ph;
        }
        if (net.spikeP && rnd() < net.spikeP) at += net.spike![0] + rnd() * (net.spike![1] - net.spike![0]);
        at = Math.max(at, last);
        last = at;
        arrivals.push({ at, dur: n / 2 / 24000 });
      }
    }
    // 예전 재생기
    let oat = 0, oldGaps = 0, oldMs = 0;
    for (const a of arrivals) {
      const t = a.at / 1000;
      if (oat > 0 && oat < t) {
        oldGaps++;
        oldMs += (t + 0.02 - oat) * 1000;
      }
      oat = Math.max(oat, t + 0.02) + a.dur;
    }
    // 흔들림 받이 (maxWait 타이머까지 흉내: 다음 도착 전에 기한이 오면 그때 튼다)
    let now = 0;
    const s = new JitterSchedule(() => now / 1000, state);
    let firstPlay: number | null = null;
    for (const a of arrivals) {
      const due = s.dueIn();
      if (due !== null && now + due < a.at) {
        now = now + due;
        s.flush();
      }
      now = a.at;
      s.push(a.dur, (at) => (firstPlay ??= at));
    }
    s.flush();
    s.settle();
    out.push({ oldGaps, oldMs, newGaps: s.gaps, newMs: s.gapMs, delay: (firstPlay! - (arrivals[0].at / 1000 + 0.02)) * 1000 });
    tGlobal += (ch[ch.length - 1][0] + 4000); // 문장 사이 쉼
  }
  return out;
}

let seed = 1;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const q = (a: number[], p: number) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor((a.length - 1) * p))];
console.log(`실제 Soniox Jiwoo ${sentences.length}문장 × ${trials}판. 시작 여유 처음 ${JITTER.initStartMs}ms, 다시 쌓기 150ms 이상\n`);
console.log("| 망 | 문장 수 | 예전: 빈 문장 비율 | 예전: 문장당 빈 횟수 / 빈 시간 | 받이: 빈 문장 비율 | 받이: 문장당 빈 횟수 / 빈 시간 | 받이 첫 소리 늦어짐 중앙 / p90 |");
console.log("| --- | --- | --- | --- | --- | --- | --- |");
for (const net of NETS) {
  const all = Array.from({ length: trials }, () => run(net, rnd)).flat();
  const n = all.length;
  const avg = (k: keyof (typeof all)[number]) => all.reduce((a, x) => a + x[k], 0) / n;
  console.log(`| ${net.name} | ${n} | ${((100 * all.filter((x) => x.oldGaps).length) / n).toFixed(1)}% | ${avg("oldGaps").toFixed(2)} / ${avg("oldMs").toFixed(0)}ms | ${((100 * all.filter((x) => x.newGaps).length) / n).toFixed(1)}% | ${avg("newGaps").toFixed(2)} / ${avg("newMs").toFixed(0)}ms | ${q(all.map((x) => x.delay), 0.5).toFixed(0)} / ${q(all.map((x) => x.delay), 0.9).toFixed(0)}ms |`);
}
