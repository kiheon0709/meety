// 새 경로 화면 연결: 폰은 실시간 작업자와 WebSocket 하나만. 마이크를 올리고, 화면 이벤트와 미티 소리를 받는다.
// 지휘·두뇌·음성 서버는 서버 안에서 잇는다 (docs/plan/realtime-architecture.md). 화면 reducer와 Transport 꼴은 옛 경로와 같다.
import type { Intensity, RoleKind } from "@/lib/live/contract";
import { playPcm } from "./client";
import { RtPhone } from "./rt-client";
import type { LiveAction, MeetingSetup } from "./state";
import { browserAudio, openMic, RealTransport, type Transport } from "./transport";
import { detachMic, ttsOut } from "@/components/meety/levels";

type Dispatch = (a: LiveAction) => void;
export interface RtTicketRes {
  url: string; // wss://…/rt
  ticket: string;
  role: "host" | "member" | "viewer";
}

// 입장권 받기: Next가 회의 열쇠(그리고 7단계부터 로그인)를 확인하고 서명해 준다. 다시 붙을 땐 resume을 쓰므로 처음 한 번
export async function fetchRtTicket(meetingId: string, token: string | undefined, opts: { viewer?: boolean; me?: string; brain?: string } = {}): Promise<RtTicketRes> {
  const r = await fetch(`${opts.brain ?? ""}/api/live/${encodeURIComponent(meetingId)}/rt-ticket`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { "x-live-token": token } : {}) },
    body: JSON.stringify({ viewer: !!opts.viewer, ...(opts.me ? { me: opts.me } : {}) }),
  });
  if (!r.ok) throw Object.assign(new Error(r.status === 401 ? "회의 열쇠가 안 맞아요" : `입장권을 못 받았어요 (${r.status})`), { status: r.status });
  return (await r.json()) as RtTicketRes;
}

export class RtTransport implements Transport {
  private phone: RtPhone | null = null;
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private ended = false;
  private closeTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private meetingId: string,
    private setup: MeetingSetup | null,
    private dispatch: Dispatch,
    private viewer = false,
    // media: 회의 시작 터치에서 연 마이크와 AudioContext (live-ui/media.ts). 소리도 그 AudioContext로 튼다
    // fallback: 서버에 실시간 작업자가 설정돼 있지 않으면(입장권 503) 옛 경로로 (로컬 개발, 작업자 없는 배포)
    private opts: { brain?: string; feed?: string; token?: string; me?: string; media?: { stream: MediaStream; ctx: AudioContext } | null; fallback?: () => Transport } = {},
  ) {}
  private inner: Transport | null = null; // 옛 경로로 넘어갔으면 그것

  // 받은 화면 이벤트를 넘기면서 회의 끝을 본다: 끝나면 마이크를 끄고, 늦게 오는 체크리스트까지 받은 뒤 닫는다
  private onAction = (a: LiveAction) => {
    this.dispatch(a);
    const over = (a.src === "ui" && a.type === "ended") || (a.src === "agent" && a.ev.type === "checklist" && a.ev.final);
    if (over && !this.ended) {
      this.ended = true;
      this.stopMic();
      this.closeTimer = setTimeout(() => this.phone?.close(), 9000);
    }
  };

  async start() {
    this.dispatch({ src: "ui", type: "conn", part: "voice", status: "connecting" });
    let t: RtTicketRes;
    try {
      t = await fetchRtTicket(this.meetingId, this.opts.token ?? this.setup?.controlToken, { viewer: this.viewer, me: this.opts.me, brain: this.opts.brain });
    } catch (e) {
      if ((e as { status?: number }).status === 503 && this.opts.fallback) {
        this.inner = this.opts.fallback();
        return this.inner.start();
      }
      this.dispatch({ src: "ui", type: "conn", part: "voice", status: "error" });
      this.dispatch({ src: "ui", type: "toast", text: e instanceof Error ? e.message : "입장권을 못 받았어요", tone: "warn" });
      return;
    }
    // 마이크를 올리고 미티 소리를 내는 건 호스트 폰만 (멤버 폰이 붙어도 소리를 가져가지 않게)
    const audio = t.role === "host";
    this.phone = new RtPhone({
      url: t.url,
      ticket: t.ticket,
      audio,
      dispatch: this.onAction,
      // AudioContext(회의 시작 터치로 연 것)로 조각을 바로 튼다. 아직 안 열렸으면 다 받아 <audio>로 (첫 소리는 늦다)
      player: (body, rate) => {
        const out = ttsOut() ?? (this.opts.media?.ctx.state === "running" ? { ctx: this.opts.media.ctx, node: this.opts.media.ctx.destination } : null);
        return out ? playPcm(out, body, rate) : browserAudio.stream!(body, rate);
      },
    });
    try {
      await this.phone.connect();
    } catch {
      return;
    }
    if (!audio) return;
    const m = await openMic(this.dispatch, (b) => this.phone?.sendPcm(b), this.opts.feed, this.opts.media);
    this.ctx = m.ctx;
    this.stream = m.stream;
  }
  begin(opts: { save: boolean; announce?: string }) {
    if (this.inner) return void this.inner.begin?.(opts);
    this.phone?.cmd({ name: "begin", ...opts });
  }
  enroll(name: string | null, replace = false) {
    if (this.inner) return void this.inner.enroll?.(name, replace);
    this.phone?.cmd({ name: "enroll", who: name, replace });
  }
  private stopMic() {
    detachMic();
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    void this.ctx?.close().catch(() => {});
    this.ctx = null;
  }
  stop() {
    if (this.inner) return this.inner.stop();
    this.stopMic();
    if (this.closeTimer) clearTimeout(this.closeTimer);
    this.phone?.close();
  }
  // 화면 반영(respond, intensity 등)은 서버 지휘가 dispatch해서 돌려보낸다 (여기서 또 하면 두 번)
  respond(actionId: string, accept: boolean) {
    if (this.inner) return void this.inner.respond(actionId, accept);
    this.phone?.cmd({ name: "respond", actionId, accept });
  }
  privateTo(actionId: string, to: "person" | "all" | "drop") {
    if (this.inner) return void this.inner.privateTo?.(actionId, to);
    this.phone?.cmd({ name: "privateTo", actionId, to });
  }
  participation(value: number, intensity: Intensity) {
    if (this.inner) return void this.inner.participation?.(value, intensity);
    this.phone?.cmd({ name: "participation", value, intensity });
  }
  roles(roles: Partial<Record<RoleKind, boolean>>, intensity: Intensity) {
    if (this.inner) return void this.inner.roles?.(roles, intensity);
    this.phone?.cmd({ name: "roles", roles, intensity });
  }
  settings(intensity: Intensity, confirmed: boolean) {
    if (this.inner) return void this.inner.settings(intensity, confirmed);
    this.phone?.cmd({ name: "settings", intensity, confirmed });
  }
  nameSpeaker(temp: string, name: string) {
    if (this.inner) return void this.inner.nameSpeaker?.(temp, name);
    this.phone?.cmd({ name: "nameSpeaker", temp, to: name });
  }
  interrupt() {
    if (this.inner) return void this.inner.interrupt();
    this.phone?.cmd({ name: "interrupt" });
  }
  async end() {
    if (this.inner) return this.inner.end();
    this.stopMic();
    this.phone?.cmd({ name: "end" });
  }
}

// 새 경로를 쓸지: 주소 ?rt=1 / ?rt=0이 먼저, 없으면 NEXT_PUBLIC_LIVE_RT. 11/10부터 기본은 새 경로 (끄려면 NEXT_PUBLIC_LIVE_RT=0).
// 근거: docs/plan/realtime-latency.md (폰 왕복 60/100ms에서 받침말 첫 소리가 84/161ms 빠름, 30ms에서 같음), 시험 통과. status/realtime.md
export function rtEnabled(search = typeof location === "undefined" ? "" : location.search): boolean {
  const q = new URLSearchParams(search).get("rt");
  if (q === "1" || q === "0") return q === "1";
  return process.env.NEXT_PUBLIC_LIVE_RT !== "0";
}

// 회의 화면이 실제 연결을 만들 때 (RealTransport 자리에). 새 경로가 기본이고, 서버에 작업자가 없으면(입장권 503) 옛 경로로 넘어간다
export function liveTransport(meetingId: string, setup: MeetingSetup | null, dispatch: Dispatch, viewer = false, opts: { brain?: string; feed?: string; token?: string; me?: string } = {}): Transport {
  const old = () => new RealTransport(meetingId, setup, dispatch, viewer, opts);
  return rtEnabled() ? new RtTransport(meetingId, setup, dispatch, viewer, { ...opts, fallback: old }) : old();
}
