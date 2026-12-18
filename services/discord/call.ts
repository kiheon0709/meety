// 음성 채널 하나 = 미티 회의 하나. Discord 쪽 소리와 작업자(/rt) 사이를 잇는다.
//   듣기: 사람마다 Opus → 48kHz 스테레오로 풀기 → 16kHz 모노 → 섞기(Mixer) → 20ms마다 작업자로 (폰 마이크와 같은 꼴)
//         그 조각에 누가 소리를 냈는지 SpeakerTimeline에 적는다 → 작업자 안 tapVoice가 final에 Discord 이름을 붙인다
//   말하기: 작업자가 보내는 미티 소리(clip) → 48kHz 스테레오 → Discord 재생기. 끊기(flush)면 바로 멈춘다
// 작업자에게 봇은 "호스트 폰 하나"다 (RtPhone, 브라우저 화면과 같은 코드). 지휘, 에코, 끼어들기 판단은 작업자가 그대로 한다.
import { Readable } from "node:stream";
import OpusScript from "opusscript";
import type { Clip, VoiceSocket } from "../../src/components/live/client";
import { RtPhone } from "../../src/components/live/rt-client";
import type { LiveAction } from "../../src/components/live/state";
import type { ChecklistItem } from "../../src/lib/live/contract";
import { frameClock, Mixer } from "./mixer";
import { Down48to16 } from "./pcm";
import { discordMeetings, SpeakerTimeline } from "./speakers";
import { TalkOver } from "./talkover";

export type Player = (body: ReadableStream<Uint8Array>, rate: number) => Clip;

export interface CallOpts {
  meetingId: string;
  url: string; // 작업자 ws://127.0.0.1:포트/rt
  ticket: string; // 호스트 입장권 (signTicket)
  player: Player; // 미티 소리를 내는 곳 (Discord 재생기, 시험은 가짜)
  hello?: string; // 미티가 말로 할 첫인사
  openSocket?: (url: string) => VoiceSocket;
  log?: (kind: string, data?: unknown) => void;
  onEnded?: (r: { sessionId?: string; items?: ChecklistItem[] }) => void; // 회의가 끝났다 (나가기 명령이든, 말로 "오늘은 여기까지"든)
  onCard?: (a: LiveAction) => void; // 화면 카드 등 (글 채팅으로 올릴 것을 고르는 쪽에서)
}

export class Call {
  readonly timeline = new SpeakerTimeline();
  private mixer = new Mixer();
  private talkOver = new TalkOver();
  private users = new Map<string, { name: string; dec: OpusScript; down: Down48to16 }>();
  private phone: RtPhone;
  private clock: { stop(): void } | null = null;
  private items: ChecklistItem[] | undefined;
  private sessionId: string | undefined;
  private endedR!: () => void;
  readonly ended = new Promise<void>((r) => (this.endedR = r));
  private isEnded = false;
  frames = 0; // 작업자로 보낸 20ms 조각 수
  interrupts = 0; // 멈추기 규칙으로 미티를 멈춘 수
  heard = new Map<string, number>(); // 사람마다 받은 Opus 꾸러미 수 (보고용)

  constructor(private o: CallOpts) {
    this.phone = new RtPhone({
      url: o.url,
      ticket: o.ticket,
      audio: true,
      // 미티 소리가 나가기 시작하고 끝나는 때를 멈추기 규칙에 알린다
      player: (body, rate) => {
        const c = o.player(body, rate);
        void Promise.resolve(c.first).then(() => this.talkOver.started(Date.now()));
        void c.done.then(() => this.talkOver.stopped());
        return c;
      },
      openSocket: o.openSocket,
      dispatch: (a) => this.onAction(a),
      trace: o.log,
    });
  }

  async start() {
    discordMeetings.set(this.o.meetingId, this.timeline);
    await this.phone.connect();
    this.phone.cmd({ name: "begin", save: false, ...(this.o.hello ? { announce: this.o.hello } : {}) });
    this.clock = frameClock(() => this.sendFrame());
  }

  private sendFrame() {
    const f = this.mixer.tick();
    const now = Date.now();
    this.timeline.mark(now, f.levels);
    // 미티보다 먼저 말하던 사람이 계속 말한다: 폰의 "그만" 버튼과 같은 명령으로 멈춘다 (talkover.ts)
    if (this.talkOver.frame(now, f.levels)) {
      this.o.log?.("talk_over_stop", { levels: Object.fromEntries(f.levels) });
      this.interrupts++;
      this.phone.cmd({ name: "interrupt" });
    }
    this.phone.sendPcm(new Uint8Array(f.pcm.buffer, f.pcm.byteOffset, f.pcm.byteLength));
    this.frames++;
  }

  // Discord에서 온 Opus 꾸러미 하나 (봇 자기 소리는 부르는 쪽에서 이미 뺐다)
  opus(userId: string, name: string, packet: Buffer) {
    let u = this.users.get(userId);
    if (!u) this.users.set(userId, (u = { name, dec: new OpusScript(48000, 2, OpusScript.Application.VOIP), down: new Down48to16() }));
    this.heard.set(name, (this.heard.get(name) ?? 0) + 1);
    let pcm: Buffer;
    try {
      pcm = u.dec.decode(packet);
    } catch {
      return; // 깨진 꾸러미 (암호 풀기 실패 등)는 버린다
    }
    const st = new Int16Array(pcm.buffer, pcm.byteOffset, pcm.byteLength >> 1);
    this.mixer.push(u.name, u.down.push(st));
  }

  // 손든 카드에 답하기 (/미티 말해)
  respond(actionId: string, accept: boolean) {
    this.phone.cmd({ name: "respond", actionId, accept });
  }

  // 사람이 채널을 나갔다
  leave(userId: string) {
    const u = this.users.get(userId);
    if (!u) return;
    this.users.delete(userId);
    this.mixer.forget(u.name);
    u.dec.delete();
  }

  private onAction(a: LiveAction) {
    if (a.src === "agent" && a.ev.type === "checklist" && a.ev.final) {
      this.items = a.ev.items;
      this.sessionId = a.ev.sessionId ?? this.sessionId;
      this.finish(); // 말로 회의를 끝낸 경우 ui ended가 안 올 수 있다 (작업자 session.ts onEnded)
    } else if (a.src === "ui" && a.type === "ended") {
      this.sessionId = a.sessionId ?? this.sessionId;
      this.finish();
    } else if (a.src === "ui" && a.type === "toast") this.o.log?.("toast", a);
    else this.o.onCard?.(a);
  }

  private finish() {
    if (this.isEnded) return;
    this.isEnded = true;
    this.endedR();
    this.o.onEnded?.({ sessionId: this.sessionId, items: this.items });
  }

  // 회의 끝내기: 두뇌가 체크리스트를 내고 정리로 넘긴다. 늦어도 waitMs 뒤에는 닫는다
  async end(waitMs = 30_000) {
    if (!this.isEnded) {
      this.phone.cmd({ name: "end" });
      await Promise.race([this.ended, new Promise((r) => setTimeout(r, waitMs))]);
    }
    // 체크리스트가 조금 늦게 올 수 있다 (작업자는 스트림을 8초 더 연다)
    if (!this.items) await new Promise((r) => setTimeout(r, 1500));
    this.close();
    return { sessionId: this.sessionId, items: this.items };
  }

  close() {
    this.clock?.stop();
    this.clock = null;
    this.phone.close();
    for (const id of [...this.users.keys()]) this.leave(id);
    if (discordMeetings.get(this.o.meetingId) === this.timeline) discordMeetings.delete(this.o.meetingId);
  }

  stats() {
    return { frames: this.frames, dropped: this.mixer.dropped, interrupts: this.interrupts, heard: Object.fromEntries(this.heard) };
  }
}

// 미티 소리를 Readable(48kHz 스테레오 PCM16)로 바꿔 주는 공통 부분. Discord 재생기와 시험용 가짜가 같이 쓴다
export function rawStream(body: ReadableStream<Uint8Array>, up: (b: Uint8Array) => Buffer): { src: Readable; cancel(): void } {
  const src = new Readable({ read() {} });
  const reader = body.getReader();
  let stopped = false;
  void (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done || stopped) break;
        const b = up(value);
        if (b.length) src.push(b);
      }
    } catch {
      /* 끊김: 받은 데까지 */
    }
    if (!stopped) src.push(null);
  })();
  return {
    src,
    cancel() {
      stopped = true;
      reader.cancel().catch(() => {});
      src.destroy();
    },
  };
}
