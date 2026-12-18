// 새 경로의 두뇌 포트: 두뇌(meeting.ts)를 같은 프로세스에서 부른다. 홉이 없다.
// 요청 검사와 두뇌 호출은 화면이 쓰던 /api/live 라우트 함수를 그대로 부른다 (같은 검사, 두 벌로 안 둔다).
// 스트림만 라우트(SSE) 대신 subscribe로 바로 받는다. meeting.ts 안쪽은 건드리지 않는다.
import type { BrainPort, BrainResp, StreamHandlers } from "../../src/components/live/client";
import { getMeeting, statusOf, subscribe } from "../../src/lib/live/meeting";
import * as barge from "../../src/app/api/live/[meetingId]/barge/route";
import * as end from "../../src/app/api/live/[meetingId]/end/route";
import * as gap from "../../src/app/api/live/[meetingId]/gap/route";
import * as partial from "../../src/app/api/live/[meetingId]/partial/route";
import * as respond from "../../src/app/api/live/[meetingId]/respond/route";
import * as settings from "../../src/app/api/live/[meetingId]/settings/route";
import * as speaker from "../../src/app/api/live/[meetingId]/speaker/route";
import * as speech from "../../src/app/api/live/[meetingId]/speech/route";
import * as utterance from "../../src/app/api/live/[meetingId]/utterance/route";

type Route = { POST(req: Request, ctx: { params: Promise<{ meetingId: string }> }): Promise<Response> };
const ROUTES: Record<string, Route> = { barge, end, gap, partial, respond, settings, speaker, speech, utterance };

export function localBrain(meetingId: string, token: string | undefined): BrainPort {
  return {
    async post(path, body): Promise<BrainResp> {
      const r = ROUTES[path];
      if (!r) return { ok: false, status: 404, json: async () => ({ error: "없는 길" }) };
      const req = new Request(`http://local/api/live/${encodeURIComponent(meetingId)}/${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(token ? { "x-live-token": token } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return r.POST(req, { params: Promise.resolve({ meetingId }) });
    },
    open(_query, h: StreamHandlers) {
      const m = getMeeting(meetingId);
      if (!m) {
        queueMicrotask(() => h.error(true));
        return { close() {} };
      }
      // 라우트 stream과 같게: 붙으면 미티가 회의를 연다(subscribe 안), 상태가 ok가 아니면 지금 상태부터
      queueMicrotask(() => h.open());
      const unsub = subscribe(m, (ev) => h.message(JSON.stringify(ev)));
      if (m.health.state !== "ok") queueMicrotask(() => h.message(JSON.stringify(statusOf(m))));
      return { close: unsub };
    },
  };
}

// 작업자가 맡은 회의의 열쇠가 맞나 (입장권의 k). LIVE_INSECURE=1이면 안 본다 (http.ts withMeeting과 같게)
export function localKeyOk(meetingId: string, k: string | undefined): boolean {
  const m = getMeeting(meetingId);
  if (!m) return false;
  return process.env.LIVE_INSECURE === "1" || k === m.controlToken;
}
