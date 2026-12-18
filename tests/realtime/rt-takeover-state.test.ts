// 이어받기에서 돌아와야 하는 회의 중 상태 (역할 점검 11/10): 역할별 켜고 끄기, 든 손.
// 다이얼은 rt-takeover·meeting.test가 본다. 여기는 그 둘이 빠져 있던 것.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { z } from "zod";
import type { ModelRole, StartMeetingReq } from "../../src/lib/live/contract";
import { setLlm, type CallInput, type LlmFn } from "../../src/lib/live/llm";
import { durableState, onRespond, restoreMeeting, shutdownMeetings, startMeeting, subscribe, TIMING, type Meeting, type OutEvent } from "../../src/lib/live/meeting";
import { newCandidate } from "../../src/lib/live/brain/conflict";
import { raise } from "../../src/lib/live/brain/speak";
import { createSpace } from "../../src/lib/service";
import { POST as settings } from "../../src/app/api/live/[meetingId]/settings/route";

const fakeLlm = (async (role: ModelRole, input: CallInput<z.ZodType>) => {
  const out = input.schema ? undefined : "";
  return { text: "", out, stat: { role, model: "fake", ms: 1, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 } };
}) as LlmFn;

const post = (m: Meeting, body: object) =>
  settings(new Request(`http://x/api/live/${m.id}/settings`, { method: "POST", headers: { "content-type": "application/json", "x-live-token": m.controlToken }, body: JSON.stringify(body) }), { params: Promise.resolve({ meetingId: m.id }) });

// 두뇌가 든 손 하나 (모델 없이): 마지막 말에 피드백 질문
function raiseHand(m: Meeting, text: string) {
  const u = { id: m.utts.length + 1, t0: 0, t1: 1, text: "캘린더 연동까지 넣죠", speaker: "기헌", receivedAt: Date.now() };
  m.utts.push(u);
  const c = newCandidate(m, u, "feedback", { sentences: [text], evidence: [{ label: "9/22 의견" }], verified: true });
  raise(m, c);
  return c.actionId;
}

let req: StartMeetingReq;
beforeAll(() => {
  setLlm(fakeLlm);
  TIMING.agent = false;
  process.env.LIVE_AUTO_PROCESS = "0";
  req = { spaceId: createSpace("takeover-state").id, title: "역할", agenda: [], intensity: "mid", participants: ["기헌", "준영", "지호"] };
});
afterAll(() => {
  setLlm(null);
  shutdownMeetings();
});

describe("역할별 켜고 끄기 (POST /settings {roles})", () => {
  it("두뇌에 닿는다: 끈 역할은 꺼지고 강도는 그대로, 끈 역할의 든 손은 거둔다", async () => {
    const m = startMeeting(req);
    const evs: OutEvent[] = [];
    subscribe(m, (e) => evs.push(e));
    const hand = raiseHand(m, "다른 안은 없었나요?");
    const r = await post(m, { intensity: "high", confirmed: true, roles: { feedback: false, nope: true } });
    expect(r.status).toBe(200);
    expect(m.roles.feedback).toBe(false);
    expect(m.rolesOverride).toMatchObject({ feedback: false });
    expect(m.intensity).toBe("mid"); // 역할 바꾸기에 실려 온 강도로 다이얼을 바꾸지 않는다
    expect(evs.find((e) => e.type === "cancel" && e.actionId === hand)).toBeTruthy();
    expect(evs.find((e) => e.type === "settings")).toMatchObject({ roles: { feedback: false } });
    expect((await post(m, { roles: { nope: true } })).status).toBe(400);
  });
});

describe("이어받기: 역할 켜고 끄기와 든 손이 돌아온다", () => {
  it("스냅샷에 든 것", async () => {
    const m = startMeeting(req);
    await post(m, { roles: { research: false } });
    const hand = raiseHand(m, "다른 안은 없었나요?");
    const state = JSON.parse(JSON.stringify(durableState(m)));
    shutdownMeetings();
    const r = restoreMeeting(req, state);
    expect(r.roles.research).toBe(false);
    expect(r.roles.feedback).toBe(m.roles.feedback);
    const evs: OutEvent[] = [];
    subscribe(r, (e) => evs.push(e));
    // 이어받은 뒤 화면에서 그 손을 수락하면 같은 actionId로 말한다 (전엔 404)
    expect(onRespond(r, hand, true)).toBe(true);
    expect(evs.find((e) => e.type === "speak")).toMatchObject({ actionId: hand, kind: "feedback", text: "다른 안은 없었나요?" });
  });

  it("스냅샷 뒤 기록(settings roles, hand_raise, 그 뒤 거둠)도", async () => {
    const m = startMeeting(req);
    const state = JSON.parse(JSON.stringify(durableState(m)));
    shutdownMeetings();
    const r = restoreMeeting(req, state, [
      { dir: "out", type: "settings", body: { type: "settings", intensity: "mid", by: "screen", participation: 5, roles: { structure: false } } },
      { dir: "out", type: "hand_raise", body: { type: "hand_raise", actionId: "h1", kind: "owner_gap", preview: "리허설은 누가 맡을까요?", evidence: [] } },
      { dir: "out", type: "hand_raise", body: { type: "hand_raise", actionId: "h2", kind: "feedback", preview: "다른 안은요?", evidence: [] } },
      { dir: "out", type: "cancel", body: { type: "cancel", actionId: "h2", reason: "dismissed" } },
    ]);
    expect(r.roles.structure).toBe(false);
    expect(onRespond(r, "h2", true)).toBe(false); // 거둔 손은 안 돌아온다
    expect(onRespond(r, "h1", true)).toBe(true);
  });
});
