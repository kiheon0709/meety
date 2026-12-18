// 음성 서버에 다시 붙을 때 말 번호와 오디오 시계를 이어 가게 start에 resume을 싣고, 받아쓰기 멎음(stt) 알림을 띄운다
import { describe, expect, it } from "vitest";
import { LiveClient, type VoiceSocket } from "../../src/components/live/client";
import type { LiveAction } from "../../src/components/live/state";

function sock(log: unknown[]): VoiceSocket {
  const s: VoiceSocket = { readyState: 0, binaryType: "", send: (d) => log.push(JSON.parse(String(d))), close() {}, onopen: null, onmessage: null, onerror: null, onclose: null };
  setTimeout(() => ((s.readyState = 1), s.onopen?.()), 1);
  return s;
}

describe("음성 서버 다시 붙기", () => {
  it("처음엔 resume 없이, 다시 붙으면 가장 큰 말 번호와 시계로", async () => {
    const sent: unknown[][] = [];
    const socks: VoiceSocket[] = [];
    const acts: LiveAction[] = [];
    const c = new LiveClient({
      meetingId: "m",
      brain: "",
      voiceUrl: "ws://v/ws",
      dispatch: (a) => acts.push(a),
      brainPort: { post: async () => ({ ok: true, status: 200, json: async () => ({}) }), open: () => ({ close() {} }) },
      audio: { play: () => ({ done: Promise.resolve(true), stop() {} }) },
      participants: ["기헌"],
      openVoice: () => {
        const log: unknown[] = [];
        sent.push(log);
        const s = sock(log);
        socks.push(s);
        return s;
      },
    });
    await c.connectVoice();
    expect(sent[0][0]).toEqual({ type: "start", prompt: "기헌", save: false });
    for (const ev of [
      { type: "speech_start", id: 6, t: 20 },
      { type: "final", id: 6, t0: 20, t1: 22.4, text: "안녕" },
      { type: "gap", after_id: 7, ms: 300 },
      { type: "tick", t: 30.5 },
    ])
      socks[0].onmessage?.({ data: JSON.stringify(ev) });
    socks[0].onmessage?.({ data: JSON.stringify({ type: "speakers_stale", names: ["기헌"], model: "ecapa" }) });
    socks[0].onmessage?.({ data: JSON.stringify({ type: "stt", state: "down" }) });
    socks[0].onmessage?.({ data: JSON.stringify({ type: "stt", state: "up" }) });
    await c.connectVoice();
    expect(sent[1][0]).toEqual({ type: "start", prompt: "기헌", save: false, resume: { id: 7, t: 30.5 } });
    const toasts = acts.flatMap((a) => (a.src === "ui" && a.type === "toast" ? [a.text] : []));
    expect(toasts).toEqual(["목소리 구분 방식이 바뀌었어요. 기헌 목소리를 다시 등록해 주세요", "받아쓰기가 잠깐 멎었어요. 다시 붙는 중이에요", "받아쓰기가 다시 붙었어요"]);
    // stt 알림은 화면 reducer에 음성 이벤트로 넘기지 않는다
    expect(acts.some((a) => a.src === "voice" && (a.ev as { type: string }).type === "stt")).toBe(false);
    c.close();
  });
});
