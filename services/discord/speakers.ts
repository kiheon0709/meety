// 받아쓰기에 Discord 사용자 이름을 화자로 붙인다.
// Discord는 사람마다 소리를 따로 주니 누가 언제 소리를 냈는지 안다 (Mixer levels). 음성 서버의 final {t0, t1}(받은 소리 기준 초)을
// 벽시계로 바꿔 그 사이 소리를 가장 많이 낸 사람을 화자로 넣는다. 목소리로 화자를 맞히는 결과(화자 N)는 덮어쓴다.
//
// 붙이는 자리: 작업자 안 지휘(LiveClient)가 음성 서버에 여는 소켓 (RtServerOpts.session.client.openVoice).
// 음성 서버 start 메시지의 meeting(회의 번호)으로 Discord 회의인지 알아보고, 아니면(폰 회의) 아무것도 바꾸지 않는다.
import type { VoiceSocket } from "../../src/components/live/client";

const KEEP_MS = 10 * 60_000; // 이만큼 지난 기록은 버린다
const PAD_MS = 150; // 말 앞뒤로 이만큼 더 본다 (VAD가 말 시작과 끝을 조금 다르게 자른다)
const MIN_LEVEL = 200; // 이보다 작은 소리는 셈하지 않는다 (숨소리, 잡음)

export class SpeakerTimeline {
  private marks: { at: number; levels: Map<string, number> }[] = [];

  // 20ms 조각 하나를 음성 서버로 보낸 때와 그 조각에 소리를 낸 사람
  mark(at: number, levels: Map<string, number>) {
    if (levels.size) this.marks.push({ at, levels });
    const old = at - KEEP_MS;
    let i = 0;
    while (i < this.marks.length && this.marks[i].at < old) i++;
    if (i) this.marks.splice(0, i);
  }

  // [from, to] (벽시계 ms) 사이에 소리를 가장 많이 낸 사람
  who(from: number, to: number): string | undefined {
    const sum = new Map<string, number>();
    for (const m of this.marks) {
      if (m.at < from - PAD_MS || m.at > to + PAD_MS) continue;
      for (const [name, lv] of m.levels) if (lv >= MIN_LEVEL) sum.set(name, (sum.get(name) ?? 0) + lv);
    }
    let best: string | undefined;
    let top = 0;
    for (const [name, s] of sum)
      if (s > top) {
        top = s;
        best = name;
      }
    return best;
  }
}

// 회의 번호 → 그 회의의 화자 기록 (Discord 통화가 시작할 때 넣고, 끝날 때 뺀다)
export const discordMeetings = new Map<string, SpeakerTimeline>();

type VoiceMsg = { type?: string; t0?: number; t1?: number; speaker?: string; speaker_temp?: boolean; echo?: boolean; meeting?: string; resume?: { t?: number } };

// final 하나를 고친다 (Discord 이름이 있으면). 바꾼 꼴을 돌려준다
export function labelFinal(ev: VoiceMsg, tl: SpeakerTimeline, clockNow: number, wallNow: number): VoiceMsg {
  if (ev.type !== "final" || typeof ev.t0 !== "number" || typeof ev.t1 !== "number") return ev;
  // 음성 서버 시계(초)를 벽시계로: 소리는 실시간으로 들어가니 지금에서 (지금 시계 - 그때)를 뺀다 (음성 서버 send_final과 같은 셈)
  const at = (t: number) => wallNow - (clockNow - t) * 1000;
  const name = tl.who(at(ev.t0), at(ev.t1));
  if (!name) return ev;
  const out = { ...ev, speaker: name };
  delete out.speaker_temp; // Discord 이름은 진짜 이름이라 두뇌로 넘긴다 (임시 화자 "화자 N"은 안 넘긴다)
  // 미티가 말하는 동안 한 말은 음성 서버가 echo(스피커로 돌아온 미티 목소리일 수 있음)로 표시하고, 두뇌는 그 말을 답하지도 기록하지도 않는다.
  // Discord는 봇 자기 소리를 돌려주지 않으니, Discord 사람 소리가 있었던 말은 echo가 아니다 (11/14 다시 듣기: "미티야, 안녕"이 이렇게 빠졌다)
  delete out.echo;
  return out;
}

// 음성 서버 소켓을 감싼다: 보낸 소리 길이로 음성 서버 시계를 따라가고, Discord 회의면 final에 이름을 붙인다
export function tapVoice(open: (url: string) => VoiceSocket, meetings = discordMeetings, now: () => number = Date.now): (url: string) => VoiceSocket {
  return (url) => {
    const ws = open(url);
    let clock = 0; // 음성 서버 시계 (이 연결로 보낸 소리 초, 다시 붙은 연결은 resume.t부터)
    let meeting: string | undefined;
    const tap: VoiceSocket = {
      get readyState() {
        return ws.readyState;
      },
      get binaryType() {
        return ws.binaryType;
      },
      set binaryType(v: string) {
        ws.binaryType = v;
      },
      send(data) {
        if (typeof data === "string") {
          if (data.includes('"start"')) {
            try {
              const m = JSON.parse(data) as VoiceMsg;
              if (m.type === "start") {
                if (m.meeting) meeting = m.meeting;
                if (typeof m.resume?.t === "number" && clock === 0) clock = m.resume.t;
              }
            } catch {
              /* 그대로 보낸다 */
            }
          }
        } else clock += (data as ArrayBufferView | ArrayBuffer).byteLength / 32000; // 16kHz PCM16 모노
        ws.send(data);
      },
      close: () => ws.close(),
      onopen: null,
      onmessage: null,
      onerror: null,
      onclose: null,
    };
    ws.onopen = (e) => tap.onopen?.(e);
    ws.onerror = (e) => tap.onerror?.(e);
    ws.onclose = (e) => tap.onclose?.(e);
    ws.onmessage = (m) => {
      const tl = meeting ? meetings.get(meeting) : undefined;
      if (tl && typeof m.data === "string" && m.data.includes('"final"')) {
        try {
          const ev = JSON.parse(m.data) as VoiceMsg;
          const out = labelFinal(ev, tl, clock, now());
          if (out !== ev) return tap.onmessage?.({ data: JSON.stringify(out) });
        } catch {
          /* 그대로 넘긴다 */
        }
      }
      tap.onmessage?.(m);
    };
    return tap;
  };
}
