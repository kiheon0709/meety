// /metrics에 덧붙이는 칸 (services/realtime/server.ts extraMetrics).
// 옛 코드는 덧붙인 칸을 원래 칸 뒤에 그대로 펼쳐서, metrics() 콜백이 원래 칸(worker, meetings 등)을 덮어쓸 수 있었다.
// 원래 칸이 이긴다. 콜백이 없으면 /metrics는 원래 칸 그대로다 (칸 이름과 차례).
import { afterEach, describe, expect, it } from "vitest";
import type { BrainPort, StreamHandlers } from "../../src/components/live/client";
import { startRtServer, type RtServer } from "../../services/realtime/server";

const stubBrain = (): BrainPort => ({
  async post() {
    return { ok: true, status: 200, json: async () => ({}) };
  },
  open(_q, h: StreamHandlers) {
    setTimeout(() => h.open(), 0);
    return { close() {} };
  },
});

let rt: RtServer | undefined;
afterEach(async () => {
  await rt?.close();
  rt = undefined;
});
const start = async (metrics?: () => Record<string, unknown>) => {
  rt = await startRtServer({ port: 0, host: "127.0.0.1", ticketSecret: "s", voiceUrl: "ws://127.0.0.1:1/ws", brain: stubBrain, workerId: "rt-metrics-test", ...(metrics ? { metrics } : {}) });
  return rt;
};
const get = async (s: RtServer) => (await fetch(`http://127.0.0.1:${s.port}/metrics`)).json() as Promise<Record<string, unknown>>;
// 시각과 메모리처럼 부를 때마다 달라지는 칸은 견주지 않는다
const STEADY = (m: Record<string, unknown>) => Object.fromEntries(Object.entries(m).filter(([k]) => !["uptimeS", "rssMb", "heapMb"].includes(k)));

describe("/metrics 덧붙인 칸", () => {
  it("콜백이 없으면 원래 칸 그대로 (이름과 차례)", async () => {
    const m = await get(await start());
    expect(Object.keys(m)).toEqual(["worker", "meetings", "phones", "draining", "uptimeS", "rssMb", "heapMb", "hops", "stt", "capacity"]);
    expect(STEADY(m)).toEqual({ worker: "rt-metrics-test", meetings: 0, phones: 0, draining: false, hops: {}, stt: { down: 0, limit: 0 }, capacity: null });
  });

  it("콜백이 원래 칸과 같은 이름을 내도 원래 칸이 이기고, 다른 칸만 뒤에 붙는다", async () => {
    const base = Object.keys(await get(await start()));
    await rt!.close();
    // 원래 칸 이름 모두에 엉뚱한 값을 넣는다 (원래 칸이 늘면 이 목록도 같이 는다)
    const junk = Object.fromEntries(base.map((k) => [k, "덮어씀"]));
    const m = await get(await start(() => ({ ...junk, trailStore: { accepted: 3 } })));
    expect(Object.keys(m)).toEqual([...base, "trailStore"]);
    for (const k of base) expect(m[k], k).not.toBe("덮어씀");
    expect(STEADY(m)).toEqual({ worker: "rt-metrics-test", meetings: 0, phones: 0, draining: false, hops: {}, stt: { down: 0, limit: 0 }, capacity: null, trailStore: { accepted: 3 } });
  });

  it("콜백이 던지거나 객체가 아닌 것을 내면 원래 칸만", async () => {
    for (const f of [
      () => {
        throw new Error("x");
      },
      () => "abc" as unknown as Record<string, unknown>,
      () => [1, 2] as unknown as Record<string, unknown>,
      () => null as unknown as Record<string, unknown>,
    ]) {
      const m = await get(await start(f));
      expect(Object.keys(m)).toEqual(["worker", "meetings", "phones", "draining", "uptimeS", "rssMb", "heapMb", "hops", "stt", "capacity"]);
      await rt!.close();
      rt = undefined;
    }
  });
});
