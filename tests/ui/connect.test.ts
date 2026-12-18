import { describe, expect, it } from "vitest";
import { intensityOf, makeMemberConnector, makeRtConnector, mockConnector, startReqOf } from "@/components/live-ui/connect";
import type { Transport } from "@/components/live/transport";
import type { LiveAction } from "@/components/live/state";
import { MockTransport } from "@/components/live/transport";
import { meetings } from "@/lib/client-api/mock-data";

describe("회의 중 화면 연결 자리", () => {
  const m = meetings.find((x) => x.status === "planned")!;
  it("회의 준비 값을 실시간 시작 요청으로 (팀 id가 spaceId 자리)", () => {
    const req = startReqOf("sp_demo", { id: m.id, title: m.title, prep: m.prep });
    expect(req.spaceId).toBe("sp_demo");
    expect(req.meetingId).toBe(m.id); // 잡아 둔 회의를 이어받는다
    expect(req.title).toBe(m.title);
    expect(req.agenda).toEqual(m.prep.agenda);
    expect(req.participants).toEqual(m.prep.participants);
    expect(req.participation).toBe(m.prep.participation);
    expect(req.mode).toBe(m.prep.mode);
    expect(req.host).toBe("기헌");
    expect(req.roles).toBeUndefined(); // 비었으면 보내지 않는다 (회의 종류 기본값)
  });
  it("참여도에서 옛 강도", () => {
    expect(intensityOf(1)).toBe("low");
    expect(intensityOf(5)).toBe("mid");
    expect(intensityOf(8)).toBe("high");
  });
  it("목업 연결은 MockTransport를 돌려준다", async () => {
    const t = await mockConnector("A", 8)({ teamId: "sp_demo", meeting: { id: m.id, title: m.title, prep: m.prep }, dispatch: () => {}, media: null });
    expect(t).toBeInstanceOf(MockTransport);
    t.stop();
  });

  describe("실시간 작업자 연결과 옛 경로로 넘어가기", () => {
    const args = (seen: LiveAction[]) => ({ teamId: "sp_demo", meeting: { id: m.id, title: m.title, prep: m.prep }, dispatch: (a: LiveAction) => void seen.push(a), media: null });
    const okFetch = (async () => new Response(JSON.stringify({ meetingId: "lm_1", controlToken: "k" }))) as typeof fetch;
    const fake = (name: string, onStart?: (d: (a: LiveAction) => void) => void, log: string[] = []) => (_id: string, _s: unknown, d: (a: LiveAction) => void) =>
      ({ name, start: async () => onStart?.(d), stop: () => void log.push(`${name}:stop`), begin: () => void log.push(`${name}:begin`) }) as unknown as Transport & { name: string };
    const real = async () => ({ name: "real" }) as unknown as Transport;

    it("작업자에 붙으면 RtTransport로 회의를 시작한다", async () => {
      const log: string[] = [];
      const c = makeRtConnector({ fetch: okFetch, ticket: async () => ({}), rt: fake("rt", (d) => d({ src: "ui", type: "conn", part: "voice", status: "on" }), log), real });
      const t = (await c(args([]))) as unknown as { name: string };
      expect(t.name).toBe("rt");
      expect(log).toEqual(["rt:begin"]);
    });
    it("붙은 뒤 작업자가 음성 서버 연결 중이라고 다시 보내도(on → connecting) 새 경로 그대로", async () => {
      const log: string[] = [];
      const c = makeRtConnector({
        fetch: okFetch,
        ticket: async () => ({}),
        rt: fake("rt", (d) => { d({ src: "ui", type: "conn", part: "voice", status: "on" }); d({ src: "ui", type: "conn", part: "voice", status: "connecting" }); }, log),
        real,
      });
      expect(((await c(args([]))) as unknown as { name: string }).name).toBe("rt");
      expect(log).toEqual(["rt:begin"]);
    });
    it("작업자가 설정되지 않았으면(입장권 실패) 옛 경로로", async () => {
      const c = makeRtConnector({ fetch: okFetch, ticket: async () => { throw new Error("503"); }, rt: fake("rt"), real });
      expect(((await c(args([]))) as unknown as { name: string }).name).toBe("real");
    });
    it("작업자에 못 붙으면 옛 경로로 넘어가고, 그 사이 연결 실패는 화면에 안 보낸다", async () => {
      const log: string[] = [];
      const seen: LiveAction[] = [];
      const c = makeRtConnector({ fetch: okFetch, ticket: async () => ({}), rt: fake("rt", (d) => { d({ src: "ui", type: "conn", part: "voice", status: "connecting" }); d({ src: "ui", type: "conn", part: "voice", status: "error" }); }, log), real });
      expect(((await c(args(seen))) as unknown as { name: string }).name).toBe("real");
      expect(log).toEqual(["rt:stop"]);
      expect(seen.some((a) => a.src === "ui" && a.type === "conn" && a.status === "error")).toBe(false);
    });
    it("한도를 넘었으면(402) 한도 안내", async () => {
      const c = makeRtConnector({ fetch: (async () => new Response("{}", { status: 402 })) as typeof fetch, ticket: async () => ({}), rt: fake("rt"), real });
      await expect(c(args([]))).rejects.toThrow(/한도/);
    });
  });
});

describe("같이 보기 (멤버 폰)", () => {
  const m = meetings.find((x) => x.status === "live")!;
  const args = (seen: LiveAction[]) => ({ teamId: "sp_demo", meeting: { id: m.id, title: m.title, prep: m.prep }, dispatch: (a: LiveAction) => void seen.push(a), media: null });
  const fake = (onStart: (d: (a: LiveAction) => void) => void, log: string[]) => (id: string, me: string, d: (a: LiveAction) => void) => {
    log.push(`rt:${id}:${me}`);
    return { start: async () => onStart(d), stop: () => void log.push("stop") } as unknown as Transport;
  };
  it("회의를 새로 열지 않고 그 회의에 내 이름으로 붙는다 (begin 없음)", async () => {
    const log: string[] = [];
    const seen: LiveAction[] = [];
    await makeMemberConnector("지호", { rt: fake((d) => d({ src: "ui", type: "conn", part: "voice", status: "on" }), log) })(args(seen));
    expect(log).toEqual([`rt:${m.id}:지호`]);
    expect(seen.some((a) => a.src === "ui" && a.type === "conn" && a.status === "on")).toBe(true);
  });
  it("못 붙으면(입장권 거절) 연결을 닫고 한 줄 까닭을 던진다. 입장권 알림(409 등)은 화면에 안 낸다", async () => {
    const log: string[] = [];
    const seen: LiveAction[] = [];
    const c = makeMemberConnector("지호", {
      rt: fake((d) => {
        d({ src: "ui", type: "conn", part: "voice", status: "error" });
        d({ src: "ui", type: "toast", text: "입장권을 못 받았어요 (409)", tone: "warn" });
      }, log),
    });
    await expect(c(args(seen))).rejects.toThrow(/회의에 들어가지 못했어요/);
    expect(log).toContain("stop");
    expect(seen).toEqual([]);
  });
});

describe("?rt=0", () => {
  it("주소에 rt=0이 있을 때만 옛 경로", async () => {
    const { forceOld } = await import("@/components/live-ui/connect");
    expect(forceOld("?rt=0")).toBe(true);
    expect(forceOld("?rt=1")).toBe(false);
    expect(forceOld("")).toBe(false);
    expect(forceOld("?feed=A-meeting&rt=0")).toBe(true);
  });
});
