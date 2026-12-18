// 미티 목소리 조각 재생 (S2 /tts/stream, PCM16 조각): 첫 조각이 오면 바로 소리·tts on, 다음 문장은 지금 문장을 다 받은 뒤 부탁,
// 끊으면 받던 소리·건 조각 다 멈춤, /tts/stream이 없는 서버(404)면 /tts wav로
import { describe, expect, it, vi } from "vitest";
import { LiveClient, pcmWav, playPcm, wavSeconds, type AudioOut } from "../../src/components/live/client";
import type { AgentEvent, VoiceClientMsg } from "../../src/lib/live/contract";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// 조각을 손으로 밀어 넣는 응답 본문
function pushBody() {
  let ctl!: ReadableStreamDefaultController<Uint8Array>;
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({ start: (c) => void (ctl = c), cancel: () => void (cancelled = true) });
  return { body, push: (b: number[]) => ctl.enqueue(new Uint8Array(b)), end: () => ctl.close(), cancelled: () => cancelled };
}

// 가짜 AudioContext: 건 조각(시작 시각·샘플)을 적어 둔다
function fakeOut() {
  const started: { at: number; data: number[]; stopped: boolean }[] = [];
  const ctx = {
    currentTime: 0,
    createBuffer: (_c: number, n: number, rate: number) => {
      const d = new Float32Array(n);
      return { duration: n / rate, getChannelData: () => d } as unknown as AudioBuffer;
    },
    createBufferSource: () => {
      let rec: (typeof started)[number];
      const s = {
        buffer: null as AudioBuffer | null,
        connect() {},
        start(at: number) {
          started.push((rec = { at, data: [...s.buffer!.getChannelData(0)], stopped: false }));
        },
        stop() {
          rec.stopped = true;
        },
      };
      return s as unknown as AudioBufferSourceNode;
    },
  };
  return { out: { ctx, node: {} as AudioNode }, started };
}

describe("playPcm 흔들림 받이 가장자리 (시작 여유 120ms, 기다림 끝 350ms)", () => {
  const samples = (n: number) => Array.from({ length: n * 2 }, (_, i) => (i % 2 ? 0x10 : 0)); // PCM16 n표본
  it("0.12초보다 짧은 소리 하나로 흐름이 끝나면 기다리지 않고 바로 튼다 (짧은 받침말)", async () => {
    const { out, started } = fakeOut();
    const b = pushBody();
    const c = playPcm(out, b.body, 1000, { startMs: 120 });
    let first = false;
    void c.first!.then(() => (first = true));
    b.push(samples(50)); // 0.05초
    await sleep(5);
    expect(first).toBe(false); // 아직 쌓는 중
    b.end();
    await sleep(5);
    expect(first).toBe(true);
    expect(await c.done).toBe(true);
    expect(started.length).toBe(1);
    expect(started[0].at).toBeCloseTo(0.02);
  });
  it("조각 하나 뒤 다음 조각이 안 오면 붙들고만 있지 않고 350ms 뒤에 튼다", async () => {
    const { out, started } = fakeOut();
    const b = pushBody();
    const c = playPcm(out, b.body, 1000, { startMs: 120 });
    let first = false;
    void c.first!.then(() => (first = true));
    b.push(samples(50));
    await sleep(200);
    expect(first).toBe(false);
    await sleep(250); // 350ms가 지났다
    expect(first).toBe(true);
    expect(started.length).toBe(1);
    b.push(samples(50)); // 늦게 온 다음 조각은 앞 소리 뒤에 잇는다
    b.end();
    expect(await c.done).toBe(true);
    expect(started.length).toBe(2);
    expect(started[1].at).toBeCloseTo(started[0].at + 0.05);
  });
  it("소리가 다 난 뒤 온 짧은 꼬리 조각도 흐름이 끝나면 바로 튼다", async () => {
    const { out, started } = fakeOut();
    const b = pushBody();
    const c = playPcm(out, b.body, 1000, { startMs: 120 });
    b.push(samples(200)); // 0.2초, 바로 튼다
    await sleep(5);
    expect(started.length).toBe(1);
    (out.ctx as { currentTime: number }).currentTime = 1; // 0.2초 소리가 다 났다 (소리가 빔)
    b.push(samples(30)); // 0.03초 꼬리
    await sleep(5);
    expect(started.length).toBe(1); // 다시 쌓는 중
    b.end();
    expect(await c.done).toBe(true);
    expect(started.length).toBe(2);
    expect(started[1].at).toBeCloseTo(1.02);
    expect(c.stats!()).toMatchObject({ gaps: 1 });
  });
});

describe("playPcm", () => {
  // 시작 여유 0 (흔들림 받이 없이 예전처럼 바로): 조각 잇기와 끊기만 본다. 흔들림 받이는 tests/realtime/jitter.test.ts
  it("조각을 이어서 건다 — 홀수 바이트는 다음 조각으로 넘긴다", async () => {
    const { out, started } = fakeOut();
    const b = pushBody();
    const c = playPcm(out, b.body, 1000, { startMs: 0 });
    let first = false;
    void c.first!.then(() => (first = true));
    await sleep(5);
    expect(first).toBe(false);
    b.push([0x00, 0x40, 0x00]); // 16384, 그리고 남은 1바이트
    await sleep(5);
    expect(first).toBe(true);
    b.push([0x80, 0xff, 0x7f]); // (0x00,0x80)=-32768, (0xff,0x7f)=32767
    b.end();
    expect(await c.done).toBe(true);
    expect(started.map((s) => s.data)).toEqual([[0.5], [-1, 32767 / 32768]]);
    expect(started[0].at).toBeCloseTo(0.02);
    expect(started[1].at).toBeCloseTo(0.021); // 앞 조각(1샘플 = 1ms) 바로 뒤
  });

  it("stop()은 소리를 15ms 줄여 끈다 (createGain이 있는 재생기)", async () => {
    const { out, started } = fakeOut();
    const ramps: [string, number, number][] = [];
    const param = { value: 1, setValueAtTime: (v: number, t: number) => ramps.push(["set", v, t]), linearRampToValueAtTime: (v: number, t: number) => ramps.push(["ramp", v, t]) };
    let connected = false;
    const ctx = Object.assign(out.ctx, { createGain: () => ({ gain: param, connect: () => (connected = true) }) as unknown as GainNode });
    const b = pushBody();
    const c = playPcm({ ctx, node: out.node }, b.body, 1000);
    b.push([0, 0, 0, 0]);
    await sleep(5);
    c.stop();
    expect(await c.done).toBe(false);
    expect(connected).toBe(true);
    expect(ramps.at(-1)?.[0]).toBe("ramp");
    expect(ramps.at(-1)?.[1]).toBe(0);
    expect(started.every((s) => s.stopped)).toBe(true);
  });

  it("stop()이면 받던 걸 끊고 건 조각도 멈춘다", async () => {
    const { out, started } = fakeOut();
    const b = pushBody();
    const c = playPcm(out, b.body, 1000, { startMs: 0 });
    b.push([0, 0, 0, 0]);
    await sleep(5);
    c.stop();
    expect(await c.done).toBe(false);
    expect(b.cancelled()).toBe(true);
    expect(started.length).toBe(1);
    expect(started.every((s) => s.stopped)).toBe(true);
  });

  it("pcmWav: 조각을 wav로 (AudioContext가 안 열렸을 때)", async () => {
    const w = pcmWav([new Uint8Array(3), new Uint8Array(5)], 24000);
    expect(w.size).toBe(44 + 8);
    expect(await wavSeconds(w)).toBeCloseTo(8 / 48000);
  });
});

describe("LiveClient + /tts/stream", () => {
  const speak = (sentences: string[]): AgentEvent => ({ type: "speak", actionId: "a", kind: "answer", text: sentences.join(" "), sentences, evidence: [] });

  function make(server: (url: string, text: string) => Response) {
    const log: { kind: string; data?: unknown }[] = [];
    const asked: string[] = [];
    const sent: VoiceClientMsg[] = [];
    const clips: { rate: number; stop: boolean }[] = [];
    const { out } = fakeOut();
    const audio: AudioOut = {
      play: () => ({ done: Promise.resolve(true), stop() {} }),
      stream(body, rate) {
        const c = playPcm(out, body, rate);
        const rec = { rate, stop: false };
        clips.push(rec);
        return { ...c, stop: () => ((rec.stop = true), c.stop()) };
      },
    };
    const c = new LiveClient({
      meetingId: "m",
      brain: "http://brain.test",
      voiceUrl: "ws://voice.test/ws",
      dispatch: () => {},
      openStream: () => ({ close() {} }),
      audio,
      fetch: (async (u: RequestInfo | URL, init?: RequestInit) => {
        const url = String(u);
        if (!url.includes("/tts")) return Response.json({});
        const text = JSON.parse(String(init?.body)).text as string;
        asked.push(`${url.replace("http://voice.test", "")} ${text}`);
        return server(url, text);
      }) as typeof fetch,
      quietMs: 0,
      trace: (kind, data) => log.push({ kind, data }),
    });
    c.wsSend = (m) => void sent.push(m);
    return { c, log, asked, sent, clips };
  }

  it("첫 조각이 와야 첫 소리·tts on, 다음 문장은 지금 문장을 다 받은 뒤에 부탁한다", async () => {
    const bodies: Record<string, ReturnType<typeof pushBody>> = {};
    const { c, log, asked, sent, clips } = make((_u, text) => {
      bodies[text] = pushBody();
      return new Response(bodies[text].body, { headers: { "content-type": "audio/L16;rate=24000;channels=1" } });
    });
    const tts = () => sent.filter((m) => m.type === "tts");
    c.onAgent(speak(["하나.", "둘."]));
    await sleep(10);
    expect(asked).toEqual(["/tts/stream 하나."]);
    expect(log.some((l) => l.kind === "first_sound")).toBe(false);
    expect(tts()).toEqual([]);
    // 소리를 부탁하면서 그 글을 음성 서버에 미리 알린다 (Soniox v6 agent_text, 11/10)
    expect(sent.filter((m) => (m as { type: string }).type === "agent_text")).toEqual([{ type: "agent_text", text: "하나." }]);
    bodies["하나."].push([0, 0, 0, 0]);
    await vi.waitFor(() => expect(log.some((l) => l.kind === "first_sound")).toBe(true));
    expect(tts()).toEqual([{ type: "tts", on: true, text: "하나." }]);
    expect(asked).toEqual(["/tts/stream 하나."]); // 아직 다 받지 않았다
    bodies["하나."].end();
    await vi.waitFor(() => expect(asked).toEqual(["/tts/stream 하나.", "/tts/stream 둘."]));
    bodies["둘."].push([0, 0]);
    bodies["둘."].end();
    await vi.waitFor(() => expect(tts().map((m) => ("text" in m ? m.text : m.type === "tts" && m.on))).toEqual(["하나.", "둘.", false]));
    expect(clips.map((x) => x.rate)).toEqual([24000, 24000]);
  });

  it("barge_in이면 받던 소리를 끊는다", async () => {
    const b = pushBody();
    const { c, clips } = make(() => new Response(b.body, { headers: { "x-sample-rate": "44100", "content-type": "application/octet-stream" } }));
    c.onAgent(speak(["길게 말한다."]));
    b.push([0, 0, 0, 0]);
    await sleep(10);
    c.onVoice({ type: "barge_in", id: 2, t: 1 });
    await sleep(10);
    expect(clips).toEqual([{ rate: 44100, stop: true }]);
    expect(b.cancelled()).toBe(true);
    expect(c["voice"].current()).toBeNull();
  });

  it("/tts/stream이 없는 음성 서버(404)면 /tts wav로, 그 뒤로는 바로 /tts", async () => {
    const wav = pcmWav([new Uint8Array(32)], 16000);
    const { c, asked, log } = make((u) => (u.endsWith("/tts/stream") ? new Response("", { status: 404 }) : new Response(wav)));
    c.onAgent(speak(["하나.", "둘."]));
    await vi.waitFor(() => expect(asked).toEqual(["/tts/stream 하나.", "/tts 하나.", "/tts 둘."]));
    expect(log.filter((l) => l.kind === "first_sound")).toHaveLength(1);
  });
});
