// 근거 검사 그림자 시험의 도우미: Anthropic 웹 검색 응답 꼴을 손으로 쓴 가짜 메시지.
// 망에 안 나가고, 실제 응답을 옮기지 않았다. 꼴(블록 종류와 칸 이름)만 SDK 타입(@anthropic-ai/sdk Message)에 맞췄고 글과 주소는 이 시험에서 지어낸 것이다.
// 진짜 바꾸는 함수(src/lib/ai/anthropic.ts webResultOf)에 넣어, 두뇌가 받는 결과와 그림자만 보는 인용 글을 본다.
import type Anthropic from "@anthropic-ai/sdk";

export interface FakeWebPage {
  title: string;
  url: string;
}
export interface FakeCitation {
  url: string;
  title?: string | null;
  text: string; // cited_text
}
export interface FakeWebAnswer {
  pages: FakeWebPage[]; // 검색 도구가 돌려준 결과 (차례대로)
  lead?: string; // 검색 앞의 말 ("찾아볼게요")
  say: { text: string; cites?: FakeCitation[] }[]; // 검색 뒤의 답 글 블록들과 그 인용
  error?: string; // 검색 도구 오류 코드 (주면 결과 대신 오류)
  searches?: number;
}

type Msg = Pick<Anthropic.Message, "content" | "usage">;

export function fakeWebMessage(a: FakeWebAnswer): Msg {
  const caller = { type: "direct" };
  const content: unknown[] = [
    ...(a.lead ? [{ type: "text", text: a.lead, citations: null }] : []),
    { type: "server_tool_use", id: "srvtoolu_fake1", name: "web_search", input: { query: "q" }, caller },
    {
      type: "web_search_tool_result",
      tool_use_id: "srvtoolu_fake1",
      caller,
      content: a.error ? { type: "web_search_tool_result_error", error_code: a.error } : a.pages.map((p) => ({ type: "web_search_result", title: p.title, url: p.url, encrypted_content: "ZmFrZQ==", page_age: null })),
    },
    ...a.say.map((b) => ({
      type: "text",
      text: b.text,
      citations: b.cites?.length ? b.cites.map((c) => ({ type: "web_search_result_location", url: c.url, title: c.title === undefined ? (a.pages.find((p) => p.url === c.url)?.title ?? null) : c.title, cited_text: c.text, encrypted_index: "ZmFrZQ==" })) : null,
    })),
  ];
  return {
    content: content as Anthropic.Message["content"],
    usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, server_tool_use: { web_search_requests: a.searches ?? 1 } } as unknown as Anthropic.Message["usage"],
  };
}
