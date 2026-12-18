// 새 경로(실시간 작업자)의 폰 쪽: WebSocket 하나로 마이크를 올리고, 화면 이벤트와 미티 소리를 받는다.
// 지휘(말 줄, 조용함 기다리기, 에코, 끊김)는 서버의 LiveClient가 한다. 여기는 받은 것을 화면 reducer와 스피커로 넘길 뿐이다.
// 브라우저(rt-transport.ts)와 노드 시험이 같은 코드를 쓴다. 소켓과 재생기만 밖에서 넣는다.
// 형식: services/realtime/protocol.ts (화면 코드가 서버 폴더를 import하지 않게 여기 필요한 것만 다시 적는다)
import type { Clip, VoiceSocket } from "./client";
import type { LiveAction } from "./state";

type Cmd = { name: string; [k: string]: unknown };
type ServerMsg =
  | { type: "ready"; meetingId: string; role: string; resume: string; seq: number }
  | { type: "ev"; seq: number; a: LiveAction }
  | { type: "clip"; clip: number; rate: number }
  | { type: "clip_end"; clip: number }
  | { type: "flush"; clip: number }
  | { type: "error"; code: string; message: string }
  | { type: "move" };

export interface RtPhoneDeps {
  url: string; // wss://…/rt
  ticket: string; // Next가 준 입장권 (한 번만 씀. 다시 붙을 때는 resume)
  dispatch: (a: LiveAction) => void;
  audio: boolean; // 이 폰이 미티 소리를 낸다
  // PCM16 조각을 오는 대로 튼다 (브라우저는 playPcm). 소리 안 내는 폰이면 안 부른다
  player?: (body: ReadableStream<Uint8Array>, rate: number) => Clip;
  openSocket?: (url: string) => VoiceSocket;
  trace?: (kind: string, data?: unknown) => void;
  retryMaxMs?: number; // 다시 붙는 간격 최대 (기본 10초)
}

export class RtPhone {
  private ws: VoiceSocket | null = null;
  private resume: string | null = null;
  private lastSeq = 0;
  private alive = true;
  private retry = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private clips = new Map<number, { ctl: ReadableStreamDefaultController<Uint8Array>; clip: Clip | null; closed: boolean }>();
  meetingId: string | null = null;
  role: string | null = null;

  constructor(private d: RtPhoneDeps) {}

  // ready를 받으면 풀린다. 입장권이 틀리면 거절(error)로
  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const ws = this.d.openSocket ? this.d.openSocket(this.d.url) : (new WebSocket(this.d.url) as unknown as VoiceSocket);
      ws.binaryType = "arraybuffer";
      this.ws = ws;
      let ready = false;
      this.conn("connecting");
      ws.onopen = () => {
        const hello = this.resume ? { type: "hello", resume: this.resume, lastSeq: this.lastSeq, audio: this.d.audio } : { type: "hello", ticket: this.d.ticket, audio: this.d.audio };
        ws.send(JSON.stringify(hello));
      };
      ws.onmessage = (m) => {
        if (typeof m.data !== "string") return this.onAudio(m.data as ArrayBuffer);
        let msg: ServerMsg;
        try {
          msg = JSON.parse(m.data);
        } catch {
          return;
        }
        if (msg.type === "ready") {
          ready = true;
          this.resume = msg.resume;
          this.meetingId = msg.meetingId;
          this.role = msg.role;
          if (this.retry > 0) this.d.dispatch({ src: "ui", type: "toast", text: "다시 연결됐어요", tone: "agent" });
          this.retry = 0;
          this.conn("on");
          resolve();
        } else if (msg.type === "error") {
          this.d.trace?.("rt_error", msg);
          // full: 회의 수 한도 (Soniox 동시 연결). 다시 붙어도 안 되니 멈추고 알린다
          if (msg.code === "ticket" || msg.code === "resume" || msg.code === "full") {
            this.alive = false;
            this.conn("error");
            this.d.dispatch({ src: "ui", type: "toast", text: msg.message, tone: "warn" });
            reject(new Error(msg.message));
          }
        } else this.onMsg(msg);
      };
      ws.onerror = () => {};
      ws.onclose = () => {
        if (this.ws !== ws) return;
        this.dropClips();
        if (!this.alive) return;
        if (!ready && !this.resume) {
          this.conn("error");
          return reject(new Error("작업자에 붙지 못했어요"));
        }
        // 끊김(망 바뀜, 작업자 재시작) → 같은 resume으로 다시 붙는다. 그동안 한 말은 안 적힌다
        this.conn("error");
        if (this.retry === 0) this.d.dispatch({ src: "ui", type: "toast", text: "연결이 끊겼어요. 다시 붙는 중이에요", tone: "warn" });
        const wait = Math.min(this.d.retryMaxMs ?? 10_000, 500 * 2 ** this.retry++);
        this.timer = setTimeout(() => this.alive && this.connect().catch(() => {}), wait);
      };
    });
  }

  private conn(status: "connecting" | "on" | "error") {
    // 폰에서 보면 받아쓰기와 두뇌가 모두 이 연결 하나 뒤에 있다
    this.d.dispatch({ src: "ui", type: "conn", part: "voice", status });
    this.d.dispatch({ src: "ui", type: "conn", part: "brain", status });
  }

  private onMsg(m: ServerMsg) {
    if (m.type === "ev") {
      if (m.seq <= this.lastSeq) return; // 다시 받은 것
      this.lastSeq = m.seq;
      this.d.dispatch(m.a);
      return;
    }
    if (m.type === "clip") return this.openClip(m.clip, m.rate);
    if (m.type === "clip_end") {
      const c = this.clips.get(m.clip);
      if (c && !c.closed) {
        c.closed = true;
        c.ctl.close();
      }
      return;
    }
    if (m.type === "flush") return this.stopClip(m.clip);
    if (m.type === "move") this.ws?.close(); // 작업자가 내려감 → onclose에서 다시 붙는다
  }

  private openClip(id: number, rate: number) {
    if (!this.d.audio || !this.d.player) return;
    let ctl!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({ start: (c) => void (ctl = c) });
    const entry = { ctl, clip: null as Clip | null, closed: false };
    this.clips.set(id, entry);
    const clip = this.d.player(body, rate);
    entry.clip = clip;
    void Promise.resolve(clip.first).then(() => this.clips.has(id) && this.send({ type: "play", clip: id, state: "start" }));
    void clip.done.then((ok) => {
      if (ok && this.clips.get(id) === entry) this.send({ type: "play", clip: id, state: "end", ...(clip.stats?.() ?? {}) });
      this.clips.delete(id);
    });
  }

  private onAudio(buf: ArrayBuffer) {
    if (buf.byteLength < 4) return;
    const id = new DataView(buf, 0, 4).getUint32(0, true);
    const c = this.clips.get(id);
    if (!c || c.closed) return;
    c.ctl.enqueue(new Uint8Array(buf, 4));
  }

  private stopClip(id: number) {
    const c = this.clips.get(id);
    if (!c) return;
    this.clips.delete(id);
    if (!c.closed) {
      c.closed = true;
      try {
        c.ctl.close();
      } catch {
        /* 이미 닫힘 */
      }
    }
    c.clip?.stop();
  }

  private dropClips() {
    for (const id of [...this.clips.keys()]) this.stopClip(id);
  }

  private send(m: object) {
    if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(m));
  }

  sendPcm(buf: ArrayBuffer | Uint8Array) {
    if (this.ws?.readyState === 1) this.ws.send(buf);
  }

  cmd(c: Cmd) {
    this.d.trace?.("cmd", c);
    this.send({ type: "cmd", ...c });
  }

  close() {
    this.alive = false;
    if (this.timer) clearTimeout(this.timer);
    this.dropClips();
    this.ws?.close();
  }
}
