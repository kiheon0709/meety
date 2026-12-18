// 목소리 요청이 멎어도 말 줄이 막히지 않는다 (11/13: 음성 서버 Soniox 목소리 연결이 멎자 /tts/stream이 끝없이 기다렸고, 회의 끝까지 소리가 안 났다)
import { describe, expect, it } from "vitest";
import { LiveClient } from "../../src/components/live/client";
import type { LiveAction } from "../../src/components/live/state";

describe("목소리 요청 시간 넘김", () => {
  it("첫 문장 요청이 응답 머리 없이 멎으면 자막으로 넘기고 다음 말은 소리로", async () => {
    const asked: string[] = [];
    const played: string[] = [];
    const got: LiveAction[] = [];
    const fetchFn = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      const text = JSON.parse(String(init?.body)).text as string;
      asked.push(text);
      if (text.startsWith("멎는")) {
        // 끝없이 기다림: 지휘가 끊어야(abort) 끝난다
        return new Promise<Response>((_r, rej) => init?.signal?.addEventListener("abort", () => rej(new Error("aborted"))));
      }
      return new Response(new Uint8Array(4800), { headers: { "content-type": "audio/L16;rate=24000", "x-sample-rate": "24000" } });
    }) as typeof fetch;
    const c = new LiveClient({
      meetingId: "m",
      brain: "",
      voiceUrl: "ws://v/ws",
      dispatch: (a) => got.push(a),
      brainPort: { post: async () => ({ ok: true, status: 200, json: async () => ({}) }), open: () => ({ close() {} }) },
      fetch: fetchFn,
      ttsHeadTimeoutMs: 100,
      audio: {
        play: () => ({ done: Promise.resolve(true), stop() {} }),
        stream: (body) => {
          played.push("x");
          void body.cancel();
          return { first: Promise.resolve(), done: Promise.resolve(true), stop() {} };
        },
      },
    });
    c.onAgent({ type: "speak", actionId: "a1", kind: "answer", text: "멎는 문장.", sentences: ["멎는 문장."], evidence: [] });
    c.onAgent({ type: "speak", actionId: "a2", kind: "answer", text: "다음 문장.", sentences: ["다음 문장."], evidence: [] });
    const t = Date.now();
    while (played.length < 1 && Date.now() - t < 3000) await new Promise((r) => setTimeout(r, 20));
    expect(asked).toEqual(["멎는 문장.", "다음 문장."]);
    expect(played.length).toBe(1);
    expect(got.some((a) => a.src === "ui" && a.type === "toast")).toBe(true); // 첫 말은 자막으로 넘긴다는 알림
    c.close();
  });


  it("ttsHotMs: 받침말(ack)이 오면 음성 서버 /tts/hot을 부른다, 대답(answer)엔 안 부른다 (11/14)", async () => {
    const urls: string[] = [];
    const fetchFn = (async (u: RequestInfo | URL) => {
      urls.push(String(u));
      return new Response(new Uint8Array(480), { headers: { "content-type": "audio/L16;rate=24000" } });
    }) as typeof fetch;
    const c = new LiveClient({
      meetingId: "m",
      brain: "",
      voiceUrl: "ws://v/ws",
      dispatch() {},
      brainPort: { post: async () => ({ ok: true, status: 200, json: async () => ({}) }), open: () => ({ close() {} }) },
      fetch: fetchFn,
      ttsHotMs: 3000,
      audio: { play: () => ({ done: Promise.resolve(true), stop() {} }), stream: (b) => (void b.cancel(), { first: Promise.resolve(), done: Promise.resolve(true), stop() {} }) },
    });
    c.onAgent({ type: "speak", actionId: "a0", kind: "answer", text: "대답.", sentences: ["대답."], evidence: [] });
    c.onAgent({ type: "speak", actionId: "a1", kind: "ack", text: "네, 잠깐만요.", sentences: ["네, 잠깐만요."], evidence: [] });
    await new Promise((r) => setTimeout(r, 50));
    expect(urls.filter((u) => u.endsWith("/tts/hot")).length).toBe(1);
    c.close();
  });

  it("bridgeMs: 대답이 따라오는 받침말이 끝나고 대답이 없으면 생각 소리를 낸다, 다른 받침말 뒤엔 안 낸다 (11/14)", async () => {
    for (const [ack, want] of [["네, 잠깐만요.", 1], ["알겠어요.", 0]] as const) {
      const asked: string[] = [];
      const fetchFn = (async (_u: RequestInfo | URL, init?: RequestInit) => {
        asked.push(JSON.parse(String(init?.body)).text);
        return new Response(new Uint8Array(480), { headers: { "content-type": "audio/L16;rate=24000" } });
      }) as typeof fetch;
      const c = new LiveClient({
        meetingId: "m",
        brain: "",
        voiceUrl: "ws://v/ws",
        dispatch() {},
        brainPort: { post: async () => ({ ok: true, status: 200, json: async () => ({}) }), open: () => ({ close() {} }) },
        fetch: fetchFn,
        bridgeMs: 30,
        audio: { play: () => ({ done: Promise.resolve(true), stop() {} }), stream: (b) => (void b.cancel(), { first: Promise.resolve(), done: Promise.resolve(true), stop() {} }) },
      });
      (c as unknown as { forwarding: boolean }).forwarding = true;
      c.onAgent({ type: "speak", actionId: "a1", kind: "ack", text: ack, sentences: [ack], evidence: [] });
      await new Promise((r) => setTimeout(r, 400));
      expect(asked.filter((t) => t === "음...").length).toBe(want);
      c.close();
    }
  });
});

