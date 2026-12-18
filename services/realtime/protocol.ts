// 폰 ↔ 실시간 작업자: WebSocket 하나 (docs/plan/realtime-architecture.md 3장)
//   올림  바이너리: 마이크 PCM16 16kHz 모노 (지금 화면 워크릿 그대로)
//         텍스트: PhoneMsg
//   내림  바이너리: 미티 소리 = [클립 번호 u32 LE][PCM16 모노]. 표본율은 앞서 보낸 clip 메시지에
//         텍스트: ServerMsg
import type { LiveAction } from "../../src/components/live/state";
import type { Intensity, RoleKind } from "../../src/lib/live/contract";

export type Role = "host" | "member" | "viewer";

// 폰이 시키는 일 (화면 버튼). LiveClient 메서드와 1:1
export type PhoneCmd =
  | { name: "enroll"; who: string | null; replace?: boolean }
  | { name: "begin"; save: boolean; announce?: string }
  | { name: "respond"; actionId: string; accept: boolean }
  | { name: "privateTo"; actionId: string; to: "person" | "all" | "drop" }
  | { name: "participation"; value: number; intensity: Intensity }
  | { name: "roles"; roles: Partial<Record<RoleKind, boolean>>; intensity: Intensity }
  | { name: "settings"; intensity: Intensity; confirmed: boolean }
  | { name: "interrupt" }
  | { name: "nameSpeaker"; temp: string; to: string } // 회의 중 "화자 1은 준영" (호스트)
  | { name: "end" };

export type PhoneMsg =
  // 처음 한 번: 입장권(Next가 서명) 또는 다시 붙을 때 받은 resume. lastSeq: 마지막으로 받은 ev 순번 (그 뒤만 다시 받는다)
  | { type: "hello"; ticket?: string; resume?: string; lastSeq?: number; audio?: boolean }
  // 소리 재생 알림: 첫 조각을 틀기 시작함(start), 끝까지 틂(end). 작업자는 start에 음성 서버로 tts on을 보낸다(에코 거르기)
  | { type: "play"; clip: number; state: "start" | "end"; gaps?: number; gapMs?: number } // end에 그 소리가 빈 횟수와 빈 시간 합 (11/14 흔들림 받이)
  | ({ type: "cmd" } & PhoneCmd);

export type ServerMsg =
  | { type: "ready"; meetingId: string; role: Role; resume: string; seq: number }
  // 화면 reducer에 그대로 넣을 것. seq는 회의 안에서 하나씩 는다 (다시 붙을 때 lastSeq로)
  | { type: "ev"; seq: number; a: LiveAction }
  | { type: "clip"; clip: number; rate: number }
  | { type: "clip_end"; clip: number }
  | { type: "flush"; clip: number } // 이 클립의 남은 소리를 버림 (끼어들기, 말 끊기)
  | { type: "error"; code: "ticket" | "resume" | "busy" | "full" | "bad"; message: string }
  | { type: "move" }; // 작업자가 내려감: 같은 resume으로 다시 붙는다

export function encodeAudio(clip: number, pcm: Uint8Array): Uint8Array {
  const out = new Uint8Array(4 + pcm.length);
  new DataView(out.buffer).setUint32(0, clip >>> 0, true);
  out.set(pcm, 4);
  return out;
}

export function decodeAudio(b: ArrayBuffer | Uint8Array): { clip: number; pcm: Uint8Array } | null {
  const u = b instanceof Uint8Array ? b : new Uint8Array(b);
  if (u.length < 4) return null;
  return { clip: new DataView(u.buffer, u.byteOffset, 4).getUint32(0, true), pcm: u.subarray(4) };
}

const CMDS = new Set(["enroll", "begin", "respond", "privateTo", "participation", "roles", "settings", "interrupt", "end", "nameSpeaker"]);
// 폰에서 온 텍스트를 믿을 만한 꼴로만 (모르는 건 null)
export function parsePhoneMsg(text: string): PhoneMsg | null {
  let m: unknown;
  try {
    m = JSON.parse(text);
  } catch {
    return null;
  }
  if (!m || typeof m !== "object") return null;
  const o = m as Record<string, unknown>;
  if (o.type === "hello") return o as PhoneMsg;
  if (o.type === "play" && typeof o.clip === "number" && (o.state === "start" || o.state === "end")) return o as PhoneMsg;
  if (o.type === "cmd" && typeof o.name === "string" && CMDS.has(o.name)) return o as PhoneMsg;
  return null;
}

// 호스트만 하는 일. 멤버는 손든 것 수락과 끊기까지, 보기 전용은 아무것도
export function allowed(role: Role, cmd: PhoneCmd["name"]): boolean {
  if (role === "host") return true;
  if (role === "member") return cmd === "respond" || cmd === "interrupt";
  return false;
}
