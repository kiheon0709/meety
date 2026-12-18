// 미티 소리 → Discord 재생기 (진짜 @discordjs/voice AudioPlayer, Discord 연결 없이): 틀기 시작과 끝을 알고, 끊으면 바로 멈춘다
import { AudioPlayerStatus, createAudioPlayer, NoSubscriberBehavior } from "@discordjs/voice";
import { describe, expect, it } from "vitest";
import { discordPlayer } from "../../services/discord/voice";

// 24kHz 모노 PCM을 조각으로 흘리는 몸통
function body(seconds: number, chunks = 4): ReadableStream<Uint8Array> {
  const all = new Uint8Array(24000 * 2 * seconds);
  for (let i = 0; i < all.length; i += 2) all[i + 1] = (i / 2) % 7; // 조용하지 않게
  const step = Math.ceil(all.length / chunks);
  let o = 0;
  return new ReadableStream({
    pull(c) {
      if (o >= all.length) return c.close();
      c.enqueue(all.subarray(o, o + step));
      o += step;
    },
  });
}

describe("Discord 재생기", () => {
  it("틀기 시작하면 first, 다 틀면 done(true)", async () => {
    const ap = createAudioPlayer({ behaviors: { noSubscriber: NoSubscriberBehavior.Play, maxMissedFrames: 50 } });
    const t0 = Date.now();
    const clip = discordPlayer(ap)(body(0.4), 24000);
    await clip.first;
    expect(ap.state.status).toBe(AudioPlayerStatus.Playing);
    const ok = await clip.done;
    expect(ok).toBe(true);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(350); // 실시간으로 튼다
    ap.stop(true);
  }, 10_000);

  it("끊으면(사람이 끼어듦) 남은 소리를 버리고 바로 멈춘다", async () => {
    const ap = createAudioPlayer({ behaviors: { noSubscriber: NoSubscriberBehavior.Play, maxMissedFrames: 50 } });
    const clip = discordPlayer(ap)(body(3), 24000);
    await clip.first;
    const t = Date.now();
    clip.stop();
    expect(await clip.done).toBe(false);
    expect(Date.now() - t).toBeLessThan(100);
    await new Promise((r) => setTimeout(r, 60));
    expect(ap.state.status).toBe(AudioPlayerStatus.Idle);
  }, 10_000);

  it("다음 소리가 앞 소리를 밀어내면 앞 소리는 끝난 것으로 친다", async () => {
    const ap = createAudioPlayer({ behaviors: { noSubscriber: NoSubscriberBehavior.Play, maxMissedFrames: 50 } });
    const play = discordPlayer(ap);
    const a = play(body(3), 24000);
    await a.first;
    const b = play(body(0.2), 24000);
    expect(await a.done).toBe(true);
    await b.first;
    expect(await b.done).toBe(true);
    ap.stop(true);
  }, 10_000);
});
