// 미티가 스스로 나가기 (services/discord/presence.ts): 음성 상태 이벤트로 사람 수를 세어 빈 채널이면 잠깐 뒤 끝내고,
// 말이 오래 없으면 묻고 나간다 (11/14 06시 기헌: "디코 끝나서 난 나왔는데, 미티는 왜 안 나오냐")
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Presence, presenceOpts, type LeaveWhy } from "../../services/discord/presence";
import { LEAVE } from "../../services/discord/text";

const CH = "voice-1";
const OPTS = { emptyMs: 60_000, idleMs: 10 * 60_000, graceMs: 120_000 };
function make(opts = OPTS) {
  const left: LeaveWhy[] = [];
  let warned = 0;
  let emptied = 0;
  const p = new Presence(CH, opts, { warn: () => warned++, leave: (w) => left.push(w), empty: () => emptied++ });
  return { p, left, warned: () => warned, emptied: () => emptied };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("빈 채널", () => {
  it("사람이 모두 나가면(봇만 남으면) 바로 알리고 1분 뒤 한 번 끝낸다", () => {
    const { p, left, emptied } = make();
    p.start(["u1", "u2"]);
    p.voice("u1", false, CH, null);
    vi.advanceTimersByTime(60_000);
    expect(left).toEqual([]);
    expect(p.count()).toBe(1);
    p.voice("u2", false, CH, "other-channel"); // 다른 채널로 옮김
    expect(p.count()).toBe(0);
    expect(emptied()).toBe(1);
    vi.advanceTimersByTime(59_999);
    expect(left).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(left).toEqual(["empty"]);
    vi.advanceTimersByTime(600_000);
    expect(left).toEqual(["empty"]); // 한 번만, 말 없음 타이머도 멈춤
  });

  it("기다리는 사이 누가 다시 들어오면 그대로 이어 간다", () => {
    const { p, left, emptied } = make();
    p.start(["u1"]);
    p.voice("u1", false, CH, null);
    vi.advanceTimersByTime(50_000);
    p.voice("u1", false, null, CH);
    vi.advanceTimersByTime(60_000);
    expect(left).toEqual([]);
    p.voice("u1", false, CH, null); // 다시 나가면 다시 알리고 다시 1분
    expect(emptied()).toBe(2);
    vi.advanceTimersByTime(60_000);
    expect(left).toEqual(["empty"]);
  });

  it("봇(미티 말고 다른 봇 포함)은 세지 않는다. 다른 채널 사람의 들고 남도 안 센다", () => {
    const { p, left } = make();
    p.start(["u1"]);
    p.voice("music-bot", true, null, CH);
    p.voice("u9", false, null, "other-channel");
    p.voice("u1", false, CH, null);
    vi.advanceTimersByTime(60_000);
    expect(left).toEqual(["empty"]);
  });

  it("아무도 없는 채널에 열리면 바로 기다리기 시작한다", () => {
    const { p, left } = make();
    p.start([]);
    vi.advanceTimersByTime(60_000);
    expect(left).toEqual(["empty"]);
  });

  it("음소거, 화면 공유처럼 채널은 그대로인 상태 바뀜은 수를 안 바꾼다", () => {
    const { p } = make();
    p.start(["u1", "u2"]);
    p.voice("u1", false, CH, CH);
    expect(p.count()).toBe(2);
  });
});

describe("말 없음", () => {
  it("10분 말이 없으면 묻고, 2분 더 없으면 끝낸다", () => {
    const { p, left, warned } = make();
    p.start(["u1"]);
    vi.advanceTimersByTime(10 * 60_000 - 1);
    expect(warned()).toBe(0);
    vi.advanceTimersByTime(1);
    expect(warned()).toBe(1);
    vi.advanceTimersByTime(120_000);
    expect(left).toEqual(["idle"]);
  });

  it("물은 뒤에 누가 말하면 계속하고 다시 10분을 잰다", () => {
    const { p, left, warned } = make();
    p.start(["u1"]);
    vi.advanceTimersByTime(10 * 60_000 + 60_000);
    p.talk();
    vi.advanceTimersByTime(120_000);
    expect(left).toEqual([]);
    vi.advanceTimersByTime(10 * 60_000);
    expect(warned()).toBe(2);
  });

  it("DISCORD_IDLE_MIN=0이면 안 본다", () => {
    const { p, left, warned } = make({ ...OPTS, idleMs: 0 });
    p.start(["u1"]);
    vi.advanceTimersByTime(3 * 3600_000);
    expect(warned()).toBe(0);
    expect(left).toEqual([]);
  });
});

describe("값과 글", () => {
  it("환경변수 (없거나 이상하면 기본값)", () => {
    expect(presenceOpts({})).toEqual({ emptyMs: 60_000, idleMs: 600_000, graceMs: 120_000 });
    expect(presenceOpts({ DISCORD_EMPTY_S: "30", DISCORD_IDLE_MIN: "0", DISCORD_IDLE_GRACE_S: "60" })).toEqual({ emptyMs: 30_000, idleMs: 0, graceMs: 60_000 });
    expect(presenceOpts({ DISCORD_EMPTY_S: "abc", DISCORD_IDLE_MIN: "-1" })).toEqual({ emptyMs: 60_000, idleMs: 600_000, graceMs: 120_000 });
  });
  it("나갈 때 글", () => {
    expect(LEAVE.emptySoon(60_000)).toBe("다들 나가셔서 1분 뒤에 회의를 마칠게요. 다시 들어오시면 이어서 해요.");
    expect(LEAVE.emptySoon(30_000)).toBe("다들 나가셔서 30초 뒤에 회의를 마칠게요. 다시 들어오시면 이어서 해요.");
    expect(LEAVE.idleWarn(120_000)).toBe("아직 계세요? 말이 없으면 2분 뒤에 나갈게요.");
    expect(LEAVE.idleWarn(30_000)).toBe("아직 계세요? 말이 없으면 30초 뒤에 나갈게요.");
  });
});

describe("자동 받기가 보는 회의 수 (/health meetings)", () => {
  it("끝났지만 요약을 아직 안 올린 Discord 회의도 센다 (busy)", async () => {
    vi.useRealTimers();
    const { startRtServer } = await import("../../services/realtime/server");
    let pending = 2;
    const rt = await startRtServer({ ticketSecret: "s", voiceUrl: "ws://127.0.0.1:9/ws", brain: () => ({}) as never, busy: () => pending });
    try {
      const health = async () => ((await (await fetch(`${rt.url.replace(/^ws/, "http").replace(/\/rt$/, "")}/health`)).json()) as { meetings: number }).meetings;
      expect(await health()).toBe(2);
      pending = 0;
      expect(await health()).toBe(0);
    } finally {
      await rt.close();
    }
  });
});
