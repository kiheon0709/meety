// 베타 팀 시간 한도 (MEETY_TEAM_MAX_MINUTES): 회의를 열 때 받은 팀의 남은 시간(secondsLeft)만큼 두뇌가 재서,
// 남은 1분에 time_left를 한 번 내고, 다 되면 말로 끝낼 때와 같은 길(체크리스트 final, 정리)로 끝낸다
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { createSpace } from "../../src/lib/service";
import { getMeeting, shutdownMeetings, startMeeting, subscribe, type OutEvent } from "../../src/lib/live/meeting";
import { watchTimeLimit } from "../../src/lib/live/brain/time-limit";
import { leftText, minutesText, teamLimitLine, teamMaxMinutes } from "../../src/lib/live/time-limit";
import { initState, reduce } from "../../src/components/live/state";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (ok: () => boolean, ms = 3000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(10)) if (ok()) return;
  throw new Error("기다려도 안 됨");
};
process.env.LIVE_AUTO_PROCESS = "0";
const env = process.env.MEETY_TEAM_MAX_MINUTES;
afterEach(() => {
  if (env === undefined) delete process.env.MEETY_TEAM_MAX_MINUTES;
  else process.env.MEETY_TEAM_MAX_MINUTES = env;
});
afterAll(() => shutdownMeetings());

function open(secondsLeft?: number) {
  const sp = createSpace("한도");
  const m = startMeeting({ spaceId: sp.id, title: "짧은 회의", agenda: [], intensity: "mid", participants: ["기헌", "준영"], ...(secondsLeft !== undefined ? { secondsLeft } : {}) } as Parameters<typeof startMeeting>[0]);
  const evs: OutEvent[] = [];
  subscribe(m, (e) => evs.push(e));
  return { m, evs, types: () => evs.map((e) => e.type as string) };
}
const leftEv = (evs: OutEvent[]) => evs.find((e) => (e.type as string) === "time_left") as unknown as { seconds: number; teamMin: number; endsAt: number } | undefined;

describe("베타 팀 시간 한도", () => {
  it("값 읽기와 글: 없거나 0이나 이상한 값이면 한도 없음", () => {
    delete process.env.MEETY_TEAM_MAX_MINUTES;
    expect(teamMaxMinutes()).toBe(0);
    process.env.MEETY_TEAM_MAX_MINUTES = "0";
    expect(teamMaxMinutes()).toBe(0);
    process.env.MEETY_TEAM_MAX_MINUTES = "abc";
    expect(teamMaxMinutes()).toBe(0);
    process.env.MEETY_TEAM_MAX_MINUTES = "10";
    expect(teamMaxMinutes()).toBe(10);
    expect(minutesText(10)).toBe("10분");
    expect(leftText(60)).toBe("1분");
    expect(leftText(150)).toBe("2분 30초");
    expect(leftText(42)).toBe("42초");
    expect(teamLimitLine(10)).toBe("베타는 팀마다 회의를 모두 합쳐 10분까지예요");
  });

  it("남은 시간이 1분이 안 되면 열자마자 알리고, 다 되면 체크리스트 final로 끝낸다", async () => {
    const { m, evs, types } = open();
    watchTimeLimit(m, 0.3, 10, 10); // 0.3초 남은 팀
    await until(() => types().includes("time_left"));
    expect(m.ended).toBe(false);
    const ev = leftEv(evs)!;
    expect(ev.teamMin).toBe(10);
    expect(ev.endsAt).toBe(m.startedAt + 300);
    await until(() => evs.some((e) => e.type === "checklist" && e.final));
    expect(m.ended).toBe(true);
    expect(types().filter((t) => t === "time_left")).toHaveLength(1);
  });

  it("남은 시간이 1분보다 길면 끝나기 1분 전까지 알리지 않는다", async () => {
    const { m, types } = open();
    watchTimeLimit(m, 61, 10, 10);
    await sleep(200);
    expect(types()).not.toContain("time_left");
    m.startedAt -= 2000; // 1분 전을 지난 것으로
    await until(() => types().includes("time_left"));
    expect(m.ended).toBe(false);
  });

  it("회의를 열 때 secondsLeft가 있으면 걸리고, 없으면 안 걸린다", async () => {
    const a = open(1);
    const b = open();
    await until(() => a.m.ended, 5000);
    await sleep(300);
    expect(b.m.ended).toBe(false);
    expect(b.types()).not.toContain("time_left");
  });

  it("먼저 끝난 회의나 이어받아 시작 시각이 바뀐 회의는 그 시각으로 잰다", async () => {
    const a = open();
    watchTimeLimit(a.m, 0.3, 10, 10);
    a.m.ended = true; // 사람이 먼저 끝냄
    const b = open();
    watchTimeLimit(b.m, 0.3, 10, 10);
    b.m.startedAt = Date.now() + 120_000; // 이어받은 회의: 시작 시각이 기록 값으로 바뀐다 (여기선 아직 멀었다)
    await sleep(400);
    expect(a.types()).not.toContain("time_left");
    expect(b.types()).not.toContain("time_left");
    expect(b.m.ended).toBe(false);
    expect(getMeeting(b.m.id)).toBe(b.m);
  });

  it("화면: time_left를 받으면 알림과 끝나는 때를 둔다", () => {
    const s = reduce(initState(), { src: "agent", ev: { type: "time_left", seconds: 60, teamMin: 10, endsAt: 123 } });
    expect(s.endsAt).toBe(123);
    expect(s.toast?.text).toBe("베타 시간이 1분 남았어요. 시간이 되면 회의를 끝내고 정리해요. 베타는 팀마다 회의를 모두 합쳐 10분까지예요.");
    expect(s.toast?.tone).toBe("warn");
  });
});
