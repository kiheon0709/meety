// 같이 보기(멤버 폰) 화면: 나에게만 온 말은 그 사람 화면에만, 호스트 몫 조작(끝내기, 참여도, 조용히)은 없다.
// 호스트 화면에는 팀원에게 줄 같이 보기 주소. 채점판(table) 카드
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LiveView, type LiveActions } from "@/components/live-ui/LiveView";
import { LiveCard } from "@/components/live-ui/LiveCard";
import { replayState } from "@/components/live-ui/replays";
import { checkCanvas } from "@/components/meety/canvas";

const noop = () => {};
const actions: LiveActions = { respond: noop, hush: noop, unhush: noop, end: noop, participation: noop, roles: noop, seen: noop };
const view = (p: Partial<Parameters<typeof LiveView>[0]>) => renderToStaticMarkup(h(LiveView, { state: replayState("quiet_member")!.state, title: "회의", elapsed: 0, actions, still: true, ...p }));

describe("같이 보기 화면", () => {
  it("멤버 폰: 나에게만 온 말이 뜨고, 나가기만 있다", () => {
    const out = view({ me: "지호", member: true });
    expect(out).toContain("나에게만 보여요");
    expect(out).toContain("같이 보는 중");
    expect(out).toContain("나가기");
    expect(out).not.toContain("끝내기");
    expect(out).not.toContain("참여도");
    expect(out).not.toContain("조용히");
  });
  it("참석자 이름과 다르면 안내 한 줄 (멤버 화면만)", () => {
    const note = "회의 참석자에 '민수' 이름이 없어서 나에게만 오는 말은 이 폰에 오지 않아요.";
    expect(view({ me: "민수", member: true, memberNote: note })).toContain("이 폰에 오지 않아요");
    expect(view({ memberNote: note })).not.toContain("이 폰에 오지 않아요");
  });
  it("다른 멤버 폰에는 그 말이 안 뜬다", () => {
    expect(view({ me: "준영", member: true })).not.toContain("나에게만 보여요");
  });
  it("호스트 화면: 같이 보기 주소를 줄 수 있다. 멤버 화면에는 없다", () => {
    expect(view({ shareHref: "/t/sp/meetings/m/watch" })).toContain("팀원과 같이 보기");
    expect(view({ me: "지호", member: true, shareHref: "/t/sp/meetings/m/watch" })).not.toContain("팀원과 같이 보기");
  });
});

describe("채점판 카드", () => {
  it("기준별 점수와 고른 안", () => {
    const spec = checkCanvas({ kind: "table", title: "어느 안으로", columns: ["비용", "기간"], rows: [{ label: "A안", cells: [3, 2] }, { label: "B안", cells: [2, 3] }], pick: "B안" })!;
    const out = renderToStaticMarkup(h(LiveCard, { spec }));
    expect(out).toContain("어느 안으로");
    expect(out).toContain("비용");
    expect(out).toContain("고른 안");
    expect(out.indexOf("B안")).toBeLessThan(out.indexOf("고른 안"));
  });
});

describe("갈등 구조 11차 꼴 (두뇌 7832913을 본뜬 가짜 이벤트)", () => {
  it("손 든 카드에 두 입장과 이름 뺀 다른 의견, 따로 뜬 카드에 기준표", async () => {
    const { liveView } = await import("@/components/live-ui/view-model");
    const s = replayState("structure_minority")!.state;
    const v = liveView(s);
    expect(v.hands[0].card?.kind).toBe("compare");
    expect((v.shown?.spec as { kind: string }).kind).toBe("table");
    const out = renderToStaticMarkup(h(LiveView, { state: s, title: "회의", elapsed: 0, actions, still: true }));
    expect(out).toContain("다른 의견 (누가 했는지는 빼고)");
    expect(out).toContain("둘 다 미루고 메일 알림부터");
    expect(out).toContain("입구 기준표");
    expect(out).toContain("안 나옴"); // 말에 안 나온 칸("?")
    // 다른 의견은 어느 쪽 이름 칸에도 들어가지 않는다
    const card = renderToStaticMarkup(h(LiveCard, { spec: v.hands[0].card! }));
    const aCol = card.slice(card.indexOf("기헌"), card.indexOf("준영"));
    expect(aCol).not.toContain("둘 다 미루고");
  });
});

describe("임시 화자 (회의 중 받아쓰기)", () => {
  it("화자 N 옆에 누구예요?, 고른 이름이 있으면 그 이름과 처음 이름", async () => {
    const { Transcript } = await import("@/components/live-ui/LiveView");
    const lines = [{ id: "1", text: "붙여넣기 화면은 제가 만들게요", final: true, speaker: "화자 1" }, { id: "2", text: "좋아요", final: true, speaker: "기헌" }] as unknown as Parameters<typeof Transcript>[0]["lines"];
    const before = renderToStaticMarkup(h(Transcript, { lines, onPick: noop }));
    expect(before).toContain("누구예요?");
    expect(before.match(/누구예요\?/g)).toHaveLength(1); // 등록한 사람(기헌)에는 없음
    const after = renderToStaticMarkup(h(Transcript, { lines, names: { "화자 1": "준영" }, onPick: noop }));
    expect(after).toContain("준영");
    expect(after).toContain("바꾸기");
    expect(renderToStaticMarkup(h(Transcript, { lines }))).not.toContain("누구예요?"); // 멤버 화면 등 고를 수 없는 곳
  });
});
