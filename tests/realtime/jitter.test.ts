// 미티 소리 흔들림 받이 (src/components/live/jitter.ts, 11/14 실제 시험에서 목소리가 뚝뚝 끊긴 것)
import { describe, expect, it } from "vitest";
import { JITTER, JitterSchedule, newJitterState, Resampler } from "../../src/components/live/jitter";

function clock() {
  let t = 0;
  return { now: () => t, set: (x: number) => (t = x) };
}

describe("JitterSchedule", () => {
  it("문장 첫머리: 시작 여유만큼 쌓이면 튼다 (Soniox 첫 조각 0.3초면 바로)", () => {
    const c = clock();
    const st = newJitterState();
    const s = new JitterSchedule(c.now, st);
    const at: number[] = [];
    s.push(0.3, (t) => at.push(t));
    expect(at).toEqual([JITTER.leadMs / 1000]);
    // 작은 조각들(0.05초)은 시작 여유(0.12초)가 찰 때까지 모았다 한 번에
    const s2 = new JitterSchedule(c.now, newJitterState());
    const at2: number[] = [];
    s2.push(0.05, (t) => at2.push(t));
    s2.push(0.05, (t) => at2.push(t));
    expect(at2).toEqual([]);
    s2.push(0.05, (t) => at2.push(t));
    expect(at2.length).toBe(3);
    expect(at2[1] - at2[0]).toBeCloseTo(0.05);
  });

  it("중간에 비면 한 번에 다시 쌓았다 잇고, 빈 횟수와 빈 시간을 센다", () => {
    const c = clock();
    const st = newJitterState();
    const s = new JitterSchedule(c.now, st);
    const at: number[] = [];
    s.push(0.3, (t) => at.push(t)); // 0.02~0.32
    c.set(0.5); // 조각이 0.18초 늦게 옴 → 빔
    s.push(0.1, (t) => at.push(t)); // 다시 쌓는 중 (0.15초 필요)
    expect(at.length).toBe(1);
    c.set(0.55);
    s.push(0.1, (t) => at.push(t));
    expect(at.length).toBe(3);
    expect(s.gaps).toBe(1);
    expect(s.gapMs).toBeGreaterThan(240); // 0.32 → 0.57
    s.settle();
    expect(st.startMs).toBe(JITTER.initStartMs + JITTER.upMs); // 다음 문장은 더 쌓고 시작
  });

  it("망이 좋으면 시작 여유가 줄고, 늦게 와도 소리가 남아 있으면 그냥 잇는다", () => {
    const c = clock();
    const st = newJitterState();
    for (let i = 0; i < 30; i++) {
      const s = new JitterSchedule(c.now, st);
      s.push(0.3, () => {});
      s.settle();
    }
    expect(st.startMs).toBe(JITTER.minStartMs);
    const s = new JitterSchedule(c.now, st);
    const at: number[] = [];
    c.set(10);
    s.push(0.3, (t) => at.push(t));
    c.set(10.2); // 아직 0.12초 남음
    s.push(0.1, (t) => at.push(t));
    expect(at[1]).toBeCloseTo(10.32);
    expect(s.gaps).toBe(0);
  });

  it("덜 쌓인 채 오래 기다리면(maxWaitMs) 억지로 튼다", () => {
    const c = clock();
    const s = new JitterSchedule(c.now, newJitterState());
    const at: number[] = [];
    s.push(0.02, (t) => at.push(t));
    expect(s.dueIn()).toBe(JITTER.maxWaitMs);
    c.set(0.2);
    expect(s.dueIn()).toBeCloseTo(JITTER.maxWaitMs - 200);
    s.flush();
    expect(at.length).toBe(1);
  });

  it("Resampler: 24kHz 조각을 나눠 넣어도 통째로 바꾼 것과 같다 (이음매에 틈이 없다)", () => {
    const n = 2400;
    const x = Float32Array.from({ length: n }, (_, i) => Math.sin((2 * Math.PI * 220 * i) / 24000));
    const whole = new Resampler(24000, 48000);
    const a = [...whole.push(x), ...whole.end()];
    const parts = new Resampler(24000, 48000);
    const b: number[] = [];
    for (let o = 0; o < n; o += 333) b.push(...parts.push(x.subarray(o, o + 333)));
    b.push(...parts.end());
    expect(b.length).toBe(a.length);
    expect(Math.max(...b.map((v, i) => Math.abs(v - a[i])))).toBeLessThan(1e-6);
    expect(a.length).toBeGreaterThanOrEqual(2 * n - 2);
    // 44.1kHz 같은 나눠지지 않는 비도
    const r1 = new Resampler(24000, 44100);
    const r2 = new Resampler(24000, 44100);
    const c = [...r1.push(x), ...r1.end()];
    const d: number[] = [];
    for (let o = 0; o < n; o += 500) d.push(...r2.push(x.subarray(o, o + 500)));
    d.push(...r2.end());
    expect(Math.max(...d.map((v, i) => Math.abs(v - c[i])))).toBeLessThan(1e-6);
  });
});

