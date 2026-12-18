// 말로 끝낸 회의("오늘은 여기까지"): 두뇌가 체크리스트를 내고 회의를 끝내면, 폰이 먼저 나가도 작업자 세션은
// 끝난 회의로 서고(ended) 잠깐 뒤 닫는다. 전엔 ended가 안 서서 받아쓰기 연결이 폰 없는 5분 더 남았다 (11/10 5번 데모)
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { z } from "zod";
import { RtPhone } from "../../src/components/live/rt-client";
import type { LiveAction } from "../../src/components/live/state";
import type { ModelRole, VoiceEvent } from "../../src/lib/live/contract";
import { setLlm, type CallInput, type LlmFn } from "../../src/lib/live/llm";
import { getMeeting, shutdownMeetings, TIMING } from "../../src/lib/live/meeting";
import { CHECKLIST_SYSTEM, WATCH_SYSTEM } from "../../src/lib/live/prompts";
import { createSpace } from "../../src/lib/service";
import { localBrain, localKeyOk } from "../../services/realtime/brain-local";
import { internalHandler } from "../../services/realtime/internal";
import { startRtServer, type RtServer } from "../../services/realtime/server";
import { signTicket } from "../../services/realtime/ticket";
import { fakeVoice } from "./helpers";

const NONE = JSON.stringify({ conflict: { found: false, node_ids: [], fact_ids: [], said: "", against: "" }, agreement: { found: false, title: "", from: null, to: "", utt_ids: [] }, call: { addressed: false, want: "none", question: "" }, resolved: [] });
const fakeLlm = (async (role: ModelRole, input: CallInput<z.ZodType>) => {
  const sys = input.system[0];
  const text = sys.startsWith(WATCH_SYSTEM.slice(0, 40)) ? NONE : "";
  const out = sys === CHECKLIST_SYSTEM ? { items: [] } : input.schema ? input.schema.parse(JSON.parse(text || NONE)) : text;
  return { text, out, stat: { role, model: "fake", ms: 1, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 } };
}) as LlmFn;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const fin = (id: number, text: string, at: number) =>
  [
    { type: "speech_start", id, t: at, recv: at },
    { type: "speech_end", id, t0: at, t1: at + 0.5, recv: at + 0.55 },
    { type: "final", id, t0: at, t1: at + 0.5, text, speaker: "기헌", turn: 0.9, recv: at + 0.6 },
    { type: "gap", after_id: id, ms: 300, recv: at + 0.8 },
    { type: "gap", after_id: id, ms: 800, recv: at + 1.3 },
  ] as (VoiceEvent & { recv: number })[];

describe("말로 끝낸 회의", () => {
  let rt: RtServer;
  let voice: Awaited<ReturnType<typeof fakeVoice>>;
  const closed: { meetingId: string; ended: boolean }[] = [];
  const got: LiveAction[] = [];
  let meetingId = "";

  beforeAll(async () => {
    setLlm(fakeLlm);
    Object.assign(TIMING, { agent: false, checklistDelayMs: 50 });
    process.env.LIVE_AUTO_PROCESS = "0";
    voice = await fakeVoice([...fin(1, "출시는 12월 첫 주로 하죠.", 0.1), ...fin(2, "오케이, 오늘은 여기까지.", 1.6)]);
    rt = await startRtServer({
      ticketSecret: "s",
      voiceUrl: voice.url,
      brain: (t) => localBrain(t.m, t.k),
      authorize: (t) => localKeyOk(t.m, t.k),
      internal: internalHandler("it"),
      onMeetingClosed: (c) => closed.push({ meetingId: c.meetingId, ended: c.ended }),
      session: { client: { quietMs: 50 }, endGraceMs: 300 }, // 폰이 없어도 기다리는 시간(idleMs)은 기본 5분 그대로
    });
    const sp = createSpace("voice-end");
    const r = await fetch(`http://127.0.0.1:${rt.port}/internal/start`, { method: "POST", headers: { "content-type": "application/json", "x-rt-internal": "it" }, body: JSON.stringify({ spaceId: sp.id, title: "말로 끝", agenda: [], intensity: "mid", participants: ["기헌", "준영"] }) });
    const j = (await r.json()) as { meetingId: string; controlToken: string };
    meetingId = j.meetingId;
    await getMeeting(meetingId)!.templatesReady;
    const phone = new RtPhone({ url: rt.url, ticket: signTicket({ m: meetingId, k: j.controlToken, r: "host" }, "s"), audio: false, dispatch: (a) => got.push(a) });
    await phone.connect();
    phone.cmd({ name: "begin", save: false });
    for (let i = 0; i < 100 && !got.some((a) => a.src === "agent" && a.ev.type === "checklist" && a.ev.final); i++) await sleep(50);
    phone.close(); // 폰은 결과 화면으로 넘어가며 먼저 닫는다 (ui ended를 안 보냄)
    for (let i = 0; i < 40 && !closed.length; i++) await sleep(50);
  }, 15_000);

  afterAll(async () => {
    await rt?.close();
    await voice?.close();
    setLlm(null);
    shutdownMeetings();
  });

  it("두뇌가 체크리스트를 내며 회의를 끝냈다", () => {
    expect(getMeeting(meetingId)?.ended).toBe(true);
    expect(got.some((a) => a.src === "agent" && a.ev.type === "checklist" && a.ev.final)).toBe(true);
  });

  it("작업자 세션은 끝난 회의로 서고 잠깐 뒤(endGraceMs) 닫는다 (5분 기다리지 않음)", () => {
    expect(closed).toEqual([{ meetingId, ended: true }]);
    expect(rt.sessions.get(meetingId)?.closed ?? true).toBe(true);
  });
});
