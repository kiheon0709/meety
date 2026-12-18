// 회의 자리: 이 회의가 어디서 열렸나 (미티 웹 화면 / Discord 음성 채널). 회의 시작 때 StartMeetingReq.venue로 받고
// 두뇌 고정 층(context.ts "## 이 회의")에 한 단락으로 넣는다. 대답 지시문(prompts.ts)은 그대로 두고, 회의마다 다른 이 값이 그 위에 덮인다.
// 11/14 기헌 Discord 시험: "미티가 지금 디코 안에서 대화하고 있다는 걸 인지를 못 하는 것 같다", "미티 지금 디코 채팅은 못 쳐?"
import type { MeetingVenue } from "./contract";

// 사람이 지은 이름(서버, 채널)은 한 줄, 짧게. 지시문처럼 읽히지 않게 따옴표 안에만 둔다
const name = (s: string) => s.replace(/[\r\n'‘’"“”]/g, " ").replace(/\s+/g, " ").trim().slice(0, 40) || "이름 없음";

export function venueText(v?: MeetingVenue): string {
  if (v?.kind === "discord") {
    return [
      `자리: Discord 음성 채널 ‘${name(v.channel)}’(서버 ‘${name(v.guild)}’)에서 회의 중이다. 미티도 그 채널에 들어와 소리로 듣고 말한다. 참석자는 Discord 이름으로 보인다.`,
      `- 미티 화면(카드, 버튼)은 없다. 찾은 자료의 출처, 표, 정리는 이 채널의 글 채팅에 올라간다. "화면에 띄워 줘"라고 하면 화면은 없으니 채팅에 올리겠다고 답한다. "채팅에 올려 줘", "글로 남겨 줘"라고 하면 방금 한 말이나 찾은 것을 채팅에 올린다(올렸다고 짧게 답한다).`,
      `- 길게 말해야 하는 것(목록, 주소, 숫자 여러 개)은 소리로 한 문장만 하고 나머지는 채팅에 올린다고 말한다. 주소(URL)는 소리로 읽지 않는다.`,
      `- 채팅에서 @Meety로 물으면 미티가 글로 답한다. 사람들은 \`/미티 나가\`로 미티를 내보내 회의를 끝낼 수 있다. 끝나면 요약과 미티 웹 주소가 이 채팅에 올라간다.`,
    ].join("\n");
  }
  return `자리: 미티 웹 화면(폰·노트북 브라우저)으로 연 회의다. 화면이 있다: 찾은 자료, 근거, 표는 화면 카드로 보여 준다.`;
}

// 길게 말할 것을 소리 한 문장 + 채팅으로 나누기 (Discord 자리에서만, speak.ts deliver가 부른다).
// 소리는 첫 문장과 "나머지는 채팅에 올렸어요.", 채팅(화면 카드 show → Discord 봇이 글로 올림)엔 전부
export const CHAT_REST = "나머지는 채팅에 올렸어요.";
const CHAT_KINDS = new Set(["answer", "research", "suggest", "feedback", "structure"]);
export function chatOverflow(kind: string, sentences: string[]): { say: string[]; all: string[] } | null {
  if (!CHAT_KINDS.has(kind) || sentences.length < 2) return null;
  const all = sentences.join(" ");
  const nums = all.match(/\d[\d,.]*/g)?.length ?? 0;
  const long = sentences.length >= 3 || /https?:\/\/|www\./i.test(all) || nums >= 3 || all.length > 110;
  return long ? { say: [sentences[0], CHAT_REST], all: sentences } : null;
}
