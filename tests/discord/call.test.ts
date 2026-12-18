// Discord 통화 한 줄기 (토큰, 모델 없이): 두 사람 Opus 꾸러미 → 섞기 → 작업자(호스트 폰 하나) → 가짜 음성 서버(소리 크기로 마디를 자름)
//   → final에 Discord 이름이 붙어 두뇌로 가나, 미티 소리가 재생기로 오나, 사람이 끼어들면(barge_in) 재생기가 멈추나, 끝내면 체크리스트가 오나
import http from "node:http";
import type { AddressInfo } from "node:net";
import OpusScript from "opusscript";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocketServer } from "ws";
import { fetchStream, httpBrain, type VoiceSocket } from "../../src/components/live/client";
import { Call } from "../../services/discord/call";
import { discordMeetings, tapVoice } from "../../services/discord/speakers";
import { startRtServer, type RtServer } from "../../services/realtime/server";
import { signTicket } from "../../services/realtime/ticket";
import { startFakeBrain } from "../e2e/fake-brain";
import { fakePlayer } from "../realtime/helpers";

const SECRET = "test-secret";

// 가짜 음성 서버: 받은 소리를 20ms씩 크기로 보고, 큰 소리가 이어진 동안을 마디 하나로 친다 (조용함 0.2초면 마디 끝).
// 화자는 언제나 "화자 1"(임시) — Discord 이름으로 바뀌어야 한다. tts on을 처음 받으면 barge_in을 한 번 보낸다 (끼어들기 흉내)
async function segmentingVoice(opts: { bargeOnTts: boolean }) {
  const got = { finals: [] as { t0: number; t1: number }[], tts: [] as unknown[], barged: false };
  const server = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      if ((req.url ?? "").startsWith("/tts/stream")) {
        res.writeHead(200, { "content-type": "audio/L16;rate=24000;channels=1", "x-sample-rate": "24000" });
        return res.end(Buffer.alloc(24000 * 2 * 1, 1)); // 1초
      }
      res.writeHead(200, { "content-type": "application/json" }).end("{}");
    });
  });
  const wss = new WebSocketServer({ server, path: "/ws" });
  wss.on("connection", (ws) => {
    let frames = 0;
    let rest = Buffer.alloc(0);
    let seg: { id: number; t0: number; quiet: number; t1: number } | null = null;
    let ids = 0;
    const send = (m: object) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(m));
    ws.on("message", (data, bin) => {
      if (!bin) {
        const m = JSON.parse(String(data));
        if (m.type === "tts") got.tts.push(m);
        if (m.type === "tts" && m.on && opts.bargeOnTts && !got.barged) {
          got.barged = true;
          send({ type: "barge_in", id: 77, t: frames * 0.02 });
          setTimeout(() => send({ type: "final", id: 77, t0: frames * 0.02, t1: frames * 0.02 + 0.3, text: "잠깐만요", speaker: "화자 1", speaker_temp: true }), 100);
        }
        return;
      }
      rest = Buffer.concat([rest, data as Buffer]);
      for (; rest.length >= 640; rest = rest.subarray(640)) {
        let s = 0;
        for (let i = 0; i < 640; i += 2) s += rest.readInt16LE(i) ** 2;
        const loud = Math.sqrt(s / 320) > 500;
        const t = frames++ * 0.02;
        if (loud && !seg) {
          seg = { id: ++ids, t0: t, quiet: 0, t1: t };
          send({ type: "speech_start", id: seg.id, t });
        } else if (seg && loud) {
          seg.quiet = 0;
          seg.t1 = t + 0.02;
        } else if (seg && ++seg.quiet >= 10) {
          const f = { type: "final", id: seg.id, t0: seg.t0, t1: seg.t1, text: `말 ${seg.id}`, speaker: "화자 1", speaker_temp: true, turn: 0.9 };
          got.finals.push({ t0: seg.t0, t1: seg.t1 });
          send({ type: "speech_end", id: seg.id, t0: seg.t0, t1: seg.t1 });
          send(f);
          seg = null;
        }
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  return { url: `ws://127.0.0.1:${port}/ws`, got, close: () => new Promise<void>((r) => (wss.close(), server.close(() => r()))) };
}

// 사인 소리를 Discord처럼 20ms Opus 꾸러미로 (48kHz 스테레오)
function opusTone(hz: number, ms: number): Buffer[] {
  const enc = new OpusScript(48000, 2, OpusScript.Application.VOIP);
  const out: Buffer[] = [];
  for (let f = 0; f < ms / 20; f++) {
    const pcm = Buffer.alloc(960 * 4);
    for (let i = 0; i < 960; i++) {
      const v = Math.round(9000 * Math.sin((2 * Math.PI * hz * (f * 960 + i)) / 48000));
      pcm.writeInt16LE(v, i * 4);
      pcm.writeInt16LE(v, i * 4 + 2);
    }
    out.push(Buffer.from(enc.encode(pcm, 960)));
  }
  enc.delete();
  return out;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function speak(call: Call, userId: string, name: string, packets: Buffer[]) {
  for (const p of packets) {
    call.opus(userId, name, p);
    await sleep(20);
  }
}

describe("Discord 통화 한 줄기 (작업자, 가짜 음성 서버, 가짜 두뇌)", () => {
  let brain: Awaited<ReturnType<typeof startFakeBrain>>;
  let voice: Awaited<ReturnType<typeof segmentingVoice>>;
  let rt: RtServer;
  let call: Call;
  let meetingId = "";
  const clips: { rate: number; bytes: number; stopped: boolean }[] = [];
  let ended: { sessionId?: string; items?: unknown[] } | null = null;

  beforeAll(async () => {
    brain = await startFakeBrain();
    voice = await segmentingVoice({ bargeOnTts: true });
    rt = await startRtServer({
      ticketSecret: SECRET,
      voiceUrl: voice.url,
      brain: (t) => httpBrain({ brain: brain.url, meetingId: t.m, token: t.k, openStream: fetchStream(fetch) }),
      session: { client: { quietMs: 50, minLeadMs: 0, openVoice: tapVoice((u) => new WebSocket(u) as unknown as VoiceSocket) }, audio: { tailMs: 200 }, endGraceMs: 500 },
    });
    const r = await fetch(`${brain.url}/api/live/start`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ spaceId: "sp", title: "Discord 회의", agenda: [], intensity: "high", participants: ["기헌", "준영"] }),
    });
    const j = (await r.json()) as { meetingId: string; controlToken: string };
    meetingId = j.meetingId;
    call = new Call({
      meetingId,
      url: rt.url,
      ticket: signTicket({ m: meetingId, k: j.controlToken, r: "host", p: ["기헌", "준영"] }, SECRET),
      player: fakePlayer(clips),
      hello: "안녕하세요, 미티예요.",
      onEnded: (e) => (ended = e),
    });
    await call.start();
  }, 20_000);

  afterAll(async () => {
    call?.close();
    await rt?.close();
    await voice?.close();
    await brain?.close();
  });

  it("첫인사를 말하다가 사람이 끼어들면 재생기가 멈춘다", async () => {
    for (let i = 0; i < 100 && !voice.got.barged; i++) await sleep(50);
    expect(voice.got.barged).toBe(true);
    for (let i = 0; i < 40 && !clips[0]?.stopped; i++) await sleep(50);
    expect(clips[0]).toMatchObject({ rate: 24000, stopped: true });
  }, 10_000);

  it("두 사람이 차례로 말하면 받아쓴 말마다 그 사람 Discord 이름이 화자로 두뇌에 간다", async () => {
    await sleep(500);
    await speak(call, "u1", "기헌", opusTone(440, 600));
    await sleep(600);
    await speak(call, "u2", "준영", opusTone(660, 600));
    await sleep(800);
    const utts = brain.calls.filter((c) => c.path.endsWith("/utterance")).map((c) => c.body as { text: string; speaker?: string; tempSpeaker?: string });
    const ours = utts.filter((u) => u.text.startsWith("말 "));
    expect(ours.map((u) => u.speaker)).toEqual(["기헌", "준영"]);
    expect(ours.every((u) => !u.tempSpeaker)).toBe(true);
    // 끼어든 말(barge 흉내)도 그때 소리를 낸 사람이 없으니 이름 없이 그대로 (임시 화자는 두뇌로 안 간다)
    expect(voice.got.finals.length).toBe(2);
    expect(call.stats().frames).toBeGreaterThan(100);
  }, 15_000);

  it("끝내면 체크리스트와 정리 회의 번호를 받고 화자 기록을 치운다", async () => {
    const r = await call.end(10_000);
    expect(ended).not.toBeNull();
    expect(r.items).toBeDefined();
    expect(discordMeetings.has(meetingId)).toBe(false);
  }, 20_000);
});
