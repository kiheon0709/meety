// 회의 하나 = 세션 하나. 폰 여러 대(호스트, 멤버, 보기 전용)가 붙고, 지휘(LiveClient)는 하나다.
// 지휘가 화면에 낼 것(dispatch)은 순번을 붙여 모든 폰에 뿌리고, 다시 붙은 폰에는 놓친 것부터 다시 보낸다.
import { LiveClient, type BrainPort, type ClientDeps, type VoiceSocket } from "../../src/components/live/client";
import type { LiveAction } from "../../src/components/live/state";
import { PhoneAudio, type PhoneAudioOpts } from "./phone-audio";
import { allowed, type PhoneCmd, type PhoneMsg, type Role, type ServerMsg } from "./protocol";
import type { StoredEvent } from "./store";

export interface Phone {
  role: Role;
  me?: string;
  audio: boolean; // 이 폰이 미티 소리를 낸다 (호스트 폰 기본)
  send(m: ServerMsg): void;
  sendBin(b: Uint8Array): void;
  close(code?: number, why?: string): void;
}

export interface SessionOpts {
  meetingId: string;
  brain: BrainPort;
  voiceUrl: string; // 음성 서버 내부 주소 ws://127.0.0.1:8804/ws
  voiceToken?: string; // VOICE_INTERNAL_TOKEN
  participants?: string[];
  speakers?: Record<string, { model: string; embedding: number[] }>; // 그 팀 목소리 지문 (모델이 다른 것은 음성 서버가 다시 등록하라고 알린다)
  team?: string; // 지문의 팀 (음성 서버 /internal/forget이 그 팀 연결의 지문만 지운다)
  voice?: string; // 팀이 고른 미티 목소리 (음성 서버 start.voice)
  onPrint?: (name: string, embedding: number[], model: string) => void; // 새로 등록한 지문과 화자 모델 (저장은 밖에서, voice_prints.model)
  client?: Partial<Pick<ClientDeps, "quietMs" | "quietMaxMs" | "minLeadMs" | "fetch" | "openVoice">>;
  audio?: PhoneAudioOpts;
  trace?: (kind: string, data?: unknown) => void;
  idleMs?: number; // 폰이 하나도 없을 때 이만큼 기다렸다 닫는다 (기본 5분)
  logMax?: number; // 다시 보내려고 들고 있는 이벤트 수 (기본 5000)
  endGraceMs?: number; // 회의가 끝난 뒤 닫기까지 (기본 10초)
  initialSeq?: number; // 이어받은 회의: 저장된 마지막 순번 다음부터 센다 (폰의 lastSeq와 맞게)
  begun?: { save: boolean }; // 이어받은 회의가 이미 시작돼 있었다 (cmd:begin 기록): 지휘가 말을 두뇌로 넘기게 다시 begin
  voiceAt?: { id: number; t: number }; // 이어받은 회의의 마지막 말 번호와 음성 시계 (기록에서)
  record?: (e: StoredEvent) => void; // 들어온 명령, 나간 이벤트를 저장소로 (store.ts EventWriter)
  onClose?: () => void;
}

export class RtSession {
  readonly client: LiveClient;
  readonly audio: PhoneAudio;
  private phones = new Set<Phone>();
  private log: { seq: number; a: LiveAction }[] = [];
  private seq = 0;
  private idle: ReturnType<typeof setTimeout> | null = null;
  private started: Promise<void> | null = null;
  private endTimer: ReturnType<typeof setTimeout> | null = null;
  closed = false;
  ended = false; // 회의가 끝났다 (화면에 ended를 냈다)
  pcmBytes = 0; // 받아쓰기로 넘긴 마이크 소리 (회의 시간, 받아쓰기 사용량)

  constructor(private o: SessionOpts) {
    this.seq = o.initialSeq ?? 0;
    this.audio = new PhoneAudio(
      {
        json: (m) => this.audioPhone()?.send(m),
        bin: (b) => this.audioPhone()?.sendBin(b),
        hasAudio: () => !!this.audioPhone(),
      },
      { ...o.audio, trace: o.trace },
    );
    const url = o.voiceToken ? `${o.voiceUrl}${o.voiceUrl.includes("?") ? "&" : "?"}token=${encodeURIComponent(o.voiceToken)}` : o.voiceUrl;
    // 두뇌로 넣은 것도 기록한다 (이어받을 때 스냅샷 뒤 말을 다시 넣는다: restoreMeeting)
    const brain = o.record
      ? { open: o.brain.open.bind(o.brain), post: (path: string, body?: unknown) => (o.record!({ seq: ++this.seq, dir: "in", type: `brain:${path}`, body: body ?? null }), o.brain.post(path, body)) }
      : o.brain;
    this.client = new LiveClient({
      meetingId: o.meetingId,
      brain: "",
      brainPort: brain,
      voiceUrl: url,
      voiceHeaders: o.voiceToken ? { "x-voice-token": o.voiceToken } : undefined,
      voiceSession: o.meetingId,
      voiceSpeakers: o.speakers,
      voiceTeam: o.team,
      voiceName: o.voice,
      participants: o.participants,
      dispatch: (a) => this.emit(a),
      audio: this.audio,
      trace: o.trace,
      // 두뇌가 말로 회의를 끝냄("오늘은 여기까지" → checklist final): 폰은 결과 화면으로 넘어가 ui ended가 안 온다.
      // 여기서 끝난 회의로 세우지 않으면 받아쓰기 연결이 폰 없는 5분(idleMs) 더 남고 기록에도 안 끝난 회의로 남았다 (11/10 5번 데모)
      onEnded: () => {
        this.o.trace?.("ended_by_brain");
        this.finish();
      },
      // 부름 대답 앞 조용함 기다림 (기본 300ms 그대로). 품질과 맞바꾸는 값이라 스위치로만: docs/plan/latency-500-2026-11-13.md
      ...(process.env.RT_REPLY_QUIET_MS ? { replyQuietMs: Number(process.env.RT_REPLY_QUIET_MS) } : {}),
      // 받침말 미리: 두뇌(TIMING.earlyAck)와 같은 스위치 하나
      ...(process.env.MEETY_EARLY_ACK === "1" ? { earlyAck: true } : {}),
      // 대답 앞 목소리 연결 뜨겁게 두기 (11/14): 받침말·생각 소리를 낼 때 음성 서버 /tts/hot
      ...(Number(process.env.RT_TTS_HOT_MS) > 0 ? { ttsHotMs: Number(process.env.RT_TTS_HOT_MS) } : {}),
      // 받침말과 대답 사이 조용함 잇기 (11/14): 받침말이 끝나고 이만큼 지나도 대답이 없으면 생각 소리
      ...(process.env.RT_BRIDGE_MS !== undefined && process.env.RT_BRIDGE_MS !== "" ? { bridgeMs: Number(process.env.RT_BRIDGE_MS) } : {}),
      // 말하는 동안 첫 줄 초안: 두뇌(TIMING.draft)와 같은 스위치 하나 (부르는 말 partial을 자주 넘긴다)
      ...(process.env.MEETY_DRAFT === "1" ? { draftPartials: true } : {}),
      ...o.client,
      openVoice: o.client?.openVoice ?? ((u: string) => new WebSocket(u) as unknown as VoiceSocket),
    });
  }

  // 소리는 마지막에 붙은 "소리 내는" 폰 하나로만
  private audioPhone(): Phone | undefined {
    let p: Phone | undefined;
    for (const x of this.phones) if (x.audio) p = x;
    return p;
  }

  // 두뇌 스트림과 음성 서버를 한 번만 연다
  start(): Promise<void> {
    this.started ??= (async () => {
      this.client.connectStream();
      if (this.o.voiceAt) this.client.resumeVoiceAt(this.o.voiceAt.id, this.o.voiceAt.t);
      await this.client.connectVoice();
      // 다른 작업자가 하던 회의: 폰이 begin을 다시 보내지 않으니 여기서 (여는 말 없이). 안 하면 받아쓴 말이 두뇌로 안 간다 (11/10 Docker 작업자 둘에서 찾음)
      if (this.o.begun) this.client.begin({ save: this.o.begun.save });
    })();
    return this.started;
  }

  // resume: 이 폰이 다시 붙을 때 쓸 열쇠 (폰마다 따로, 역할이 묶여 있다)
  // 지금까지 쓴 순번 (스냅샷을 이 순번과 같이 둔다)
  currentSeq(): number {
    return this.seq;
  }

  // 메모리에 든 가장 오래된 순번 (그보다 앞은 저장소에서 꺼내 backlog로 준다)
  oldestSeq(): number {
    return this.log[0]?.seq ?? this.seq + 1;
  }

  // backlog: 이 작업자 메모리에 없는 앞 이벤트 (다른 작업자가 낸 것, 오래돼 밀려난 것). 순번 차례로
  attach(p: Phone, resume: string, lastSeq?: number, backlog: { seq: number; a: LiveAction }[] = []) {
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    this.phones.add(p);
    p.send({ type: "ready", meetingId: this.o.meetingId, role: p.role, resume, seq: this.seq });
    if (lastSeq !== undefined) {
      const head = this.oldestSeq();
      for (const e of backlog) if (e.seq > lastSeq && e.seq < head && this.visible(p, e.a)) p.send({ type: "ev", seq: e.seq, a: e.a });
      for (const e of this.log) if (e.seq > lastSeq && this.visible(p, e.a)) p.send({ type: "ev", seq: e.seq, a: e.a });
    }
    this.o.trace?.("phone_attach", { role: p.role, me: p.me, phones: this.phones.size });
  }

  phoneCount(): number {
    return this.phones.size;
  }

  detach(p: Phone) {
    if (!this.phones.delete(p)) return;
    this.o.trace?.("phone_detach", { role: p.role, phones: this.phones.size });
    if (!this.phones.size && !this.closed) this.idle = setTimeout(() => this.close(), this.o.idleMs ?? 300_000);
  }

  // 마이크 소리: 호스트 폰만 (멤버, 보기 전용 폰 소리는 버린다)
  pcm(p: Phone, b: Uint8Array) {
    if (p.role !== "host") return;
    this.pcmBytes += b.byteLength;
    this.client.sendPcm(b);
  }

  text(p: Phone, m: PhoneMsg) {
    if (m.type === "play") return this.audio.onPlay(m.clip, m.state, m.gaps, m.gapMs);
    if (m.type !== "cmd") return;
    if (!allowed(p.role, m.name)) return p.send({ type: "error", code: "bad", message: "이 기기에서는 할 수 없어요" });
    this.o.record?.({ seq: ++this.seq, dir: "in", type: `cmd:${m.name}`, body: { ...m, role: p.role, me: p.me } });
    this.cmd(m);
  }

  private cmd(c: PhoneCmd) {
    const k = this.client;
    switch (c.name) {
      case "enroll":
        return k.enroll(c.who, !!c.replace);
      case "begin":
        return k.begin({ save: !!c.save, announce: c.announce });
      case "respond":
        return k.respond(c.actionId, !!c.accept);
      case "privateTo":
        return k.privateTo(c.actionId, c.to);
      case "participation":
        return k.participation(c.value, c.intensity);
      case "roles":
        return k.roles(c.roles, c.intensity);
      case "settings":
        return k.settings(c.intensity, !!c.confirmed);
      case "interrupt":
        return k.interrupt();
      case "nameSpeaker":
        return k.nameSpeaker(String(c.temp), String(c.to));
      case "end":
        return void k.end();
    }
  }

  // 사설은 받는 사람 폰에만: to "host"면 호스트 폰, 아니면 me가 같은 폰 (security.md ⑪, 가짜 두뇌와 같은 규칙)
  private visible(p: Phone, a: LiveAction) {
    if (a.src !== "agent" || a.ev.type !== "private") return true;
    return a.ev.to === "host" ? p.role === "host" : p.me === a.ev.to;
  }

  emit(a: LiveAction) {
    // 등록 결과의 지문은 저장하는 쪽으로만 보내고 폰에는 안 보낸다
    if (a.src === "voice" && a.ev.type === "enrolled" && "embedding" in a.ev) {
      const { embedding, ...ev } = a.ev as typeof a.ev & { embedding: number[]; model?: string };
      this.o.onPrint?.(ev.name, embedding, ev.model ?? "resemblyzer");
      a = { src: "voice", ev };
    }
    const seq = ++this.seq;
    this.log.push({ seq, a });
    this.o.record?.({ seq, dir: "out", type: a.src === "ui" ? `ui:${a.type}` : `${a.src}:${a.ev.type}`, body: a });
    if (this.log.length > (this.o.logMax ?? 5000)) this.log.shift();
    for (const p of this.phones) if (this.visible(p, a)) p.send({ type: "ev", seq, a });
    // 회의가 끝나면 늦게 오는 체크리스트(LiveClient는 스트림을 8초 더 연다)까지 보낸 뒤 닫는다
    if (a.src === "ui" && a.type === "ended") this.finish();
  }

  private finish() {
    this.ended = true;
    if (!this.endTimer && !this.closed) this.endTimer = setTimeout(() => this.close(), this.o.endGraceMs ?? 10_000);
  }

  // 작업자가 내려감: 폰에 옮기라고 알리고(같은 resume으로 다른 작업자에 붙는다) 닫는다. 회의 끝이 아니다
  drain() {
    for (const p of this.phones) p.send({ type: "move" });
    this.close(1012);
  }

  close(code = 1000) {
    if (this.closed) return;
    this.closed = true;
    if (this.idle) clearTimeout(this.idle);
    if (this.endTimer) clearTimeout(this.endTimer);
    this.client.close();
    for (const p of this.phones) p.close(code, code === 1000 ? "회의가 끝났어요" : "작업자를 옮겨요");
    this.phones.clear();
    this.o.onClose?.();
  }
}
