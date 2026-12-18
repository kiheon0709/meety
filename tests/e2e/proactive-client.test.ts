// 능동형 미티 화면 클라이언트: 맞장구는 줄과 따로 짧게(말하는 중이면 안 냄), 여는 말도 "말하는 중"으로
import { describe, expect, it } from "vitest";
import { BLIP_MIN_MS, LiveClient, silentAudio } from "../../src/components/live/client";
import type { AgentEvent } from "../../src/lib/live/contract";
import type { AgentEventX, LiveAction } from "../../src/components/live/state";

// sec초짜리 wav (기본 0.1초)
const wav = (sec = 0.1) => {
  const b = Buffer.alloc(44 + Math.round(32000 * sec));
  b.write("RIFF", 0);
  b.write("WAVEfmt ", 8);
  b.writeUInt32LE(32000, 28);
  return new Response(new Blob([new Uint8Array(b)]));
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const speak = (actionId: string): AgentEvent => ({ type: "speak", actionId, kind: "answer", text: "말", sentences: ["말"], evidence: [] });
const bc = (text = "네", kind?: string): AgentEventX => ({ type: "backchannel", text, ...(kind ? { kind } : {}) }) as AgentEventX;

function make(secs: Record<string, number> = {}) {
  const log: { kind: string; data?: unknown }[] = [];
  const acts: LiveAction[] = [];
  const tts: { text: string; on: boolean }[] = [];
  const c = new LiveClient({
    meetingId: "m",
    brain: "http://brain.test",
    voiceUrl: "ws://voice.test/ws",
    dispatch: (a) => acts.push(a),
    openStream: () => ({ close() {} }),
    audio: silentAudio,
    fetch: (async (u: RequestInfo | URL, init?: RequestInit) => {
      if (String(u).endsWith("/tts")) {
        const text = JSON.parse(String(init?.body)).text;
        tts.push({ text, on: true });
        return wav(secs[text]);
      }
      return Response.json({});
    }) as typeof fetch,
    quietMs: 0,
    trace: (kind, data) => log.push({ kind, data }),
  });
  c.forwarding = true;
  const sounds = () => log.filter((l) => l.kind === "first_sound").map((l) => (l.data as { actionId: string }).actionId);
  return { c, log, acts, tts, sounds };
}

describe("맞장구", () => {
  it("조용할 때 오면 짧게 소리 내고, 화면엔 끄덕임만 (speak·자막 없음)", async () => {
    const { c, log, acts, tts } = make();
    c.onAgent(bc("네"));
    await sleep(250);
    expect(log.some((l) => l.kind === "backchannel")).toBe(true);
    expect(tts.map((t) => t.text)).toEqual(["네"]);
    expect(acts.some((a) => a.src === "agent" && a.ev.type === "backchannel")).toBe(true);
    expect(acts.some((a) => a.src === "ui" && a.type === "sentence")).toBe(false);
  });

  it("미티가 말하는 중이면 맞장구 소리는 안 낸다 (끄덕임 표시는 그대로 넘긴다)", async () => {
    const { c, log, tts } = make();
    c.onAgent(speak("a"));
    await sleep(20);
    c.onAgent(bc("음"));
    await sleep(300);
    expect(log.some((l) => l.kind === "backchannel")).toBe(false);
    expect(tts.map((t) => t.text)).toEqual(["말"]);
  });

  it("맞장구가 나는 사이 말이 오면 맞장구가 끝난 뒤 말한다 (겹치지 않음)", async () => {
    const { c, log } = make();
    c.onAgent(bc("네"));
    await sleep(5);
    c.onAgent(speak("a"));
    await sleep(400);
    const order = log.filter((l) => l.kind === "backchannel" || l.kind === "first_sound").map((l) => l.kind);
    expect(order).toEqual(["backchannel", "first_sound"]);
  });
});

describe("생각 소리 끝 자르기 (6차)", () => {
  const at = (log: { kind: string; at?: number }[], kind: string) => log.find((l) => l.kind === kind)?.at;
  const timed = (secs: Record<string, number>) => {
    const m = make(secs);
    const t0 = Date.now();
    const log: { kind: string; at: number }[] = [];
    const orig = m.log.push.bind(m.log);
    m.log.push = (...xs) => {
      for (const x of xs) log.push({ kind: x.kind, at: Date.now() - t0 });
      return orig(...xs);
    };
    return { ...m, timeline: log };
  };

  it("대답 소리가 준비되면 긴 '음…'은 BLIP_MIN_MS 뒤에 끊고 바로 대답한다", async () => {
    const { c, timeline } = timed({ "음…": 1.0 });
    c.onAgent(bc("음…", "think"));
    await sleep(30);
    c.onAgent(speak("a"));
    await sleep(700);
    const first = at(timeline, "first_sound");
    expect(timeline.some((l) => l.kind === "blip_cut")).toBe(true);
    expect(first).toBeGreaterThanOrEqual(BLIP_MIN_MS);
    expect(first).toBeLessThan(BLIP_MIN_MS + 200); // 1초짜리 맞장구가 다 끝나길(1000ms) 기다리지 않았다
  });

  it("생각 소리가 아닌 맞장구(맞아요)는 길어도 안 자르고, 먼저 꺼내는 말은 그 뒤에 (역할 점검)", async () => {
    const { c, timeline } = timed({ 맞아요: 0.6 });
    c.onAgent(bc("맞아요", "agree"));
    await sleep(30);
    c.onAgent(speak("a"));
    await sleep(900);
    expect(timeline.some((l) => l.kind === "blip_cut")).toBe(false);
    expect(at(timeline, "first_sound")).toBeGreaterThanOrEqual(580); // 0.6초 맞장구가 다 끝난 뒤
  });

  it("짧은 맞장구는 끝까지 낸다 (자르지 않음)", async () => {
    const { c, timeline } = timed({});
    c.onAgent(bc("네"));
    await sleep(5);
    c.onAgent(speak("a"));
    await sleep(400);
    expect(timeline.some((l) => l.kind === "blip_cut")).toBe(false);
    expect(timeline.filter((l) => l.kind === "backchannel" || l.kind === "first_sound").map((l) => l.kind)).toEqual(["backchannel", "first_sound"]);
  });
});

describe("여는 말", () => {
  it("회의 시작 안내도 화면엔 말하기(speak)로 가고, 두뇌가 먼저 꺼낸 첫말은 그 뒤에 이어진다", async () => {
    const { c, acts, sounds } = make();
    c.begin({ save: false, announce: "회의 녹음과 기록을 시작할게요" });
    c.onAgent(speak("open"));
    await sleep(500);
    const speaks = acts.flatMap((a) => (a.src === "agent" && a.ev.type === "speak" ? [a.ev.actionId] : []));
    expect(speaks).toEqual(["announce", "open"]);
    expect(sounds()).toEqual(["announce", "open"]);
  });
});
