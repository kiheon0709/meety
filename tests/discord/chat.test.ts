// 미티 → Discord 글 채팅 (services/discord/chat.ts): 카드, 말로 "채팅에 올려 줘", 찾아서 올려 줘
import { describe, expect, it } from "vitest";
import { ChatRelay } from "../../services/discord/chat";
import { canvasText, chatAsk } from "../../services/discord/text";
import type { AgentEvent } from "../../src/lib/live/contract";

function relay() {
  let t = 1_000_000;
  const posts: string[] = [];
  const r = new ChatRelay((x) => posts.push(x), () => t);
  return { r, posts, wait: (ms: number) => (t += ms) };
}
const speak = (id: string, text: string, kind: "answer" | "research" | "suggest" | "ack" = "answer", evidence: { label: string; loc?: string }[] = []): AgentEvent => ({ type: "speak", actionId: id, kind, text, sentences: [text], evidence });
const show = (id: string, title: string, lines: string[]): AgentEvent => ({ type: "show", actionId: id, canvas: { kind: "text", title, lines } });

describe("말로 채팅에 올려 달라는 말", () => {
  it("알아듣는 말", () => {
    for (const x of ["미티야, 그거 채팅에 올려 줘", "방금 말한 거 글로 남겨 줘", "링크 채팅에 줘", "채팅창에 좀 올려줘", "미티 그거 디코에 올려", "주소 좀 보내 줘", "그거 화면에 띄워 줘"]) expect(chatAsk(x), x).toBe("now");
    expect(chatAsk("미티야, 그거 찾아서 채팅에 올려 줘")).toBe("next");
  });
  it("아닌 말", () => {
    for (const x of ["우리 디코에서 하는 거 알아?", "채팅은 나중에 보자", "글로 쓰는 건 내가 할게", "올려 줘", "발표 자료 정리해 줘", "채팅에 올리지 마"]) expect(chatAsk(x), x).toBeNull();
  });
});

describe("ChatRelay", () => {
  it("카드는 바로 올리고 같은 actionId는 한 번, 그 말(speak)은 다시 안 올린다", () => {
    const { r, posts } = relay();
    r.agent(show("a1", "웹에서 찾음 · 요금", ["월 9천 원이에요.", "출처(웹): 요금표 — https://ex.com"]));
    r.agent(show("a1", "미티가 한 말", ["다른 꼴"]));
    r.agent(speak("a1", "월 9천 원이에요.", "research", [{ label: "웹 · 요금표" }]));
    expect(posts).toHaveLength(1);
    expect(posts[0]).toContain("**웹에서 찾음 · 요금**");
    expect(posts[0]).toContain("https://ex.com");
  });

  it("카드 없는 리서치는 말과 근거를 올린다 (전부터 하던 것)", () => {
    const { r, posts } = relay();
    r.agent(speak("r1", "지난주에 웹 먼저로 정했어요.", "research", [{ label: "11/7 회의 — 입구는 웹" }]));
    expect(posts).toEqual([expect.stringContaining("11/7 회의 — 입구는 웹")]);
  });

  it("보통 대답은 안 올리다가 '채팅에 올려 줘'에 올린다. 두 조각 대답은 한 글로, 20초 안 같은 부탁은 한 번", () => {
    const { r, posts, wait } = relay();
    r.agent(speak("x1", "후보는 세 곳이에요."));
    wait(2000);
    r.agent(speak("x2", "A, B, C예요."));
    expect(posts).toHaveLength(0);
    wait(3000);
    expect(r.heard("미티야 방금 말한 거 채팅에 올려 줘")).toBe(true);
    expect(posts).toEqual(["미티가 한 말: 후보는 세 곳이에요. A, B, C예요."]);
    r.agent(speak("x3", "네, 채팅에 올렸어요.")); // 올려 달라는 말에 대한 대답은 "방금 한 말"이 아니다
    wait(25_000);
    r.heard("미티야 그거 다시 채팅에 올려 줘");
    expect(posts).toEqual(["미티가 한 말: 후보는 세 곳이에요. A, B, C예요.", "미티가 한 말: 후보는 세 곳이에요. A, B, C예요."]);
    wait(5000);
    r.heard("채팅에 올려 줘"); // 20초 안 같은 부탁
    expect(posts).toHaveLength(2);
  });

  it("미티를 안 부른 '채팅에 올려 줘'는 미티가 1분 안에 말했을 때만", () => {
    const { r, posts, wait } = relay();
    r.agent(speak("x1", "그건 금요일이에요."));
    wait(90_000);
    expect(r.heard("그거 채팅에 올려 줘")).toBe(false);
    expect(posts).toHaveLength(0);
    expect(r.heard("미티야 그거 채팅에 올려 줘")).toBe(true);
    expect(posts).toHaveLength(1);
  });

  it("'찾아서 올려 줘': 받침말은 건너뛰고 다음 말이나 카드를 올린다. 1분이 지나면 안 기다린다", () => {
    const { r, posts, wait } = relay();
    r.heard("미티야, 경쟁 서비스 요금 찾아서 채팅에 올려 줘");
    r.agent(speak("f1", "한번 찾아볼게요."));
    expect(posts).toHaveLength(0);
    r.agent(show("w1", "웹에서 찾음 · 경쟁 요금", ["A사는 월 1만 원이에요."]));
    expect(posts).toHaveLength(1);
    r.agent(speak("n1", "다음 이야기 할까요?"));
    expect(posts).toHaveLength(1); // 기다림은 한 번 올리면 끝
    r.heard("미티야 그거 찾아서 채팅에 올려 줘");
    wait(61_000);
    r.agent(speak("n2", "그건 나중에 봐요."));
    expect(posts).toHaveLength(1);
  });

  it("아무 말도 안 했을 때 올려 달라면 다음 말을 기다린다. '올릴게요' 대답은 건너뛴다", () => {
    const { r, posts } = relay();
    expect(r.heard("미티야 채팅에 올려 줘")).toBe(false);
    r.agent(speak("m", "네, 채팅에 올릴게요."));
    r.agent(speak("m2", "올려 드릴게요."));
    expect(posts).toHaveLength(0);
    r.agent(speak("a", "네, 회의 순서는 발표, 질문, 정리예요."));
    expect(posts).toHaveLength(1);
  });

  it("짧은 대답(ack)은 안 다룬다", () => {
    const { r, posts } = relay();
    r.agent(speak("k", "조용히 할게요.", "ack"));
    r.heard("미티야 채팅에 올려 줘");
    expect(posts).toHaveLength(0);
  });
});

describe("카드를 글로", () => {
  it("기준표, 두 입장, 근거. 그림(flow)은 뺀다", () => {
    expect(canvasText({ kind: "table", title: "입구 기준표", columns: ["비용", "속도"], rows: [{ label: "웹 안", cells: ["낮음", "빠름"] }] })).toBe("**입구 기준표**\n기준: 비용, 속도\n- 웹 안: 낮음 · 빠름");
    expect(canvasText({ kind: "compare", title: "두 입장", aLabel: "기헌", bLabel: "준영", rows: [{ label: "입장", a: "웹", b: "봇" }] })).toBe("**두 입장**\n- 입장: 기헌 웹 / 준영 봇");
    expect(canvasText({ kind: "evidence", items: [{ label: "웹 · 요금표", loc: "https://ex.com" }] })).toBe("**근거**\n- 웹 · 요금표 https://ex.com");
    expect(canvasText({ kind: "flow", title: "흐름", mermaid: "graph TD" })).toBeNull();
    expect(canvasText({ kind: "text", title: "빈 카드", lines: [] })).toBeNull();
  });
});
