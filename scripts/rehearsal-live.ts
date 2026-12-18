// 로컬 배포 리허설, 전체 묶음 회의 한 번: 웹(Next) + 실시간 작업자(두뇌 같은 프로세스) + 음성 서버 + Postgres 컨테이너에
// 폰이 붙는 길 그대로 녹음 하나를 흘린다. 모델과 받아쓰기는 진짜 (회의 1분에 몇십 센트 안쪽).
//   npx tsx scripts/rehearsal-live.ts --wav <16k 모노 wav> [--base http://localhost:3205] [--tail 8]
// 길: 가입 → 팀 → 회의 잡기 → /api/live/start(웹이 작업자로 넘김) → /api/live/{id}/rt-ticket → 폰 WS(작업자 /rt)
//     → begin → 녹음을 실제 속도로 → end → 정리 done 기다림 → 결과
import fs from "node:fs";
import { RtPhone } from "../src/components/live/rt-client";
import type { Clip } from "../src/components/live/client";
import type { LiveAction } from "../src/components/live/state";

const argv = process.argv.slice(2);
const opt = (k: string, d?: string) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : d;
};
const BASE = opt("base", "http://localhost:3205")!;
const WAV = opt("wav");
const TAIL_S = Number(opt("tail", "8"));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const step = (s: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}`);
let cookie = "";

type Json = ReturnType<typeof JSON.parse>;
async function req(method: string, path: string, body?: unknown, extra: Record<string, string> = {}): Promise<{ status: number; json: Json }> {
  const r = await fetch(BASE + path, {
    method,
    headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}), origin: BASE, ...extra },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const set = r.headers.getSetCookie?.() ?? [];
  if (set.length) cookie = set.map((c) => c.split(";")[0]).join("; ");
  const text = await r.text();
  try {
    return { status: r.status, json: text ? JSON.parse(text) : null };
  } catch {
    return { status: r.status, json: text };
  }
}
function must(ok: unknown, what: string, detail?: unknown): asserts ok {
  if (!ok) {
    console.error(`실패: ${what}`, detail === undefined ? "" : JSON.stringify(detail).slice(0, 400));
    process.exit(1);
  }
}

function pcmOf(file: string): Buffer {
  const b = fs.readFileSync(file);
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  must(v.getUint16(22, true) === 1 && v.getUint32(24, true) === 16000 && v.getUint16(34, true) === 16, "wav는 16kHz 모노 16비트", { ch: v.getUint16(22, true), rate: v.getUint32(24, true) });
  for (let o = 12; o + 8 <= b.length; ) {
    const id = b.toString("ascii", o, o + 4);
    const size = v.getUint32(o + 4, true);
    if (id === "data") return b.subarray(o + 8, o + 8 + size);
    o += 8 + size + (size & 1);
  }
  throw new Error("wav data 없음");
}

// 미티 소리는 받기만 하고 버린다 (몇 바이트 왔는지만 센다)
function sink(st: { clips: number; bytes: number; firstAt: number[] }) {
  return (body: ReadableStream<Uint8Array>): Clip => {
    st.clips++;
    let got = false;
    const reader = body.getReader();
    let firstR!: () => void;
    const first = new Promise<void>((r) => (firstR = r));
    let stop = false;
    const done = (async () => {
      for (;;) {
        const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
        if (done || stop) break;
        st.bytes += value!.length;
        if (!got) st.firstAt.push(Date.now()); // 폰에 첫 조각이 닿은 때 (지연 재기)
        got = true;
        firstR();
      }
      firstR();
      return !stop;
    })();
    return { first, done, stop: () => ((stop = true), void reader.cancel().catch(() => {})) };
  };
}

async function main() {
  must(WAV, "--wav 필요");
  const pcm = pcmOf(WAV);
  const h = await req("GET", "/api/health");
  step(`health ${JSON.stringify(h.json)}`);
  must(h.json?.checks?.postgres === "ok" && h.json?.checks?.voice === "ok", "health (Postgres, 음성 서버)", h.json);

  const su = await req("POST", "/api/auth/sign-up/email", { email: `live-${Date.now()}@example.com`, password: "rehearsal-pass-1", name: "기헌" });
  must(su.status === 200, "가입", su.json);
  const t = await req("POST", "/api/v1/teams", { name: "리허설 실시간팀" });
  const teamId: string = t.json.id;
  const mt = await req("POST", `/api/v1/teams/${teamId}/meetings`, { title: "리허설 실시간 회의" });
  const meetingId: string = mt.json.id;
  step(`팀 ${teamId}, 회의 ${meetingId} (planned)`);

  const st = await req("POST", "/api/live/start", { spaceId: teamId, meetingId, title: "리허설 실시간 회의", agenda: [{ title: "시연 준비", expected: ["역할", "날짜"] }], intensity: "mid", participants: ["기헌", "준영", "태은", "지호"] });
  must(st.status === 200 && st.json.meetingId === meetingId, "회의 시작 (웹 → 작업자)", st.json);
  // 몸통에 me를 대면 멤버 폰(마이크 없음)이 된다 (11/10 38fc754 뒤). 녹음을 흘리는 이 폰은 호스트로
  const tk = await req("POST", `/api/live/${meetingId}/rt-ticket`, {}, { "x-live-token": st.json.controlToken });
  must(tk.status === 200 && tk.json.ticket, "입장권", tk.json);
  step(`회의 시작, 입장권 받음 → ${tk.json.url}`);

  const s = { finals: 0, speaks: 0, hands: 0, cards: 0, clips: 0, bytes: 0, toasts: [] as string[], texts: [] as string[], firstAt: [] as number[], ends: [] as number[] };
  const dispatch = (a: LiveAction) => {
    if (a.src === "voice" && a.ev.type === "final" && a.ev.text) {
      s.finals++;
      s.ends.push(a.ev.t1);
      if (s.texts.length < 3) s.texts.push(`${a.ev.speaker ?? "?"}: ${a.ev.text.slice(0, 40)}`);
    }
    if (a.src === "agent" && a.ev.type === "speak") s.speaks++;
    if (a.src === "agent" && a.ev.type === "hand_raise") s.hands++;
    if (a.src === "agent" && a.ev.type === "change_card") s.cards++;
    if (a.src === "ui" && a.type === "toast") s.toasts.push(a.text);
  };
  const phone = new RtPhone({ url: tk.json.url, ticket: tk.json.ticket, audio: true, dispatch, player: sink(s) });
  await phone.connect();
  await sleep(800);
  phone.cmd({ name: "begin", save: false });
  await sleep(300);
  const audioStart = Date.now();
  for (let o = 0, k = 0; o < pcm.length; o += 2048, k++) {
    const wait = audioStart + (k * 1024 * 1000) / 16000 - Date.now();
    if (wait > 0) await sleep(wait);
    phone.sendPcm(new Uint8Array(pcm.subarray(o, o + 2048)));
  }
  const tail = Date.now() + TAIL_S * 1000;
  while (Date.now() < tail) {
    await sleep(64);
    phone.sendPcm(new Uint8Array(2048));
  }
  step(`녹음 ${(pcm.length / 32000).toFixed(1)}초 흘림: 확정 ${s.finals}개, 미티 말 ${s.speaks}, 손들기 ${s.hands}, 카드 ${s.cards}, 미티 소리 ${s.clips}개 ${s.bytes}바이트`);
  for (const x of s.texts) step(`  받아쓰기: ${x}`);
  // 폰에서 잰 지연: 사람 말 끝(final t1 − 164ms, 음성 서버 지연 기록과 같은 셈)부터 다음 말 끝 전까지 폰에 처음 닿은 미티 소리 (받침말·생각 소리·대답 중 먼저)
  // 서버에 올린 뒤 같은 녹음으로 다시 재는 자리 (docs/plan/latency-500-2026-11-13.md)
  const ends = s.ends.map((t1) => audioStart + t1 * 1000 - 164);
  const eh = ends.flatMap((e, i) => {
    const f = s.firstAt.find((x) => x >= e && x < (ends[i + 1] ?? Infinity));
    return f === undefined ? [] : [f - e];
  });
  const sorted = [...eh].sort((a, b) => a - b);
  if (sorted.length) step(`말 끝 → 폰 첫 소리 (대꾸한 말 ${sorted.length}개): 중앙 ${sorted[sorted.length >> 1]}ms, 범위 ${sorted[0]}~${sorted[sorted.length - 1]}ms, 500ms 안 ${sorted.filter((x) => x <= 500).length}개`);
  phone.cmd({ name: "end" });
  await sleep(1500);
  phone.close();

  let status = "";
  for (let i = 0; i < 300; i++) {
    status = (await req("GET", `/api/v1/teams/${teamId}/meetings/${meetingId}/status`)).json?.status;
    if (status === "done" || status === "error") break;
    await sleep(1000);
  }
  step(`정리 상태 ${status}`);
  must(status === "done", "정리 done", status);
  const res = await req("GET", `/api/v1/teams/${teamId}/meetings/${meetingId}/result`);
  step(`결과: "${res.json.oneLine}", 결정 ${res.json.decisions.length}, 할 일 ${res.json.actions.length}, 미티가 한 일 ${res.json.meetyActions.length}, 비용 $${res.json.usage?.totalCostUsd}`);
  const ut = await req("GET", `/api/v1/teams/${teamId}/meetings/${meetingId}/utterances?limit=200`);
  step(`발화 ${ut.json.items.length}개 저장됨`);
  const us = await req("GET", `/api/v1/teams/${teamId}/usage`);
  step(`팀 사용량 ${JSON.stringify(us.json.used)}`);
  if (s.toasts.length) step(`화면 알림: ${s.toasts.join(" / ")}`);
  step("전체 묶음 회의 한 번 끝까지 됨");
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
