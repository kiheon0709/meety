// 입장권 라우트: 회의 열쇠를 보고 작업자용 입장권을 서명해 준다
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { POST } from "../../src/app/api/live/[meetingId]/rt-ticket/route";
import { TicketBook } from "../../services/realtime/ticket";
import { RtTransport, rtEnabled } from "../../src/components/live/rt-transport";

const call = (id: string, token: string | null, b: object = {}) =>
  POST(new Request(`http://x/api/live/${id}/rt-ticket`, { method: "POST", headers: { "content-type": "application/json", ...(token ? { "x-live-token": token } : {}) }, body: JSON.stringify(b) }), { params: Promise.resolve({ meetingId: id }) });

describe("POST /api/live/{id}/rt-ticket", () => {
  beforeEach(() => {
    process.env.RT_TICKET_SECRET = "s";
    process.env.RT_PUBLIC_URL = "ws://127.0.0.1:8904/rt";
  });
  afterEach(() => {
    delete process.env.RT_TICKET_SECRET;
    delete process.env.RT_PUBLIC_URL;
  });

  it("설정이 없으면 503", async () => {
    delete process.env.RT_TICKET_SECRET;
    expect((await call("m1", "t")).status).toBe(503);
  });

  it("작업자 쪽 회의면 열쇠를 실어 서명 (검사는 작업자가), 보기 전용과 me", async () => {
    const r = await call("m-worker", "tok", { viewer: true, me: "지호" });
    expect(r.status).toBe(200);
    const j = (await r.json()) as { url: string; role: string; ticket: string };
    expect(j).toMatchObject({ url: "ws://127.0.0.1:8904/rt", role: "viewer" });
    expect(new TicketBook("s").verify(j.ticket)).toMatchObject({ m: "m-worker", k: "tok", r: "viewer", me: "지호" });
  });

  it("이름(me)을 댄 기기는 멤버 (자기 몫 사설만, 마이크·소리·설정은 호스트 폰)", async () => {
    const r = await call("m-worker", "tok", { me: "지호" });
    const j = (await r.json()) as { role: string; ticket: string };
    expect(j.role).toBe("member");
    expect(new TicketBook("s").verify(j.ticket)).toMatchObject({ r: "member", me: "지호" });
    expect(((await (await call("m-worker", "tok")).json()) as { role: string }).role).toBe("host");
  });
});

describe("rtEnabled (11/10부터 새 경로가 기본)", () => {
  it("주소 ?rt=가 먼저, 없으면 NEXT_PUBLIC_LIVE_RT=0일 때만 옛 경로", () => {
    expect(rtEnabled("?rt=1")).toBe(true);
    expect(rtEnabled("?rt=0")).toBe(false);
    expect(rtEnabled("")).toBe(true);
    process.env.NEXT_PUBLIC_LIVE_RT = "0";
    expect(rtEnabled("")).toBe(false);
    expect(rtEnabled("?rt=1")).toBe(true);
    delete process.env.NEXT_PUBLIC_LIVE_RT;
  });
});

describe("RtTransport 옛 경로로 넘어가기", () => {
  it("입장권이 503(작업자 설정 없음)이면 옛 경로로 열고 명령도 그쪽으로", async () => {
    const calls: string[] = [];
    const old = { start: async () => void calls.push("start"), stop: () => void calls.push("stop"), respond: (a: string) => void calls.push(`respond ${a}`), settings: () => {}, interrupt: () => {}, end: async () => void calls.push("end") };
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response("{}", { status: 503 })) as typeof fetch;
    try {
      const acts: unknown[] = [];
      const t = new RtTransport("m1", null, (a) => acts.push(a), false, { token: "k", fallback: () => old });
      await t.start();
      t.respond("a1", true);
      await t.end();
      expect(calls).toEqual(["start", "respond a1", "end"]);
      expect(acts.some((a) => (a as { type?: string }).type === "toast")).toBe(false); // 알림 없이 조용히 옛 경로
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("다른 오류(401 등)는 옛 경로로 안 넘어가고 알린다", async () => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response("{}", { status: 401 })) as typeof fetch;
    try {
      const acts: { type?: string; text?: string }[] = [];
      let used = false;
      const t = new RtTransport("m1", null, (a) => acts.push(a as never), false, { token: "k", fallback: () => ((used = true), {} as never) });
      await t.start();
      expect(used).toBe(false);
      expect(acts.find((a) => a.type === "toast")?.text).toMatch(/열쇠/);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});
