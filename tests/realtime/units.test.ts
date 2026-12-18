// 실시간 작업자 작은 조각: 소리 프레임, 폰 메시지 거르기, 입장권, 서버 재생기
import { describe, expect, it } from "vitest";
import { PhoneAudio, wavInfo } from "../../services/realtime/phone-audio";
import { allowed, decodeAudio, encodeAudio, parsePhoneMsg, type ServerMsg } from "../../services/realtime/protocol";
import { signTicket, TicketBook } from "../../services/realtime/ticket";

describe("소리 프레임", () => {
  it("클립 번호 4바이트 + PCM, 되돌리면 같다", () => {
    const f = encodeAudio(70000, new Uint8Array([1, 2, 3]));
    expect(f.length).toBe(7);
    const d = decodeAudio(f.buffer as ArrayBuffer)!;
    expect(d.clip).toBe(70000);
    expect([...d.pcm]).toEqual([1, 2, 3]);
    expect(decodeAudio(new Uint8Array(2))).toBeNull();
  });
});

describe("폰 메시지", () => {
  it("아는 꼴만 받는다", () => {
    expect(parsePhoneMsg('{"type":"hello","ticket":"t"}')).toMatchObject({ type: "hello" });
    expect(parsePhoneMsg('{"type":"play","clip":3,"state":"start"}')).toMatchObject({ clip: 3 });
    expect(parsePhoneMsg('{"type":"play","clip":"3","state":"start"}')).toBeNull();
    expect(parsePhoneMsg('{"type":"cmd","name":"end"}')).toMatchObject({ name: "end" });
    expect(parsePhoneMsg('{"type":"cmd","name":"rm -rf"}')).toBeNull();
    expect(parsePhoneMsg("not json")).toBeNull();
  });
  it("역할별로 할 수 있는 명령", () => {
    expect(allowed("host", "end")).toBe(true);
    expect(allowed("member", "respond")).toBe(true);
    expect(allowed("member", "settings")).toBe(false);
    expect(allowed("viewer", "respond")).toBe(false);
  });
});

describe("입장권", () => {
  it("서명, 만료, 한 번만", () => {
    const book = new TicketBook("s");
    const t = signTicket({ m: "m1", r: "host", p: ["기헌"] }, "s");
    expect(book.verify(t)).toMatchObject({ m: "m1", r: "host", p: ["기헌"] });
    expect(book.verify(t)).toBeNull(); // 두 번째
    expect(book.verify(signTicket({ m: "m1", r: "host" }, "x"))).toBeNull();
    expect(book.verify(signTicket({ m: "m1", r: "host" }, "s", 1000), Date.now() + 2000)).toBeNull();
    const [body, sig] = signTicket({ m: "m1", r: "viewer" }, "s").split(".");
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, "base64url").toString()), r: "host" })).toString("base64url");
    expect(book.verify(`${forged}.${sig}`)).toBeNull();
    expect(new TicketBook("").verify(t)).toBeNull();
  });
});

function wav(rate: number, samples: number) {
  const b = Buffer.alloc(44 + samples * 2);
  b.write("RIFF", 0);
  b.writeUInt32LE(36 + samples * 2, 4);
  b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36);
  b.writeUInt32LE(samples * 2, 40);
  return new Uint8Array(b);
}

const streamOf = (...parts: Uint8Array[]) =>
  new ReadableStream<Uint8Array>({
    start(c) {
      for (const p of parts) c.enqueue(p);
      c.close();
    },
  });

function sink(audio: boolean) {
  const json: ServerMsg[] = [];
  const bin: Uint8Array[] = [];
  return { json, bin, s: { json: (m: ServerMsg) => json.push(m), bin: (b: Uint8Array) => bin.push(b), hasAudio: () => audio } };
}

describe("서버 재생기", () => {
  it("wav 머리에서 표본율과 data 위치", () => {
    expect(wavInfo(wav(24000, 10))).toEqual({ rate: 24000, data: 44, len: 20 });
    expect(wavInfo(new Uint8Array(10))).toBeNull();
  });

  it("소리 폰이 없으면 보낸 때 시작, 소리 길이만큼 뒤 끝 (silentAudio와 같은 셈)", async () => {
    const k = sink(false);
    const a = new PhoneAudio(k.s);
    const t0 = Date.now();
    const c = a.stream(streamOf(new Uint8Array(1600)), 16000); // 0.05초
    await c.first;
    expect(await c.done).toBe(true);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(45);
    expect(k.json.map((m) => m.type)).toEqual(["clip", "clip_end"]);
  });

  it("소리 폰이 있으면 play 알림으로 시작과 끝, 큰 조각은 나눠 보낸다", async () => {
    const k = sink(true);
    const a = new PhoneAudio(k.s, { frameBytes: 1000, tailMs: 5000 });
    const c = a.stream(streamOf(new Uint8Array(2500)), 24000);
    let first = false;
    void Promise.resolve(c.first).then(() => (first = true));
    await new Promise((r) => setTimeout(r, 20));
    expect(first).toBe(false); // 알림 전
    expect(k.bin.map((b) => b.length)).toEqual([1004, 1004, 504]);
    a.onPlay(1, "start");
    await c.first;
    a.onPlay(1, "end");
    expect(await c.done).toBe(true);
  });

  it("알림이 안 오면 ackMs, tailMs 뒤에 대신 푼다", async () => {
    const k = sink(true);
    const seen: string[] = [];
    const a = new PhoneAudio(k.s, { ackMs: 20, tailMs: 20, trace: (kind) => seen.push(kind) });
    const c = a.stream(streamOf(new Uint8Array(480)), 24000);
    expect(await c.done).toBe(true);
    expect(seen).toEqual(["clip_first_sent", "play_ack_timeout", "play_end_timeout"]);
  });

  it("stop하면 flush를 보내고 done은 false", async () => {
    const k = sink(true);
    const a = new PhoneAudio(k.s);
    let ctl!: ReadableStreamDefaultController<Uint8Array>;
    const c = a.stream(new ReadableStream({ start: (x) => void (ctl = x) }), 24000);
    ctl.enqueue(new Uint8Array(100));
    await new Promise((r) => setTimeout(r, 5));
    c.stop();
    expect(await c.done).toBe(false);
    expect(k.json.at(-1)).toEqual({ type: "flush", clip: 1 });
  });

  it("wav 통째(play)도 PCM만 흘린다", async () => {
    const k = sink(false);
    const a = new PhoneAudio(k.s);
    const c = a.play(new Blob([wav(16000, 160) as BlobPart]));
    expect(await c.done).toBe(true);
    expect(k.json[0]).toEqual({ type: "clip", clip: 1, rate: 16000 });
    expect(k.bin[0].length).toBe(4 + 320);
  });
});
