// Discord 봇의 작은 조각들 (토큰 없이): 소리 형식, 섞기, 화자 붙이기, 연결 코드, 알림 글
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { VoiceSocket } from "../../src/components/live/client";
import { fileLinks, makeLinkCode, readLinkCode } from "../../services/discord/link";
import { FRAME, Mixer } from "../../services/discord/mixer";
import { Down48to16, rms, Up48Stereo } from "../../services/discord/pcm";
import { labelFinal, SpeakerTimeline, tapVoice } from "../../services/discord/speakers";
import { TalkOver } from "../../services/discord/talkover";
import { cardText, handText, joinFailText, noticeText, REPLY, summaryText, timeLeftText } from "../../services/discord/text";

const tone48 = (hz: number, n: number, amp = 8000) => {
  const st = new Int16Array(n * 2);
  for (let i = 0; i < n; i++) st[2 * i] = st[2 * i + 1] = Math.round(amp * Math.sin((2 * Math.PI * hz * i) / 48000));
  return st;
};

describe("소리 형식", () => {
  it("48kHz 스테레오를 16kHz 모노로: 길이 1/3, 말소리 대역은 남고 높은 소리는 깎인다", () => {
    const d = new Down48to16();
    const out = d.push(tone48(1000, 4800));
    expect(out.length).toBe(1600);
    expect(rms(out.subarray(100))).toBeGreaterThan(8000 * 0.7 * 0.9); // 사인 RMS = 진폭 × 0.707
    const hi = new Down48to16().push(tone48(12000, 4800));
    expect(rms(hi.subarray(100))).toBeLessThan(400); // 접혀 들어오면 4000Hz 소리로 남았을 것
  });

  it("20ms 조각으로 나눠 넣어도 통째로 넣은 것과 같다", () => {
    const all = tone48(440, 4800);
    const whole = new Down48to16().push(all);
    const d = new Down48to16();
    const parts: number[] = [];
    for (let o = 0; o < 4800; o += 960) parts.push(...d.push(all.subarray(o * 2, (o + 960) * 2)));
    expect(parts).toEqual([...whole]);
  });

  it("미티 목소리 24kHz 모노를 48kHz 스테레오로: 두 배 길이, 두 채널 같음, 홀수 바이트 조각도 이어 붙인다", () => {
    const pcm = new Int16Array(2400);
    for (let i = 0; i < pcm.length; i++) pcm[i] = (i * 13) % 2000;
    const bytes = new Uint8Array(pcm.buffer);
    const whole = new Up48Stereo(24000).push(bytes);
    expect(whole.length).toBe(2400 * 2 * 2 * 2); // 표본 2배 × 2채널 × 2바이트
    const u = new Up48Stereo(24000);
    const parts = Buffer.concat([u.push(bytes.subarray(0, 4801)), u.push(bytes.subarray(4801, 4802)), u.push(bytes.subarray(4802))]);
    expect(parts.equals(whole)).toBe(true);
    for (let i = 0; i < 100; i++) expect(whole.readInt16LE(i * 4)).toBe(whole.readInt16LE(i * 4 + 2));
  });
});

describe("섞기", () => {
  const frame = (v: number) => new Int16Array(FRAME).fill(v);
  it("두 사람 소리를 더하고, 이 조각에 누가 소리를 냈는지 준다", () => {
    const m = new Mixer();
    m.push("기헌", frame(1000));
    m.push("기헌", frame(1000));
    m.push("준영", frame(300));
    m.push("준영", frame(300));
    const f = m.tick();
    expect(f.pcm[0]).toBe(1300);
    expect(f.levels.get("기헌")).toBeCloseTo(1000);
    expect(f.levels.get("준영")).toBeCloseTo(300);
  });

  it("아무도 말하지 않으면 조용한 조각을 낸다 (음성 서버 시계가 멈추지 않게)", () => {
    const f = new Mixer().tick();
    expect(f.pcm.length).toBe(FRAME);
    expect(f.levels.size).toBe(0);
  });

  it("비었다가 다시 오는 사람은 두 조각이 쌓일 때까지 기다린다", () => {
    const m = new Mixer();
    m.push("기헌", frame(500));
    expect(m.tick().levels.size).toBe(0);
    m.push("기헌", frame(500));
    expect(m.tick().levels.get("기헌")).toBeCloseTo(500);
  });

  it("밀려 쌓이면 앞을 버리고 따라잡는다", () => {
    const m = new Mixer();
    for (let i = 0; i < 20; i++) m.push("기헌", frame(i));
    // 16번째에서 넘쳐 마지막 셋(13, 14, 15)만 남기고, 뒤로 16~19가 붙는다
    expect(m.dropped).toBe(13);
    expect(m.tick().pcm[0]).toBe(13);
  });

  it("조각 길이가 20ms에 안 맞아도 이어 붙인다", () => {
    const m = new Mixer();
    m.push("기헌", new Int16Array(FRAME * 1.5).fill(7));
    m.push("기헌", new Int16Array(FRAME * 0.5).fill(7));
    expect(m.tick().pcm[FRAME - 1]).toBe(7);
    expect(m.tick().pcm[0]).toBe(7);
  });
});

describe("화자 붙이기", () => {
  const lv = (o: Record<string, number>) => new Map(Object.entries(o));
  it("그 사이 소리를 가장 많이 낸 사람", () => {
    const tl = new SpeakerTimeline();
    for (let t = 0; t < 1000; t += 20) tl.mark(10_000 + t, lv(t < 600 ? { 기헌: 3000 } : { 준영: 2000 }));
    expect(tl.who(10_000, 10_500)).toBe("기헌");
    expect(tl.who(10_650, 11_000)).toBe("준영");
    expect(tl.who(20_000, 21_000)).toBeUndefined();
  });

  it("작은 소리(숨소리)는 세지 않는다", () => {
    const tl = new SpeakerTimeline();
    for (let t = 0; t < 1000; t += 20) tl.mark(t, lv({ 기헌: 3000, 준영: 100 }));
    for (let t = 1000; t < 2000; t += 20) tl.mark(t, lv({ 준영: 100 }));
    expect(tl.who(1200, 2000)).toBeUndefined();
  });

  it("final의 음성 서버 시계를 벽시계로 바꿔 이름을 넣고 임시 화자 표시를 뺀다", () => {
    const tl = new SpeakerTimeline();
    // 벽시계 5000~5500ms에 준영. 지금 시계 12초 = 벽시계 9000ms → 시계 8.0~8.5초가 벽시계 5000~5500
    for (let t = 5000; t < 5500; t += 20) tl.mark(t, lv({ 준영: 2500 }));
    const out = labelFinal({ type: "final", t0: 8.0, t1: 8.5, speaker: "화자 1", speaker_temp: true }, tl, 12, 9000);
    expect(out.speaker).toBe("준영");
    expect(out.speaker_temp).toBeUndefined();
    // 미티가 말하는 동안 한 말(echo 표시)도 Discord 사람 소리가 있었으면 사람 말이다 (Discord는 봇 소리를 돌려주지 않는다)
    expect(labelFinal({ type: "final", t0: 8.0, t1: 8.5, echo: true }, tl, 12, 9000).echo).toBeUndefined();
    // 사람 소리가 없던 때의 echo는 그대로 둔다
    expect(labelFinal({ type: "final", t0: 1.0, t1: 1.5, echo: true }, tl, 12, 9000).echo).toBe(true);
    const other = labelFinal({ type: "partial" }, tl, 12, 9000);
    expect(other).toEqual({ type: "partial" });
  });

  it("음성 서버 소켓 감싸기: Discord 회의만 이름을 바꾸고 폰 회의는 그대로 둔다", () => {
    const tl = new SpeakerTimeline();
    const meetings = new Map([["m-discord", tl]]);
    let wall = 0;
    const socks: { sent: unknown[]; s: VoiceSocket }[] = [];
    const open = () => {
      const sent: unknown[] = [];
      const s: VoiceSocket = { readyState: 1, binaryType: "", send: (d) => sent.push(d), close() {}, onopen: null, onmessage: null, onerror: null, onclose: null };
      socks.push({ sent, s });
      return s;
    };
    const tap = tapVoice(open, meetings, () => wall);
    for (const meeting of ["m-discord", "m-phone"]) {
      const v = tap("ws://x/ws");
      const got: string[] = [];
      v.onmessage = (m) => got.push(String(m.data));
      v.send(JSON.stringify({ type: "start", prompt: "", save: false, meeting }));
      // 1초 동안 20ms씩: 앞 0.5초 기헌
      for (let i = 0; i < 50; i++) {
        wall = i * 20;
        if (i < 25) tl.mark(wall, lv({ 기헌: 3000 }));
        v.send(new Uint8Array(640));
      }
      wall = 1000;
      socks.at(-1)!.s.onmessage!({ data: JSON.stringify({ type: "final", id: 1, t0: 0, t1: 0.5, text: "안녕", speaker: "화자 1", speaker_temp: true }) });
      const ev = JSON.parse(got[0]);
      if (meeting === "m-discord") expect(ev).toMatchObject({ speaker: "기헌", text: "안녕" });
      else expect(ev).toMatchObject({ speaker: "화자 1", speaker_temp: true });
      expect(socks.at(-1)!.sent.length).toBe(51); // 보낸 것은 그대로 넘긴다
    }
  });

  it("다시 붙은 연결은 resume.t부터 센다", () => {
    const tl = new SpeakerTimeline();
    for (let t = 0; t < 400; t += 20) tl.mark(t, lv({ 태은: 3000 }));
    let wall = 0;
    let inner!: VoiceSocket;
    const tap = tapVoice(() => (inner = { readyState: 1, binaryType: "", send() {}, close() {}, onopen: null, onmessage: null, onerror: null, onclose: null }), new Map([["m", tl]]), () => wall);
    const v = tap("ws://x/ws");
    let got = "";
    v.onmessage = (m) => (got = String(m.data));
    v.send(JSON.stringify({ type: "start", meeting: "m", resume: { id: 40, t: 100 } }));
    for (let i = 0; i < 20; i++) v.send(new Uint8Array(640)); // 0.4초
    wall = 400;
    inner.onmessage!({ data: JSON.stringify({ type: "final", id: 41, t0: 100.0, t1: 100.4, text: "네" }) });
    expect(JSON.parse(got).speaker).toBe("태은");
  });
});

describe("멈추기 규칙 (미티보다 먼저 말하던 사람)", () => {
  const lv = (o: Record<string, number>) => new Map(Object.entries(o));
  const run = (r: TalkOver, from: number, to: number, levels: Record<string, number>) => {
    const fired: number[] = [];
    for (let t = from; t < to; t += 20) if (r.frame(t, lv(levels))) fired.push(t);
    return fired;
  };

  it("말하던 사람이 미티 첫 소리 뒤 0.5초 넘게 이어 말하면 한 번 멈춘다", () => {
    const r = new TalkOver();
    run(r, 0, 1000, { 기헌: 3000 });
    r.started(1000);
    expect(run(r, 1000, 3000, { 기헌: 3000 })).toEqual([1500]);
  });

  it("짧게 말을 맺으면 (\"네\") 멈추지 않는다", () => {
    const r = new TalkOver();
    run(r, 0, 1000, { 기헌: 3000 });
    r.started(1000);
    expect(run(r, 1000, 1200, { 기헌: 3000 })).toEqual([]);
    expect(run(r, 1200, 3000, {})).toEqual([]);
  });

  it("미티가 말을 시작할 때 조용했으면 지켜보지 않는다 (그 뒤 새로 시작한 말은 음성 서버 barge_in이 잡는다)", () => {
    const r = new TalkOver();
    run(r, 0, 1000, {});
    r.started(1000);
    expect(run(r, 1000, 3000, { 준영: 3000 })).toEqual([]);
  });

  it("미티 소리가 끝나면 지켜보기를 그친다, 작은 소리는 말로 안 친다", () => {
    const r = new TalkOver();
    run(r, 0, 1000, { 기헌: 3000 });
    r.started(1000);
    r.stopped();
    expect(run(r, 1000, 3000, { 기헌: 3000 })).toEqual([]);
    const q = new TalkOver();
    run(q, 0, 1000, { 기헌: 100 });
    q.started(1000);
    expect(run(q, 1000, 3000, { 기헌: 100 })).toEqual([]);
  });
});

describe("연결 코드", () => {
  it("만든 코드로 팀을 읽고, 고치거나 지나면 못 읽는다", () => {
    const code = makeLinkCode("team-1", "s3cret", 60_000, 1000);
    expect(readLinkCode(code, "s3cret", 2000)).toBe("team-1");
    expect(readLinkCode(` ${code} `, "s3cret", 2000)).toBe("team-1");
    // 명령 줄을 통째로 코드 칸에 붙여 넣어도
    expect(readLinkCode(`/미티 연결 ${code}`, "s3cret", 2000)).toBe("team-1");
    expect(readLinkCode(code, "other", 2000)).toBeNull();
    expect(readLinkCode(code, "s3cret", 70_000)).toBeNull();
    const [body, sig] = code.split(".");
    const forged = Buffer.from(JSON.stringify({ t: "team-2", e: 9e15 })).toString("base64url");
    expect(readLinkCode(`${forged}.${sig}`, "s3cret", 2000)).toBeNull();
    expect(readLinkCode(body, "s3cret", 2000)).toBeNull();
  });

  it("서버와 팀 잇기를 파일에 남긴다", async () => {
    const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "meety-discord-")), "links.json");
    const a = fileLinks(f);
    expect(await a.team("g1")).toBeUndefined();
    await a.set("g1", "team-1");
    expect(await fileLinks(f).team("g1")).toBe("team-1");
  });
});

describe("알림 글", () => {
  it("들어올 때 알림: 듣는다, 바깥 회사로 보낸다, 끝나면 지운다, 내보내는 법", () => {
    const t = noticeText({ on: true, transcriptMinutes: 0, resultHours: 24 });
    for (const w of ["듣고", "받아쓰기 회사", "AI 모델 회사", "미티 사이트의 안내", "정리가 끝나면 바로", "24시간 뒤", "Discord에 남아요", "/미티 나가"]) expect(t).toContain(w);
    // 회사 이름은 웹사이트 안내에만 (11/14 기헌)
    for (const w of ["Soniox", "Anthropic", "OpenRouter", "OpenAI", "Claude"]) expect(t).not.toContain(w);
    // 끝나면 지우기가 꺼져 있으면 지운다고 말하지 않는다
    expect(noticeText({ on: false, transcriptMinutes: 0, resultHours: 24 })).not.toContain("지워요");
    // 베타 회의 시간 한도가 있으면 알린다
    expect(noticeText(undefined, 10)).toContain("모두 합쳐 10분까지");
    expect(noticeText(undefined, 0)).not.toContain("까지예요");
    expect(timeLeftText(60)).toBe("베타 시간이 1분 남았어요. 시간이 되면 미티가 정리하고 나가요.");
    // 팀 베타 시간을 다 쓴 팀이 /미티 들어와: 웹과 같은 말
    expect(joinFailText({ code: "quota_exceeded", details: { kind: "team_minutes", limit: 10, used: 10, resetsAt: null } })).toBe("미티가 들어가지 못했어요. 베타 시간을 다 썼어요. 베타는 팀마다 회의를 모두 합쳐 10분까지예요.");
    expect(joinFailText(new Error("음성 채널 연결 시간 넘김"))).toBe("미티가 들어가지 못했어요: 음성 채널 연결 시간 넘김");
    expect(t).not.toContain("갈피");
    expect(t.length).toBeLessThan(400);
  });

  it("요약은 2000자 안으로, 링크를 붙인다", () => {
    const items = Array.from({ length: 30 }, (_, i) => ({ agenda: `안건 ${i} ${"가".repeat(80)}`, expected: "", status: "open" as const, evidence: [] }));
    const t = summaryText({ url: "https://meety.example/t/1/meetings/2", oneLine: "출시일을 정했어요", items, done: true });
    expect(t.length).toBeLessThanOrEqual(1900);
    expect(t).toContain("출시일을 정했어요");
    expect(summaryText({ url: "https://meety.example/x", done: false, empty: true })).toBe("회의가 끝났어요. 받아쓴 말이 없어서 정리할 것이 없어요.");
    const short = summaryText({ url: "https://meety.example/x", done: false });
    expect(short).toContain("https://meety.example/x");
    expect(short).toContain("정리는 아직");
  });

  it("손든 말은 /미티 말해로 듣는다고 알리고, 리서치 근거는 있을 때만 올린다", () => {
    expect(handText("발표일이 20일로 바뀌었어요")).toContain("/미티 말해");
    expect(cardText("시장 규모는 3조 원이에요", [])).toBeNull();
    const t = cardText("시장 규모는 3조 원이에요", [{ label: "2026 회의 AI 시장 보고서", quote: "3조 원 규모" }]);
    expect(t).toContain("2026 회의 AI 시장 보고서");
    expect(t).toContain("3조 원 규모");
  });

  it("빗금 명령 답은 다음에 할 일을 말한다", () => {
    expect(REPLY.notLinked).toContain("설정 → 연동과 자료 → 디스코드에서 쓰기");
    expect(REPLY.notLinked).toContain("`/미티 연결`");
    expect(REPLY.noVoice).toContain("음성 채널에 들어간 뒤");
    expect(REPLY.linkNoPerm).toContain("서버 관리자에게");
    expect(REPLY.linkBadCode).toContain("새로 만들어");
    expect(REPLY.linked(true)).toContain("앞서 이어 둔 팀 대신");
    expect(REPLY.linked(false)).not.toContain("앞서");
    expect(REPLY.leaving("일반")).toContain("일반 채널 글 채팅");
    for (const v of Object.values(REPLY)) expect(typeof v === "function" ? v("x" as never) : v).not.toContain("갈피");
  });
});
