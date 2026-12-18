// 조용함 기다리기: 사람 말이 멎은 뒤 quietMs가 차는 때에 맞춰 바로 (50ms 틱에 묶이지 않게)
import { describe, expect, it } from "vitest";
import { LiveClient } from "../../src/components/live/client";

describe("quiet", () => {
  it("말 끝 뒤 300ms가 차는 때에 맞춰 풀린다", async () => {
    const c = new LiveClient({
      meetingId: "m",
      brain: "",
      voiceUrl: "ws://v/ws",
      dispatch() {},
      brainPort: { post: async () => ({ ok: true, status: 200, json: async () => ({}) }), open: () => ({ close() {} }) },
      audio: { play: () => ({ done: Promise.resolve(true), stop() {} }) },
    });
    const times: number[] = [];
    for (let i = 0; i < 5; i++) {
      const ago = 255 + i * 7; // 300ms까지 45~17ms 남음
      (c as unknown as { lastSpeechEnd: number }).lastSpeechEnd = Date.now() - ago;
      const t = Date.now();
      expect(await (c as unknown as { quiet(u?: boolean): Promise<boolean> }).quiet()).toBe(true);
      times.push(Date.now() - t - (300 - ago)); // 남은 시간보다 얼마나 늦었나
    }
    expect(Math.max(...times)).toBeLessThan(15);
    c.close();
  });

  // 11/13 지연 500ms: 부름 대답(reply)은 replyQuietMs를 주고 말끝 확률이 높을 때만 짧게, final 전이어도 (받침말 미리)
  const mk = (extra: Record<string, unknown> = {}) => {
    const posts: { path: string; body: unknown }[] = [];
    const c = new LiveClient({
      meetingId: "m",
      brain: "",
      voiceUrl: "ws://v/ws",
      dispatch() {},
      brainPort: { post: async (path: string, body: unknown) => (posts.push({ path, body }), { ok: true, status: 200, json: async () => ({}) }), open: () => ({ close() {} }) },
      audio: { play: () => ({ done: Promise.resolve(true), stop() {} }) },
      ...extra,
    });
    (c as unknown as { forwarding: boolean }).forwarding = true;
    return { c, posts, q: c as unknown as { quiet(u?: boolean, r?: boolean): Promise<boolean> } };
  };
  const ended = (c: LiveClient, turn?: number) => {
    c.onVoice({ type: "speech_start", id: 1, t: 0 });
    c.onVoice({ type: "partial", id: 1, text: "미티야, 지난번 비용 얼마였지", stable: 10 });
    c.onVoice({ type: "speech_end", id: 1, t0: 0, t1: 2, ...(turn !== undefined ? { turn } : {}) });
  };
  it("replyQuietMs가 없으면 부름 대답도 300ms와 final을 기다린다 (기본 그대로)", async () => {
    const { c, q } = mk();
    ended(c, 0.95);
    const t = Date.now();
    const ok = q.quiet(false, true);
    setTimeout(() => c.onVoice({ type: "final", id: 1, t0: 0, t1: 2, text: "미티야, 지난번 비용 얼마였지?" }), 100);
    expect(await ok).toBe(true);
    expect(Date.now() - t).toBeGreaterThanOrEqual(290);
    c.close();
  });
  it("replyQuietMs=0, 말끝 확률 높음: final 전에 바로", async () => {
    const { c, q } = mk({ replyQuietMs: 0 });
    ended(c, 0.95);
    const t = Date.now();
    expect(await q.quiet(false, true)).toBe(true);
    expect(Date.now() - t).toBeLessThan(30);
    // 부름 대답이 아닌 말(먼저 꺼내는 말)은 그대로 기다린다
    const t2 = Date.now();
    const other = q.quiet(false, false);
    setTimeout(() => c.onVoice({ type: "final", id: 1, t0: 0, t1: 2, text: "미티야" }), 50);
    await other;
    expect(Date.now() - t2).toBeGreaterThanOrEqual(250);
    c.close();
  });
  it("replyQuietMs=0이어도 말끝 확률이 낮으면 300ms", async () => {
    const { c, q } = mk({ replyQuietMs: 0 });
    ended(c, 0.3);
    const t = Date.now();
    const ok = q.quiet(false, true);
    setTimeout(() => c.onVoice({ type: "final", id: 1, t0: 0, t1: 2, text: "미티야" }), 50);
    expect(await ok).toBe(true);
    expect(Date.now() - t).toBeGreaterThanOrEqual(290);
    c.close();
  });
  it("earlyAck: 말끝 확률이 높은 speech_end에서 마지막 partial을 end로 두뇌에 넘긴다 (낮으면 안 넘김, 끄면 안 넘김)", async () => {
    for (const [extra, turn, want] of [[{ earlyAck: true }, 0.95, 1], [{ earlyAck: true }, 0.3, 0], [{}, 0.95, 0]] as const) {
      const { c, posts } = mk(extra);
      ended(c, turn);
      await new Promise((r) => setTimeout(r, 5));
      const ends = posts.filter((p) => p.path === "partial" && (p.body as { end?: boolean }).end);
      expect(ends.length).toBe(want);
      if (want) expect(ends[0].body).toMatchObject({ id: 1, text: "미티야, 지난번 비용 얼마였지", end: true });
      c.close();
    }
  });
});
