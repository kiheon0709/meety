// 두뇌 포트 경계: 화면(HTTP)과 실시간 작업자(같은 프로세스)가 같은 LiveClient를 쓰게 하는 자리
import { describe, expect, it } from "vitest";
import { LiveClient, httpBrain, httpOf, type BrainPort, type StreamHandlers } from "../../src/components/live/client";

describe("httpOf", () => {
  it("ws 주소를 http로, /ws와 뒤 물음을 뗀다", () => {
    expect(httpOf("ws://127.0.0.1:8804/ws")).toBe("http://127.0.0.1:8804");
    expect(httpOf("wss://v.example/ws?token=abc")).toBe("https://v.example");
  });
});

describe("httpBrain", () => {
  it("POST 주소와 열쇠, SSE 물음을 옛 경로와 같게 만든다", async () => {
    const seen: { url: string; init?: RequestInit }[] = [];
    const fake = (async (url: string, init?: RequestInit) => {
      seen.push({ url, init });
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    let opened = "";
    const port = httpBrain({ brain: "http://b", meetingId: "m 1", token: "T", fetch: fake, openStream: (u) => ((opened = u), { close() {} }) });
    await port.post("utterance", { id: 1 });
    expect(seen[0].url).toBe("http://b/api/live/m%201/utterance");
    expect((seen[0].init?.headers as Record<string, string>)["x-live-token"]).toBe("T");
    expect(seen[0].init?.body).toBe('{"id":1}');
    port.open({ prepare: "1", me: "기헌" }, { message() {}, open() {}, error() {} });
    const u = new URL(opened);
    expect(u.pathname).toBe("/api/live/m%201/stream");
    expect(Object.fromEntries(u.searchParams)).toEqual({ prepare: "1", me: "기헌", token: "T" });
  });
});

describe("LiveClient + brainPort", () => {
  it("brainPort가 있으면 HTTP 대신 그걸로 보내고 받는다", async () => {
    const posts: [string, unknown][] = [];
    let h: StreamHandlers | null = null;
    const port: BrainPort = {
      async post(path, body) {
        posts.push([path, body]);
        return { ok: true, status: 200, json: async () => ({}) };
      },
      open(_q, handlers) {
        h = handlers;
        return { close() {} };
      },
    };
    const acts: unknown[] = [];
    const c = new LiveClient({ meetingId: "m", brain: "", voiceUrl: "ws://v/ws", dispatch: (a) => acts.push(a), brainPort: port, audio: { play: () => ({ done: Promise.resolve(true), stop() {} }) } });
    c.connectStream();
    h!.open();
    h!.message(JSON.stringify({ type: "status", state: "ok", message: "" }));
    c.forwarding = true;
    c.onVoice({ type: "final", id: 3, t0: 0, t1: 1, text: "안녕하세요", speaker: "기헌" });
    await new Promise((r) => setTimeout(r, 0));
    expect(posts).toEqual([["utterance", { id: 3, t0: 0, t1: 1, text: "안녕하세요", speaker: "기헌" }]]);
    expect(acts).toContainEqual({ src: "agent", ev: { type: "status", state: "ok", message: "" } });
    c.close();
  });
});
