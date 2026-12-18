// 임시 화자("화자 N")가 회의 기록까지 가는지: 화면 → /utterance tempSpeaker → 두뇌 Utt.tempSpeaker → 회의 뒤 발화 speaker "화자 N" + speakerTemp.
// 역할 판단(speaker)엔 안 들어가야 한다 (조용한 멤버가 참석자 모두에게 사설을 내지 않게)
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { z } from "zod";
import type { ModelRole } from "../../src/lib/live/contract";
import { setLlm, type CallInput, type LlmFn } from "../../src/lib/live/llm";
import { durableState, endMeeting, restoreMeeting, shutdownMeetings, startMeeting, TIMING } from "../../src/lib/live/meeting";
import { CHECKLIST_SYSTEM } from "../../src/lib/live/prompts";
import { createSpace, getSources } from "../../src/lib/service";
import { POST as utterance } from "../../src/app/api/live/[meetingId]/utterance/route";
import { POST as speaker } from "../../src/app/api/live/[meetingId]/speaker/route";
import * as live from "../../src/server/live-store";

const NONE = JSON.stringify({ conflict: { found: false, node_ids: [], fact_ids: [], said: "", against: "" }, agreement: { found: false, title: "", from: null, to: "", utt_ids: [] }, call: { addressed: false, want: "none", question: "" }, resolved: [] });
const fake = (async (role: ModelRole, input: CallInput<z.ZodType>) => {
  const out = input.system[0] === CHECKLIST_SYSTEM ? { items: [] } : input.schema ? input.schema.parse(JSON.parse(NONE)) : "";
  return { text: input.schema ? NONE : "", out, stat: { role, model: "fake", ms: 1, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 } };
}) as LlmFn;
beforeAll(() => {
  setLlm(fake);
  TIMING.agent = false;
  process.env.LIVE_AUTO_PROCESS = "0";
});
afterAll(() => {
  setLlm(null);
  shutdownMeetings();
});

describe("임시 화자 → 회의 기록", () => {
  it("/utterance의 tempSpeaker는 기록에만, 회의 뒤 발화는 '화자 N' + speakerTemp", async () => {
    const m = startMeeting({ spaceId: createSpace("temp-rec").id, title: "임시 화자", agenda: [], intensity: "mid", participants: ["재훈", "기헌"] });
    const post = (b: object) => utterance(new Request(`http://x/api/live/${m.id}/utterance`, { method: "POST", headers: { "content-type": "application/json", "x-live-token": m.controlToken }, body: JSON.stringify(b) }), { params: Promise.resolve({ meetingId: m.id }) });
    await post({ id: 1, t0: 0, t1: 2, text: "프로젝트 단위로 나누면 어떨까요", tempSpeaker: "화자 1" });
    await post({ id: 2, t0: 3, t1: 5, text: "팀 안에서 쪼개 쓰셔도 될 것 같아요", speaker: "재훈" });
    await post({ id: 3, t0: 6, t1: 8, text: "이건 이상한 이름이에요", tempSpeaker: "아무개" }); // 꼴이 다르면 버린다
    expect(m.utts.map((u) => [u.speaker, u.tempSpeaker])).toEqual([[undefined, "화자 1"], ["재훈", undefined], [undefined, undefined]]);
    // 이어받아도 남는다
    const r = restoreMeeting({ spaceId: m.spaceId, title: m.title, agenda: [], intensity: "mid", participants: m.participants }, JSON.parse(JSON.stringify(durableState(m))));
    expect(r.utts[0].tempSpeaker).toBe("화자 1");
    const seen: { speaker: string; speakerTemp?: boolean }[][] = [];
    const store = live.liveStore();
    const orig = store.createMeeting;
    store.createMeeting = (x) => (seen.push(x.utterances as never), orig(x));
    try {
      await endMeeting(r);
    } finally {
      store.createMeeting = orig;
    }
    expect(seen[0].map((u) => [u.speaker, u.speakerTemp])).toEqual([["화자 1", true], ["재훈", undefined], ["?", undefined]]);
    expect(getSources(r.sessionId!).map((x) => x.speaker)).toEqual(["화자 1", "재훈", "?"]);
  });

  it("회의 중 '화자 1은 준영' (/speaker): 앞 마디가 준영 말이 되고(이어받기 기록으로도), 회의 기록엔 임시 표시 없이 준영", async () => {
    const m = startMeeting({ spaceId: createSpace("temp-name").id, title: "이름 붙이기", agenda: [], intensity: "mid", participants: ["준영", "기헌"] });
    const call = (route: typeof utterance, path: string, b: object) => route(new Request(`http://x/api/live/${m.id}/${path}`, { method: "POST", headers: { "content-type": "application/json", "x-live-token": m.controlToken }, body: JSON.stringify(b) }), { params: Promise.resolve({ meetingId: m.id }) });
    await call(utterance, "utterance", { id: 1, t0: 0, t1: 2, text: "입구는 웹을 먼저 하죠", tempSpeaker: "화자 1" });
    await call(utterance, "utterance", { id: 2, t0: 3, t1: 5, text: "근데 봇이 먼저 아닐까요", tempSpeaker: "화자 2" });
    const r = await call(speaker, "speaker", { temp: "화자 1", name: "준영" });
    expect(await r.json()).toMatchObject({ renamed: 1 });
    expect((await call(speaker, "speaker", { temp: "아무개", name: "준영" })).status).toBe(400);
    expect(m.utts.map((u) => [u.speaker, u.tempSpeaker])).toEqual([["준영", undefined], [undefined, "화자 2"]]);
    // 이어받기: 스냅샷 앞 말 + 기록(brain:speaker)으로 같은 결과
    const { toRestoreEvents } = await import("../../services/realtime/takeover");
    const snap = JSON.parse(JSON.stringify(durableState(startMeeting({ spaceId: m.spaceId, title: "빈", agenda: [], intensity: "mid", participants: ["준영"] }))));
    const evs = toRestoreEvents([
      { seq: 1, dir: "in", type: "brain:utterance", body: { id: 1, t0: 0, t1: 2, text: "입구는 웹을 먼저 하죠", tempSpeaker: "화자 1" } },
      { seq: 2, dir: "in", type: "brain:speaker", body: { temp: "화자 1", name: "준영" } },
    ] as never);
    const back = restoreMeeting({ spaceId: m.spaceId, title: "빈", agenda: [], intensity: "mid", participants: ["준영"] }, snap, evs);
    expect(back.utts.map((u) => [u.speaker, u.tempSpeaker])).toEqual([["준영", undefined]]);
    const seen: { speaker: string; speakerTemp?: boolean }[][] = [];
    const store = live.liveStore();
    const orig = store.createMeeting;
    store.createMeeting = (x) => (seen.push(x.utterances as never), orig(x));
    try {
      await endMeeting(m);
    } finally {
      store.createMeeting = orig;
    }
    expect(seen[0].map((u) => [u.speaker, u.speakerTemp])).toEqual([["준영", undefined], ["화자 2", true]]);
  });
});
