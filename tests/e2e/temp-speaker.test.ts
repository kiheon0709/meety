// 등록 안 한 목소리의 임시 화자("화자 N", 음성 final.speaker_temp): 화면 받아쓰기 칸엔 보이고,
// 두뇌 역할 판단(speaker)으로는 TEMP_SPEAKERS_TO_BRAIN을 켰을 때만 간다. 회의 기록용 tempSpeaker는 늘 간다 (두뇌 조용한 멤버 규칙이 임시 화자를 알기 전엔 참석자 모두에게 사설이 나간다)
import { afterEach, describe, expect, it } from "vitest";
import { LiveClient, TEMP_SPEAKERS_TO_BRAIN, fetchStream, silentAudio } from "../../src/components/live/client";
import { initState, reduce, type LiveState } from "../../src/components/live/state";
import type { VoiceEvent } from "../../src/lib/live/contract";
import { startFakeBrain } from "./fake-brain";

let brain: Awaited<ReturnType<typeof startFakeBrain>> | null = null;
afterEach(async () => {
  await brain?.close();
  brain = null;
});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("임시 화자", () => {
  it("화면엔 '화자 1'로 보이고, 두뇌엔 기본으로 안 간다 (등록한 이름은 그대로)", async () => {
    expect(TEMP_SPEAKERS_TO_BRAIN).toBe(false);
    brain = await startFakeBrain();
    let state = initState("mid") as LiveState;
    const c = new LiveClient({ meetingId: "fake-1", token: "fake-token", brain: brain.url, voiceUrl: "ws://voice.test/ws", dispatch: (a) => (state = reduce(state, a)), openStream: fetchStream(fetch), audio: silentAudio });
    c.forwarding = true;
    c.connectStream();
    c.onVoice({ type: "final", id: 1, t0: 0, t1: 2, text: "입구는 웹을 먼저 하죠", speaker: "화자 1", speaker_temp: true } as VoiceEvent);
    c.onVoice({ type: "final", id: 2, t0: 3, t1: 5, text: "근데 봇이 먼저 아닐까요", speaker: "기헌" });
    await sleep(50);
    expect(state.lines.map((l) => l.speaker)).toEqual(["화자 1", "기헌"]);
    const sent = brain.calls.filter((x) => x.path.endsWith("/utterance")).map((x) => x.body as { speaker?: string; tempSpeaker?: string });
    expect(sent.map((b) => b.speaker)).toEqual([undefined, "기헌"]);
    expect(sent.map((b) => b.tempSpeaker)).toEqual(["화자 1", undefined]); // 회의 기록에 남길 임시 이름은 따로
    c.close();
  });

  it("회의 중 '화자 1은 준영': 음성 서버로 고침을 보내고, speaker_named가 오면 받아쓰기 칸 앞 말과 두뇌 앞 마디를 바꾼다", async () => {
    brain = await startFakeBrain();
    let state = initState("mid") as LiveState;
    const sent: unknown[] = [];
    const c = new LiveClient({ meetingId: "fake-1", token: "fake-token", brain: brain.url, voiceUrl: "ws://voice.test/ws", dispatch: (a) => (state = reduce(state, a)), openStream: fetchStream(fetch), audio: silentAudio });
    (c as unknown as { ws: unknown }).ws = { readyState: 1, send: (m: string) => sent.push(JSON.parse(m)), close() {} };
    c.forwarding = true;
    c.onVoice({ type: "final", id: 1, t0: 0, t1: 2, text: "입구는 웹을 먼저 하죠", speaker: "화자 1", speaker_temp: true } as VoiceEvent);
    c.onVoice({ type: "final", id: 2, t0: 3, t1: 5, text: "근데 봇이 먼저 아닐까요", speaker: "화자 2", speaker_temp: true } as VoiceEvent);
    c.nameSpeaker("화자 1", "준영");
    expect(sent).toContainEqual({ type: "name_speaker", temp: "화자 1", name: "준영" });
    c.onVoice({ type: "speaker_named", temp: "화자 1", name: "준영" } as unknown as VoiceEvent);
    await sleep(50);
    expect(state.lines.map((l) => l.speaker)).toEqual(["준영", "화자 2"]);
    expect(brain.calls.find((x) => x.path.endsWith("/speaker"))?.body).toEqual({ temp: "화자 1", name: "준영" });
  });
});
