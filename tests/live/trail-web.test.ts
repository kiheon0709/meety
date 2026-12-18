// 사건 기록: 부름(call)으로 웹이나 노션을 찾는 것은 대답 길이라 리서치 역할의 판정으로 적지 않는다 (web.ts webHold, lookup.ts lookupHold).
// 리서치와 먼저 꺼내기의 찾아보기에서 온 찾기만 research 판정(과 search_start 단계)으로 남는다.
// web.ts의 `via !== "call"`과 lookup.ts의 `via === "research"`를 다른 식으로 바꾸면(늘 참, 늘 거짓, 같음과 다름 뒤집기) 이 시험 가운데 하나가 깨져야 한다.
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { TRAIL, trailOf } from "../../src/lib/live/trail";
import { shutdownMeetings, startMeeting } from "../../src/lib/live/meeting";
import { setLlm } from "../../src/lib/live/llm";
import { WEB, webResearch, type WebVia } from "../../src/lib/live/brain/web";
import { lookupAnswer, startLookup, type LookupVia } from "../../src/lib/live/brain/lookup";
import { setTeamLookups, type LookupSource } from "../../src/lib/live/team-lookup";
import type { Meeting } from "../../src/lib/live/brain/state";
import type { Utt } from "../../src/lib/live/context";
import { installModel, setupTeam, type Setup } from "./same-output/harness";

vi.mock("../../src/server/live-store", async (orig) => {
  const real = await orig<typeof import("../../src/server/live-store")>();
  const fake = {
    createMeeting: async (m: { meetingId: string }) => ({ id: `se_${m.meetingId}` }),
    saveLiveRecord: async () => {},
    process: async () => undefined,
    getTopics: async () => null,
    setTopics: async () => {},
    endEmpty: async () => {},
  };
  return { ...real, liveStore: () => fake };
});

let setup: Setup;
beforeAll(async () => {
  setup = await setupTeam();
});
const was = { on: TRAIL.on, web: WEB.on };
afterEach(() => {
  TRAIL.on = was.on;
  WEB.on = was.web;
  setTeamLookups(setup.spaceId, []);
  shutdownMeetings();
  setLlm(null);
});

function meetingOf(): { m: Meeting; u: Utt } {
  installModel({}); // 가짜 모델 (바깥으로 안 나간다)
  const m = startMeeting({ spaceId: setup.spaceId, title: "찾기 기록", agenda: [], intensity: "mid", participation: 5, participants: ["기헌", "준영", "태은"] });
  const u: Utt = { id: 3, t0: 0, t1: 2, text: "다른 학교 부스 하루 매출은 얼마였지?", speaker: "준영", receivedAt: Date.now() };
  m.utts.push(u);
  return { m, u };
}
const research = (m: Meeting) => trailOf(m).events.filter((e) => e.body.role === "research").map((e) => ({ kind: e.kind, ...e.body }));

describe("웹 찾기 (web.ts webHold와 search_start)", () => {
  const off: Array<[WebVia, string | null]> = [
    ["call", null],
    ["research", "web"],
    ["lookup", "plan_web"],
  ];
  for (const [via, want] of off) {
    it(`웹이 꺼져 있을 때 via ${via}: ${want ? `research no_source (via ${want})` : "리서치 판정을 안 적는다"}`, async () => {
      TRAIL.on = true;
      WEB.on = false;
      const { m, u } = meetingOf();
      await webResearch(m, u, "부스 하루 매출", via);
      const got = research(m);
      if (!want) expect(got).toEqual([]);
      else expect(got).toEqual([expect.objectContaining({ kind: "verdict", verdict: "hold", code: "no_source", by: "web_off", via: want, uttId: 3 })]);
    });
  }

  it("웹이 켜져 있을 때 부름(call)으로 찾으면 search_start 단계도, 못 찾은 판정도 안 적는다", async () => {
    TRAIL.on = true;
    WEB.on = true;
    const { m, u } = meetingOf();
    await webResearch(m, u, "부스 하루 매출 평균", "call");
    expect(m.webLog.length).toBe(1); // 실제로 찾기를 돌렸다
    expect(research(m)).toEqual([]);
  });

  it("같은 길을 리서치로 돌리면 search_start 단계와 no_source가 남는다 (위 시험의 짝)", async () => {
    TRAIL.on = true;
    WEB.on = true;
    const { m, u } = meetingOf();
    await webResearch(m, u, "부스 하루 매출 평균", "research");
    expect(research(m)).toEqual([
      expect.objectContaining({ kind: "step", step: "search_start", via: "web", uttId: 3 }),
      expect.objectContaining({ kind: "verdict", verdict: "hold", code: "no_source", via: "web", uttId: 3 }),
    ]);
  });
});

describe("노션 찾기 (lookup.ts lookupHold와 search_start)", () => {
  const empty: LookupSource = { id: "notion", name: "노션", search: async () => ({ found: [], calls: 1, ms: 1 }) };
  const cases: Array<[LookupVia, boolean]> = [
    ["call", false],
    ["research", true],
  ];
  for (const [via, writes] of cases) {
    it(`찾은 페이지가 없을 때 via ${via}: ${writes ? "research no_source (via notion)" : "리서치 판정을 안 적는다"}`, async () => {
      TRAIL.on = true;
      const { m, u } = meetingOf();
      await lookupAnswer(m, u, "부스 하루 매출", via, empty);
      const got = research(m);
      if (!writes) expect(got).toEqual([]);
      else expect(got).toEqual([expect.objectContaining({ kind: "verdict", verdict: "hold", code: "no_source", by: "notion_no_page", via: "notion", uttId: 3 })]);
    });

    it(`startLookup via ${via}: search_start 단계를 ${writes ? "적는다" : "안 적는다"}`, async () => {
      TRAIL.on = true;
      const { m, u } = meetingOf();
      setTeamLookups(setup.spaceId, [empty]);
      expect(startLookup(m, u, "부스 하루 매출", via)).toBe(true);
      const steps = research(m).filter((e) => e.kind === "step");
      if (!writes) expect(steps).toEqual([]);
      else expect(steps).toEqual([expect.objectContaining({ step: "search_start", via: "notion", uttId: 3 })]);
    });
  }
});
