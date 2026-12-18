// 새 경로: 호스트 폰이 "화자 1은 준영"(cmd nameSpeaker)을 보내면 작업자가 음성 서버로 name_speaker를 넘긴다. 멤버 폰은 못 한다
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { z } from "zod";
import { RtPhone } from "../../src/components/live/rt-client";
import type { ModelRole, VoiceEvent } from "../../src/lib/live/contract";
import { setLlm, type CallInput, type LlmFn } from "../../src/lib/live/llm";
import { getMeeting, shutdownMeetings, TIMING } from "../../src/lib/live/meeting";
import { createSpace } from "../../src/lib/service";
import { localBrain, localKeyOk } from "../../services/realtime/brain-local";
import { internalHandler } from "../../services/realtime/internal";
import { startRtServer, type RtServer } from "../../services/realtime/server";
import { signTicket } from "../../services/realtime/ticket";
import { fakeVoice } from "./helpers";

const fake = (async (role: ModelRole, input: CallInput<z.ZodType>) => ({ text: "", out: input.schema ? undefined : "", stat: { role, model: "fake", ms: 1, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 } })) as LlmFn;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("회의 중 임시 화자 이름 붙이기 (작업자)", () => {
  let rt: RtServer;
  let voice: Awaited<ReturnType<typeof fakeVoice>>;
  beforeAll(async () => {
    setLlm(fake);
    TIMING.agent = false;
    process.env.LIVE_AUTO_PROCESS = "0";
    voice = await fakeVoice([{ type: "tick", t: 0, recv: 5 } as VoiceEvent & { recv: number }]);
    rt = await startRtServer({ ticketSecret: "s", voiceUrl: voice.url, brain: (t) => localBrain(t.m, t.k), authorize: (t) => localKeyOk(t.m, t.k), internal: internalHandler("it") });
    const r = await fetch(`http://127.0.0.1:${rt.port}/internal/start`, { method: "POST", headers: { "content-type": "application/json", "x-rt-internal": "it" }, body: JSON.stringify({ spaceId: createSpace("name-spk").id, title: "이름", agenda: [], intensity: "mid", participants: ["준영", "기헌"] }) });
    const { meetingId, controlToken } = (await r.json()) as { meetingId: string; controlToken: string };
    await getMeeting(meetingId)!.templatesReady;
    const host = new RtPhone({ url: rt.url, ticket: signTicket({ m: meetingId, k: controlToken, r: "host" }, "s"), audio: false, dispatch() {} });
    const member = new RtPhone({ url: rt.url, ticket: signTicket({ m: meetingId, k: controlToken, r: "member", me: "기헌" }, "s"), audio: false, dispatch() {} });
    await host.connect();
    await member.connect();
    member.cmd({ name: "nameSpeaker", temp: "화자 2", to: "기헌" });
    host.cmd({ name: "nameSpeaker", temp: "화자 1", to: "준영" });
    for (let i = 0; i < 40 && !voice.got.ws.some((m) => (m as { type: string }).type === "name_speaker"); i++) await sleep(50);
    await sleep(100);
    host.close();
    member.close();
  }, 15_000);
  afterAll(async () => {
    await rt?.close();
    await voice?.close();
    setLlm(null);
    shutdownMeetings();
  });

  it("호스트 것만 음성 서버로 간다", () => {
    expect(voice.got.ws.filter((m) => (m as { type: string }).type === "name_speaker")).toEqual([{ type: "name_speaker", temp: "화자 1", name: "준영" }]);
  });
});
