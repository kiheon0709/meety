// 녹음을 Discord에서 온 소리처럼 흘려 넣어 한 바퀴 돌린다 (Discord 토큰 없이, 진짜 음성 서버와 두뇌로).
//   녹음(16kHz) → 48kHz 스테레오 → Opus 20ms 꾸러미 → Call(섞기, 화자 기록) → 작업자(호스트 폰) → 음성 서버(받아쓰기) → 두뇌
//   → 미티 목소리 → 48kHz 스테레오 (Discord 재생기로 갈 소리를 파일로 적는다)
// 실행: 음성 서버를 먼저 띄우고
//   RT_VOICE_URL=ws://127.0.0.1:8834/ws GALPI_DB_PATH=<시험 DB 사본> MEETY_ENV_FILE=<.env.local> REPLAY_SPACE=<스페이스> npx tsx services/discord/replay.ts <출력 폴더>
//   말하는 차례: REPLAY_TURNS="기헌:tests/fixtures/real-wake/k-hello.wav,태은:tests/fixtures/real-wake/r1-share.wav"
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import OpusScript from "opusscript";

// 키는 .env.local에서 (출력하지 않는다)
const envFile = process.env.MEETY_ENV_FILE;
if (envFile && fs.existsSync(envFile))
  for (const line of fs.readFileSync(envFile, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
process.env.RT_TICKET_SECRET ||= crypto.randomBytes(16).toString("hex");
process.env.RT_INTERNAL_TOKEN ||= crypto.randomBytes(16).toString("hex");
process.env.DISCORD_BOT_TOKEN ||= "replay"; // discordWorkerOpts가 화자 붙이기를 켜게 (봇은 띄우지 않는다)

const out = process.argv[2] ?? "replay-out";
fs.mkdirSync(out, { recursive: true });
const turns = (process.env.REPLAY_TURNS ?? "기헌:tests/fixtures/real-wake/k-hello.wav,태은:tests/fixtures/real-wake/r1-share.wav").split(",").map((s) => {
  const [name, file] = s.split(":");
  return { name, file };
});

function readWav16(file: string): Int16Array {
  const b = fs.readFileSync(file);
  let o = 12;
  while (o < b.length) {
    const id = b.toString("ascii", o, o + 4);
    const size = b.readUInt32LE(o + 4);
    if (id === "data") return new Int16Array(b.buffer.slice(b.byteOffset + o + 8, b.byteOffset + o + 8 + size));
    o += 8 + size + (size & 1);
  }
  throw new Error(`wav data 없음: ${file}`);
}

function wav48(chunks: Buffer[]): Buffer {
  const data = Buffer.concat(chunks);
  const h = Buffer.alloc(44);
  h.write("RIFF", 0);
  h.writeUInt32LE(36 + data.length, 4);
  h.write("WAVEfmt ", 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(2, 22);
  h.writeUInt32LE(48000, 24);
  h.writeUInt32LE(48000 * 4, 28);
  h.writeUInt16LE(4, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36);
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

async function main() {
  const { startWorker } = await import("../realtime/worker");
  const { discordWorkerOpts } = await import("./index");
  const { signTicket } = await import("../realtime/ticket");
  const { Call, rawStream } = await import("./call");
  const { Up48Stereo } = await import("./pcm");
  const { DISCORD_HELLO } = await import("./text");
  const t0 = Date.now();
  const at = () => ((Date.now() - t0) / 1000).toFixed(2);
  const lines: string[] = [];
  const note = (s: string) => (lines.push(`[${at()}] ${s}`), console.log(`[${at()}] ${s}`));

  const { rt, store } = await startWorker({ ...process.env, RT_PORT: "0", RT_STORE: "memory" }, discordWorkerOpts(process.env));
  const http = rt.url.replace(/^ws/, "http").replace(/\/rt$/, "");
  const space = process.env.REPLAY_SPACE ?? "sp_jlinufaz";
  const names = turns.map((t) => t.name);
  const r = await fetch(`${http}/internal/start`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-rt-internal": process.env.RT_INTERNAL_TOKEN! },
    body: JSON.stringify({ spaceId: space, title: "Discord 다시 듣기 시험", agenda: [], intensity: "mid", participants: [...new Set(names)], host: names[0] }),
  });
  const m = (await r.json()) as { meetingId: string; controlToken: string; error?: string };
  if (!r.ok) throw new Error(m.error ?? `start ${r.status}`);
  note(`회의 ${m.meetingId}`);

  // 미티 소리: Discord 재생기로 갈 48kHz 스테레오를 실시간 길이로 "틀며" 파일에 적는다
  const played: Buffer[] = [];
  const clips: { start: number; text?: string; bytes: number; stopped: boolean }[] = [];
  const player = (body: ReadableStream<Uint8Array>, rate: number) => {
    const up = new Up48Stereo(rate);
    const s = rawStream(body, (b) => up.push(b));
    const rec = { start: Date.now() - t0, bytes: 0, stopped: false };
    clips.push(rec);
    let firstR!: () => void;
    const first = new Promise<void>((res) => (firstR = res));
    let stop!: () => void;
    const stopped = new Promise<boolean>((res) => (stop = () => res(false)));
    const ended = new Promise<void>((res) => s.src.on("end", res).on("close", res));
    s.src.on("data", (b: Buffer) => {
      rec.bytes += b.length;
      played.push(b);
      firstR();
    });
    const done = Promise.race([ended.then(() => new Promise<boolean>((res) => setTimeout(() => res(true), (rec.bytes / 192000) * 1000))), stopped]);
    return {
      first,
      done,
      stop: () => {
        rec.stopped = true;
        s.cancel();
        stop();
      },
    };
  };

  const finals: { at: string; speaker?: string; text: string; temp?: boolean }[] = [];
  const speaks: { at: string; kind?: string; text: string }[] = [];
  let lastHumanEnd = 0;
  const call = new Call({
    meetingId: m.meetingId,
    url: rt.url,
    ticket: signTicket({ m: m.meetingId, k: m.controlToken, r: "host", t: space, p: names }, process.env.RT_TICKET_SECRET!),
    player,
    hello: DISCORD_HELLO,
    log: (k, d) => (k === "rt_error" || k === "toast" ? note(`${k} ${JSON.stringify(d)}`) : undefined),
    onCard: (a) => {
      if (a.src === "voice" && a.ev.type === "final" && a.ev.text) {
        finals.push({ at: at(), speaker: a.ev.speaker, text: a.ev.text, temp: (a.ev as { speaker_temp?: boolean }).speaker_temp });
        note(`받아씀 ${a.ev.speaker ?? "?"}: ${a.ev.text}`);
      }
      if (a.src === "agent" && a.ev.type === "speak") {
        speaks.push({ at: at(), kind: a.ev.kind, text: a.ev.text });
        note(`미티 말 (${a.ev.kind}): ${a.ev.text}`);
      }
    },
  });
  await call.start();
  note("호스트 폰으로 붙음, 첫인사 요청");
  await new Promise((res) => setTimeout(res, 6000)); // 첫인사가 끝나기를

  // 사람마다 Opus로 흘려 넣기
  const ids = new Map<string, string>();
  for (const t of turns) {
    const pcm = readWav16(t.file);
    const up = new Up48Stereo(16000).push(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength));
    const enc = new OpusScript(48000, 2, OpusScript.Application.VOIP);
    const frames = Math.floor(up.length / 3840);
    const id = ids.get(t.name) ?? `u${ids.size + 1}`;
    ids.set(t.name, id);
    note(`${t.name} 말하기 시작 (${path.basename(t.file)}, ${(frames * 0.02).toFixed(1)}초)`);
    const start = Date.now();
    for (let f = 0; f < frames; f++) {
      call.opus(id, t.name, Buffer.from(enc.encode(up.subarray(f * 3840, (f + 1) * 3840), 960)));
      const wait = start + (f + 1) * 20 - Date.now();
      if (wait > 0) await new Promise((res) => setTimeout(res, wait));
    }
    enc.delete();
    lastHumanEnd = Date.now() - t0;
    note(`${t.name} 말 끝`);
    await new Promise((res) => setTimeout(res, 1500));
  }

  // 미티 대답을 기다린다 (마지막 말 뒤 25초)
  const answerBy = Date.now() + 25_000;
  while (Date.now() < answerBy && !clips.some((c) => c.start > lastHumanEnd)) await new Promise((res) => setTimeout(res, 200));
  const firstAnswer = clips.find((c) => c.start > lastHumanEnd);
  if (firstAnswer) note(`마지막 말 끝 → 미티 첫 소리 ${((firstAnswer.start - lastHumanEnd) / 1000).toFixed(2)}초 (받아쓰기 확정 기다림 포함)`);
  await new Promise((res) => setTimeout(res, 8000)); // 대답을 끝까지
  const ended = await call.end(30_000);
  note(`회의 끝: 체크리스트 ${ended.items?.length ?? 0}개, 정리 회의 ${ended.sessionId ?? "없음"}`);
  fs.writeFileSync(path.join(out, "meety-out-48k-stereo.wav"), wav48(played));
  const report = { meetingId: m.meetingId, turns, finals, speaks, clips, stats: call.stats(), ended };
  fs.writeFileSync(path.join(out, "replay.json"), JSON.stringify(report, null, 2));
  fs.writeFileSync(path.join(out, "replay.log"), lines.join("\n") + "\n");
  await rt.close();
  await store.close();
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
