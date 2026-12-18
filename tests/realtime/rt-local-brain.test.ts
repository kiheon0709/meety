// 새 경로 + 진짜 두뇌(meeting.ts, 같은 프로세스): 모델만 가짜. 회의 시작은 작업자 /internal/start, 폰은 입장권으로.
// "미티야" 부름 → 두뇌 대답 → 서버가 목소리를 받아 폰으로 → 폰 재생 알림 → 음성 서버 tts on 까지 서버 안에서 이어지는지
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { z } from "zod";
import { RtPhone } from "../../src/components/live/rt-client";
import { initState, reduce, type LiveState } from "../../src/components/live/state";
import type { ModelRole, VoiceEvent } from "../../src/lib/live/contract";
import { setLlm, type CallInput, type LlmFn } from "../../src/lib/live/llm";
import { getMeeting, shutdownMeetings, TIMING } from "../../src/lib/live/meeting";
import { ANSWER_SYSTEM, WATCH_SYSTEM } from "../../src/lib/live/prompts";
import { createSpace } from "../../src/lib/service";
import { localBrain, localKeyOk } from "../../services/realtime/brain-local";
import { internalHandler } from "../../services/realtime/internal";
import { startRtServer, type RtServer } from "../../services/realtime/server";
import { signTicket } from "../../services/realtime/ticket";
import { fakePlayer, fakeVoice } from "./helpers";

const SECRET = "s";
const NONE = JSON.stringify({ conflict: { found: false, node_ids: [], fact_ids: [], said: "", against: "" }, agreement: { found: false, title: "", from: null, to: "", utt_ids: [] }, call: { addressed: true, want: "question", question: "" }, resolved: [] });
const fakeLlm = (async (role: ModelRole, input: CallInput<z.ZodType>) => {
  let text = "";
  if (input.system[0] === WATCH_SYSTEM) text = NONE;
  else if (input.system[0] === ANSWER_SYSTEM) {
    text = "세 단계예요.\n상, 중, 하로 나뉘어요.\n근거:";
    input.onText?.(text);
  }
  const out = input.schema ? input.schema.parse(JSON.parse(text || NONE)) : text;
  return { text, out, stat: { role, model: "fake", ms: 1, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 } };
}) as LlmFn;

// 한 사람이 미티를 불러 묻고 조용해진다
const SCRIPT = [
  { type: "speech_start", id: 1, t: 0.1, recv: 0.1 },
  { type: "partial", id: 1, text: "미티야 다이얼이", stable: 0, recv: 0.5 },
  { type: "speech_end", id: 1, t0: 0.1, t1: 1.6, recv: 1.7 },
  { type: "gap", after_id: 1, ms: 300, recv: 1.9 },
  { type: "final", id: 1, t0: 0.1, t1: 1.6, text: "미티야 다이얼이 몇 단계야?", speaker: "기헌", turn: 0.95, recv: 1.95 },
  { type: "gap", after_id: 1, ms: 800, recv: 2.4 },
  { type: "gap", after_id: 1, ms: 1500, recv: 3.1 },
] as (VoiceEvent & { recv: number })[];

describe("새 경로 + 같은 프로세스 두뇌", () => {
  let rt: RtServer;
  let voice: Awaited<ReturnType<typeof fakeVoice>>;
  let state: LiveState = initState("high");
  const clips: { rate: number; bytes: number; stopped: boolean }[] = [];
  let meetingId = "";
  let controlToken = "";
  let phone: RtPhone;

  beforeAll(async () => {
    setLlm(fakeLlm);
    TIMING.fastFirst = false;
    process.env.LIVE_AUTO_PROCESS = "0";
    voice = await fakeVoice(SCRIPT, 1);
    rt = await startRtServer({
      ticketSecret: SECRET,
      voiceUrl: voice.url,
      voiceToken: "vk",
      brain: (t) => localBrain(t.m, t.k),
      authorize: (t) => localKeyOk(t.m, t.k),
      internal: internalHandler("it"),
      session: { client: { quietMs: 100 }, audio: { tailMs: 100 }, endGraceMs: 200 },
    });
    const sp = createSpace("rt");
    const r = await fetch(`http://127.0.0.1:${rt.port}/internal/start`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-rt-internal": "it" },
      body: JSON.stringify({ spaceId: sp.id, title: "부름", agenda: [], intensity: "high", participants: ["기헌", "준영"] }),
    });
    ({ meetingId, controlToken } = await r.json());
    await getMeeting(meetingId)!.templatesReady;
    phone = new RtPhone({ url: rt.url, ticket: signTicket({ m: meetingId, k: controlToken, r: "host", p: ["기헌", "준영"] }, SECRET), audio: true, dispatch: (a) => (state = reduce(state, a)), player: fakePlayer(clips) });
    await phone.connect();
    phone.cmd({ name: "begin", save: false });
    await voice.done;
    for (let i = 0; i < 40 && !voice.got.ws.some((m) => (m as { on?: boolean; text?: string }).on && (m as { text?: string }).text?.includes("단계")); i++) await new Promise((r) => setTimeout(r, 100));
  }, 20_000);

  afterAll(async () => {
    phone?.close();
    await rt?.close();
    await voice?.close();
    setLlm(null);
    shutdownMeetings();
  });

  it("내부 열쇠 없이는 회의를 못 연다", async () => {
    const r = await fetch(`http://127.0.0.1:${rt.port}/internal/start`, { method: "POST", body: "{}" });
    expect(r.status).toBe(401);
    const bad = await fetch(`http://127.0.0.1:${rt.port}/internal/start`, { method: "POST", headers: { "x-rt-internal": "it" }, body: "{}" });
    expect(bad.status).toBe(400);
  });

  it("회의 열쇠가 틀린 입장권은 작업자가 거절", async () => {
    const p = new RtPhone({ url: rt.url, ticket: signTicket({ m: meetingId, k: "wrong", r: "host" }, SECRET), audio: false, dispatch() {} });
    await expect(p.connect()).rejects.toThrow(/입장권/);
    p.close();
  });

  it("두뇌가 받은 말을 기록하고, 부름에 대답한 문장을 서버가 목소리로 받아 폰에 흘린다", () => {
    const m = getMeeting(meetingId)!;
    expect(m.utts.map((u) => u.text)).toContain("미티야 다이얼이 몇 단계야?");
    const tts = voice.got.http.filter((h) => h.path === "/tts/stream").map((h) => (h.body as { text: string; session: string }));
    expect(tts.some((b) => b.text.includes("세 단계예요") && b.session === meetingId)).toBe(true);
    expect(clips.length).toBeGreaterThan(0);
    const on = voice.got.ws.filter((x) => (x as { type: string; on?: boolean }).type === "tts" && (x as { on?: boolean }).on) as { text: string }[];
    expect(on.some((x) => x.text.includes("세 단계예요"))).toBe(true);
  });

  it("화면 이벤트도 폰에 온다 (받아쓴 말, 미티가 말한 문장)", () => {
    expect(state.lines.some((l) => l.text.includes("몇 단계"))).toBe(true);
    expect(state.said.some((s) => s.sentences.join(" ").includes("세 단계예요"))).toBe(true);
  });
});
