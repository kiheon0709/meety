// 회의 중 화면의 연결 자리. 화면(LiveRoom, LiveView)은 Transport가 무엇인지 모르고 LiveAction만 받는다.
//
// 기본 연결은 rtConnector: 실시간 작업자(RtTransport)로 붙고, 작업자가 없거나 꺼져 있으면 옛 RealTransport로 넘어간다.
import type { MeetingSummary, MeetingPrep } from "@/lib/client-api";
import type { StartMeetingReq, StartMeetingRes, Intensity } from "@/lib/live/contract";
import type { LiveAction, MeetingSetup } from "@/components/live/state";
import { MockTransport, RealTransport, type Transport } from "@/components/live/transport";
import { fetchRtTicket, RtTransport } from "@/components/live/rt-transport";
import { scenarioOf } from "@/components/live/mock";
import type { Media } from "./media";
import { ApiFail, parse } from "@/lib/client-api/http";

export type ConnectArgs = {
  teamId: string;
  meeting: Pick<MeetingSummary, "id" | "title"> & { prep: MeetingPrep };
  dispatch: (a: LiveAction) => void;
  media: Media | null; // 회의 시작 터치 안에서 연 마이크와 AudioContext (iOS). 없으면 연결 쪽이 연다
  feed?: string; // 시험: 마이크 대신 음성 서버의 녹음(/samples/{feed}.wav)을 흘린다 (주소 ?feed=)
};
export type LiveConnector = (a: ConnectArgs) => Promise<Transport>;

// 참여도 → 옛 강도 (두뇌가 아직 강도도 받는다)
export const intensityOf = (participation: number): Intensity => (participation >= 7 ? "high" : participation <= 2 ? "low" : "mid");

// 회의 준비 값(계약 v1 MeetingPrep) → 실시간 시작 요청. meetingId: 회의 준비에서 잡아 둔 v1 회의를 이어받는다(MEETY_STORE=postgres)
export function startReqOf(teamId: string, meeting: ConnectArgs["meeting"]): StartMeetingReq {
  const p = meeting.prep;
  return {
    spaceId: teamId,
    meetingId: meeting.id,
    title: meeting.title,
    agenda: p.agenda,
    intensity: intensityOf(p.participation),
    participants: p.participants,
    ...(p.docIds.length ? { docIds: p.docIds } : {}),
    ...(p.host ? { host: p.host } : {}),
    mode: p.mode,
    participation: p.participation,
    ...(Object.keys(p.roles).length ? { roles: p.roles } : {}),
    ...(p.plannedMinutes ? { plannedMinutes: p.plannedMinutes } : {}),
  };
}

// 지금 있는 연결: /api/live/start → RealTransport(음성 서버 + 두뇌 SSE).
// RealTransport는 마이크를 스스로 다시 연다. 미리 연 마이크는 겹치지 않게 닫는다 (RtTransport는 media를 그대로 쓴다).
async function startMeeting(teamId: string, meeting: ConnectArgs["meeting"], f: typeof fetch): Promise<MeetingSetup & { meetingId: string }> {
  const req = startReqOf(teamId, meeting);
  const r = await f("/api/live/start", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(req) });
  if (!r.ok) {
    // 402(한도), 429(요청 제한)는 다른 화면과 같은 문구. 그 밖은 한 줄로
    const e = await parse(r, "회의", () => {}).catch((x: unknown) => x);
    throw Object.assign(new Error(e instanceof ApiFail && (r.status === 402 || r.status === 429) ? e.message : "미티를 부르지 못했어요. 잠시 뒤 다시 해 주세요."), { status: r.status });
  }
  const { meetingId, controlToken } = (await r.json()) as StartMeetingRes;
  return { ...req, controlToken, meetingId };
}

async function startReal(meetingId: string, setup: MeetingSetup, dispatch: ConnectArgs["dispatch"], media: Media | null, feed?: string): Promise<Transport> {
  media?.stream.getTracks().forEach((t) => t.stop());
  void media?.ctx.close().catch(() => {});
  const t = new RealTransport(meetingId, setup, dispatch, false, feed ? { feed } : {});
  await t.start();
  t.begin?.({ save: true });
  return t;
}

export const realConnector: LiveConnector = async ({ teamId, meeting, dispatch, media, feed }) => {
  const { meetingId, ...setup } = await startMeeting(teamId, meeting, fetch);
  return startReal(meetingId, setup, dispatch, media, feed);
};

// 새 경로: /api/live/start → 작업자 입장권 → 폰은 작업자와 WebSocket 하나 (마이크 올림, 화면 이벤트와 미티 소리 받음).
// 작업자가 설정되지 않았으면(입장권 503) 또는 붙지 못하면(소켓이 ready 전에 닫힘) 옛 RealTransport로 넘어간다.
type RtDeps = {
  fetch: typeof fetch;
  ticket: (meetingId: string, token: string) => Promise<unknown>;
  rt: (meetingId: string, setup: MeetingSetup, dispatch: ConnectArgs["dispatch"], media: Media | null, feed?: string) => Transport;
  real: (meetingId: string, setup: MeetingSetup, dispatch: ConnectArgs["dispatch"], media: Media | null, feed?: string) => Promise<Transport>;
};
export const makeRtConnector =
  (deps: RtDeps): LiveConnector =>
  async ({ teamId, meeting, dispatch, media, feed }) => {
    const { meetingId, ...setup } = await startMeeting(teamId, meeting, deps.fetch);
    try {
      await deps.ticket(meetingId, setup.controlToken!);
    } catch {
      return deps.real(meetingId, setup, dispatch, media, feed);
    }
    // 처음 붙을 때의 실패만 보고 넘어간다. 붙은 뒤 끊김은 RtTransport가 다시 붙는다
    // 소켓이 한 번이라도 붙었나(ready). 붙은 뒤 작업자가 자기 음성 서버 연결 상태(connecting → on)를 다시 보내므로
    // 시작이 끝난 그 순간의 상태로 고르면 붙어 있는데도 옛 경로로 넘어간다 (11/10 npm run demo, 컨테이너 음성 서버에서 매번)
    let up = false;
    let fallingBack = true;
    const watch: ConnectArgs["dispatch"] = (a) => {
      if (a.src === "ui" && a.type === "conn" && a.part === "voice" && a.status === "on") up = true;
      if (fallingBack && a.src === "ui" && a.type === "conn" && a.status === "error") return;
      dispatch(a);
    };
    const t = deps.rt(meetingId, setup, watch, media, feed);
    await t.start();
    fallingBack = false;
    if (!up) {
      t.stop();
      return deps.real(meetingId, setup, dispatch, media, feed);
    }
    t.begin?.({ save: true });
    return t;
  };

const rtPath: LiveConnector = makeRtConnector({
  fetch: (...a) => fetch(...a),
  ticket: (id, token) => fetchRtTicket(id, token),
  rt: (id, setup, dispatch, media, feed) => new RtTransport(id, setup, dispatch, false, { media, ...(feed ? { feed } : {}) }),
  real: startReal,
});

// 기본 연결. 주소에 ?rt=0이면 작업자를 건너뛰고 옛 경로로 (문제를 가를 때. 옛 회의 화면의 rtEnabled와 같은 주소 규칙)
export const rtConnector: LiveConnector = (args) => (forceOld() ? realConnector(args) : rtPath(args));
export const forceOld = (search = typeof location === "undefined" ? "" : location.search) => new URLSearchParams(search).get("rt") === "0";

// 멤버 폰 (같이 보기): 회의를 새로 열지 않고 진행 중인 회의에 member로 붙는다.
// 입장권은 로그인한 팀원 이름(me)으로 받고, 마이크와 미티 소리는 호스트 폰에만 있다 (RtTransport가 role로 가른다).
// 붙지 못하면(입장권 거절, 소켓이 ready 전에 닫힘) 화면이 다시 해 보기를 보이게 까닭을 던진다
type MemberDeps = { rt: (meetingId: string, me: string, dispatch: ConnectArgs["dispatch"]) => Transport };
export const makeMemberConnector =
  (me: string, deps: MemberDeps = { rt: (id, who, d) => new RtTransport(id, null, d, false, { me: who }) }): LiveConnector =>
  async ({ meeting, dispatch }) => {
    let up = false;
    let starting = true;
    const watch: ConnectArgs["dispatch"] = (a) => {
      if (a.src === "ui" && a.type === "conn" && a.part === "voice" && a.status === "on") up = true;
      // 붙는 동안의 입장권 실패 알림("입장권을 못 받았어요 (409)")은 아래 한 줄로 바꾼다
      if (starting && a.src === "ui" && (a.type === "toast" || (a.type === "conn" && a.status === "error"))) return;
      dispatch(a);
    };
    const t = deps.rt(meeting.id, me, watch);
    await t.start();
    starting = false;
    if (!up) {
      t.stop();
      throw Object.assign(new Error("회의에 들어가지 못했어요. 회의가 아직 열려 있는지 확인하고 다시 해 주세요."), { status: 0 });
    }
    return t;
  };

// 목업 대본 재생 (?mock=A|B)
export const mockConnector =
  (key: "A" | "B", speed: number): LiveConnector =>
  async ({ dispatch }) => {
    const t = new MockTransport(scenarioOf(key)!, dispatch, { speed, barge: false });
    void t.start();
    return t;
  };

export const defaultConnector: LiveConnector = rtConnector;
