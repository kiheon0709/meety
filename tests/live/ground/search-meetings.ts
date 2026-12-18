// 근거 검사 그림자 시험의 도우미: 웹과 노션 찾기 자리(web.ts의 web, lookup.ts의 lookup)를 지나는 가짜 모델 회의.
// 출력 같음 대본 여섯과 씨앗 임의 회의의 가짜 모델은 웹 결과(sources)를 내지 않고 노션 연결도 없어서 이 두 자리를 안 지난다.
// 여기 회의는 출력 같음 틀(runScript)을 그대로 쓰고, 모델만 이 파일의 가짜로 바꿔 끼운다. 웹 찾기는 가짜 결과, 노션은 가짜 찾기 함수다 (망에 안 나간다).
// 웹 결과는 손으로 쓴 Anthropic 응답 꼴(ground/web-message.ts)을 진짜 바꾸는 함수(webResultOf)에 넣어 만든다. 그래서 인용 글이 그림자 옆 표로 가는 길도 회의 안에서 지난다.
// T3-ground-1c에서 더한 회의: 먼저 꺼내기의 찾아보기(LOOKUP)가 카드, 소리, 1:1 바로 말하기로 나가는 회의와, 소리로 낸 웹 리서치가 끊겨 다시 말하는 회의.
// 글은 이 시험에서 지어낸 것이다 (대본과 회의 받아쓰기 글을 옮기지 않았다). 가짜 모델의 말이라 통과와 실패의 비율은 품질 숫자가 아니다.
import type { z } from "zod";
import type { ModelRole } from "../../../src/lib/live/contract";
import { setLlm, type CallInput, type LlmFn } from "../../../src/lib/live/llm";
import { ANSWER_SYSTEM, CHECKLIST_SYSTEM, PLAN_SYSTEM, STATE_SYSTEM, SUMMARY_SYSTEM, WATCH_SYSTEM, WEB_SYSTEM } from "../../../src/lib/live/prompts";
import { DECIDE_SYSTEM } from "../../../src/lib/ai/decide";
import { LOOKUP_SYSTEM } from "../../../src/lib/live/brain/lookup";
import { setTeamLookups, type LookupHit, type LookupSource } from "../../../src/lib/live/team-lookup";
import { webResultOf } from "../../../src/lib/ai/anthropic";
import { runScript, type Run, type Script, type Setup } from "../same-output/harness";
import { fakeWebMessage, type FakeCitation } from "./web-message";

// 대본 하나: 회의 대본(말과 쉼)과 찾기 길마다 가짜 답
export interface SearchScript {
  name: string;
  participation: number;
  research: string; // 기록·자료 리서치 답 (ANSWER_SYSTEM, route research). "웹: ..." 줄이면 웹으로, NONE이면 노션으로
  web?: { say: string; sources: { title: string; url: string }[]; cites?: FakeCitation[] }; // 웹 찾기 답과 찾은 곳, 답에 붙은 인용
  notion?: { found: LookupHit[]; say: string }; // 노션 찾기 결과와 답 쓰기 답
  participants?: string[]; // 없으면 세 사람. 한 사람이면 1:1
  agent?: boolean; // 먼저 꺼내기를 켠다
  plan?: { when: string; text: string }; // 먼저 꺼내기 판단 답 (그 판단에 보낸 글에 when이 있을 때만, 아니면 NONE)
  lookup?: string; // 먼저 꺼내기의 찾아보기(web.ts lookup) 답
  steps: Script["steps"];
}

export interface CallRec {
  role: string;
  route?: string;
  system: string[];
  user: string;
}

const stat = (role: ModelRole) => ({ role, model: "fake", ms: 1, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 });

// 가짜 모델: 지시문(system 첫 칸)으로 어느 호출인지 가른다. 보낸 글은 calls에 받아 적는다 (스위치 끔과 그림자의 보낸 글을 견주려고)
function fakeOf(s: SearchScript, calls: CallRec[]): LlmFn {
  return (async (role: ModelRole, input: CallInput<z.ZodType>) => {
    calls.push({ role, ...(input.route ? { route: input.route } : {}), system: [...input.system], user: input.user });
    const sys = input.system[0];
    let text = "NONE";
    let out: unknown;
    let web: { searches: number; sources: { title: string; url: string }[] } | undefined;
    if (sys === WATCH_SYSTEM) {
      text = JSON.stringify({
        conflict: { found: false, node_ids: [], fact_ids: [], said: "", against: "" },
        agreement: { found: false, title: "", from: null, to: "", utt_ids: [] },
        call: { addressed: false, want: "none", question: "" },
        resolved: [],
        roles: [],
      });
      input.onText?.(text);
    } else if (sys === DECIDE_SYSTEM) text = "watch";
    else if (sys === ANSWER_SYSTEM) {
      text = input.route === "research" ? s.research : input.user.includes(LOOKUP_ASK) ? (s.lookup ?? "NONE") : "기록에는 그렇게 되어 있어요.\n근거:";
      input.onText?.(text);
    } else if (sys === WEB_SYSTEM) {
      text = s.web?.say ?? "NONE";
      // 진짜 바꾸는 함수에 손으로 쓴 응답 꼴을 넣는다 (인용 글은 그림자일 때만 옆 표로 간다)
      web = webResultOf(fakeWebMessage({ pages: s.web?.sources ?? [], say: [{ text, cites: s.web?.cites }] }));
    } else if (sys === PLAN_SYSTEM) text = s.plan && input.user.includes(s.plan.when) ? s.plan.text : "NONE";
    else if (sys === LOOKUP_SYSTEM) text = s.notion?.say ?? "NONE";
    else if (sys === CHECKLIST_SYSTEM) out = { items: [{ n: 1, agenda: "x", expected: "x", status: "open", note: "아직", utt_ids: [1] }] };
    else if (sys === STATE_SYSTEM) text = JSON.stringify({ topic: "부스 준비", decided: [], open: [], todos: [] });
    else if (sys === SUMMARY_SYSTEM) text = "부스 준비를 이야기했다.";
    if (out === undefined) out = input.schema ? input.schema.parse(JSON.parse(text)) : text;
    return { text, out, stat: stat(role), ...(web && input.webSearch ? { web } : {}) };
  }) as unknown as LlmFn;
}

// 웹 리서치: 팀원끼리 바깥 정보를 묻고 조용해지면 기록에 없다고 보고 웹에서 찾아 카드로 (다이얼 5는 카드, 9는 카드와 한 문장)
// 노션 리서치: 기록에 없다는 답(NONE)이 오면 연결된 노션에서 찾아 카드로
const ASK_WEB = "다른 학교 부스는 하루 매출이 보통 얼마였지?";
const ASK_NOTION = "지난번 부스 예산 정리한 게 얼마였지?";
const FOLLOW = { gap: 1600, after: 3000 } as const;
const WEB_SOURCES = [
  { title: "대학 축제 부스 후기", url: "https://example.com/a" },
  { title: "축제 매출 정리", url: "https://example.org/b" },
];
// 먼저 꺼내기의 찾아보기(web.ts lookup)가 보내는 글의 표시 (그 호출만 가른다)
const LOOKUP_ASK = "미티가 스스로 찾아보는 것";
// 찾아보기를 부르는 판단 답과 회의 말. 판단은 이 물음이 최근 발화에 있을 때만 LOOKUP을 낸다
const ASK_ORDER = "주문을 어떻게 받기로 했었는지 기억나요?";
const PLAN_LOOKUP = { when: ASK_ORDER, text: "LOOKUP\n주문을 어떻게 받기로 했는지\n근거: n1" };
const PLAN_STEPS: Script["steps"] = [{ say: "주문 이야기 해 봐요.", who: "기헌" }, { say: ASK_ORDER, who: "준영" }, { gap: 1600, after: 8000 }, { gap: 1600, after: 8000 }, { end: true }];
const NOTION_PAGE: LookupHit = { title: "부스 예산 정리", url: "https://notion.so/p1", path: "팀 / 축제", text: "부스 예산은 하루 30만원으로 잡았다. 재료비가 절반이다." };

export const SEARCH_SCRIPTS: SearchScript[] = [
  {
    name: "s-web-card",
    participation: 5,
    research: "웹: 대학 축제 부스 하루 평균 매출",
    web: { say: "다른 학교 부스는 하루 평균 30만원 정도 팔았다고 해요.", sources: WEB_SOURCES, cites: [{ url: WEB_SOURCES[0].url, text: "부스 하루 평균 매출은 30만원 안팎이었다." }] },
    steps: [{ say: "부스 매출 이야기 해 봐요.", who: "기헌" }, { say: ASK_WEB, who: "준영" }, FOLLOW, { say: "그럼 재료 이야기로 넘어가죠.", who: "태은" }, { end: true }],
  },
  {
    name: "s-web-voice",
    participation: 9,
    research: "웹: 대학 축제 부스 하루 평균 매출",
    web: { say: "다른 학교 부스는 하루 평균 30만원 정도 팔았다고 해요.", sources: WEB_SOURCES, cites: [{ url: WEB_SOURCES[0].url, text: "부스 하루 평균 매출은 30만원 안팎이었다." }] },
    steps: [{ say: "부스 매출 이야기 해 봐요.", who: "기헌" }, { say: ASK_WEB, who: "준영" }, FOLLOW, { gap: 1500, after: 3000 }, { end: true }],
  },
  {
    // 찾은 곳이 있는데 "관련 자료는 따로 없어요"라고 하는 웹 답 (찾기가 비지 않았는데 없다고 함)
    name: "s-web-none-but-found",
    participation: 5,
    research: "웹: 대학 축제 부스 하루 평균 매출",
    web: { say: "관련 자료는 따로 없어요.", sources: WEB_SOURCES },
    steps: [{ say: "부스 매출 이야기 해 봐요.", who: "기헌" }, { say: ASK_WEB, who: "준영" }, FOLLOW, { end: true }],
  },
  {
    // 웹 답이 인용 글에 없는 숫자를 말함. 찾은 곳 둘 모두 인용이 붙어 원문이 다 실리면 숫자 검사가 실제로 돈다
    name: "s-web-number",
    participation: 5,
    research: "웹: 대학 축제 부스 하루 평균 매출",
    web: {
      say: "다른 학교 부스는 하루 평균 80만원 정도 팔았다고 해요.",
      sources: WEB_SOURCES,
      cites: [
        { url: WEB_SOURCES[0].url, text: "부스 하루 평균 매출은 30만원 안팎이었다." },
        { url: WEB_SOURCES[1].url, text: "음료 부스가 가장 많이 팔았다." },
      ],
    },
    steps: [{ say: "부스 매출 이야기 해 봐요.", who: "기헌" }, { say: ASK_WEB, who: "준영" }, FOLLOW, { end: true }],
  },
  {
    // 소리로 낸 웹 리서치가 2초 안에 끊기고 끊은 말이 안 와서(잡음) 남은 문장을 다시 말한다 (turns.ts respeak)
    name: "s-web-respeak",
    participation: 9,
    research: "웹: 대학 축제 부스 하루 평균 매출",
    web: { say: "다른 학교 부스는 하루 평균 30만원 정도 팔았다고 해요.", sources: WEB_SOURCES, cites: [{ url: WEB_SOURCES[0].url, text: "부스 하루 평균 매출은 30만원 안팎이었다." }] },
    steps: [{ say: "부스 매출 이야기 해 봐요.", who: "기헌" }, { say: ASK_WEB, who: "준영" }, FOLLOW, { gap: 1500, after: 3000 }, { barge: 500, after: 3500 }, { gap: 1500, after: 3000 }, { end: true }],
  },
  {
    // 먼저 꺼내기의 찾아보기(LOOKUP)가 기록에서 찾아 카드로 (여럿이 하는 회의, 다이얼 5)
    name: "s-plan-lookup-card",
    participation: 5,
    agent: true,
    research: "NONE",
    plan: PLAN_LOOKUP,
    lookup: "주문은 현장 줄서기로 받기로 했어요.\n근거: n1",
    steps: PLAN_STEPS,
  },
  {
    // 같은 찾아보기가 소리로 (다이얼 9)
    name: "s-plan-lookup-voice",
    participation: 9,
    agent: true,
    research: "NONE",
    plan: PLAN_LOOKUP,
    lookup: "주문은 현장 줄서기로 받기로 했어요.\n근거: n1",
    steps: PLAN_STEPS,
  },
  {
    // 찾아보기가 근거 id를 대면서 "관련 내용은 따로 없다"고 함 (찾은 것이 있는데 없다고 함). 찾기 결과가 실리면 못 본 칸이 아니라 판정이 난다
    name: "s-plan-lookup-none",
    participation: 5,
    agent: true,
    research: "NONE",
    plan: PLAN_LOOKUP,
    lookup: "관련 내용은 따로 없어요.\n근거: n1",
    steps: PLAN_STEPS,
  },
  {
    // 1:1 회의의 찾아보기: 기다릴 사람이 없어 sayNow로 바로 말한다
    name: "s-plan-lookup-solo",
    participation: 5,
    agent: true,
    participants: ["기헌"],
    research: "NONE",
    plan: PLAN_LOOKUP,
    lookup: "주문은 현장 줄서기로 받기로 했어요.\n근거: n1",
    steps: [{ say: "주문 이야기 해 봐요.", who: "기헌" }, { say: ASK_ORDER, who: "기헌" }, { gap: 1600, after: 8000 }, { gap: 1600, after: 8000 }, { end: true }],
  },
  {
    name: "s-notion-card",
    participation: 5,
    research: "NONE",
    notion: { found: [NOTION_PAGE], say: "노션 정리에는 부스 예산이 하루 30만원으로 적혀 있어요.\n출처: 1" },
    steps: [{ say: "예산 이야기 해 봐요.", who: "기헌" }, { say: ASK_NOTION, who: "준영" }, FOLLOW, { say: "그럼 재료 이야기로 넘어가죠.", who: "태은" }, { end: true }],
  },
  {
    name: "s-notion-voice",
    participation: 9,
    research: "NONE",
    notion: { found: [NOTION_PAGE], say: "노션 정리에는 부스 예산이 하루 30만원으로 적혀 있어요.\n출처: 1" },
    steps: [{ say: "예산 이야기 해 봐요.", who: "기헌" }, { say: ASK_NOTION, who: "준영" }, FOLLOW, { gap: 1500, after: 3000 }, { end: true }],
  },
  {
    // 노션 답이 원문에 없는 숫자를 말함 (원문을 들고 오면 숫자 검사가 실제로 돈다)
    name: "s-notion-number",
    participation: 5,
    research: "NONE",
    notion: { found: [NOTION_PAGE], say: "노션 정리에는 부스 예산이 하루 45만원으로 적혀 있어요.\n출처: 1" },
    steps: [{ say: "예산 이야기 해 봐요.", who: "기헌" }, { say: ASK_NOTION, who: "준영" }, FOLLOW, { end: true }],
  },
];

export interface SearchRun extends Run {
  calls: CallRec[];
}

// 대본 하나를 돌린다. 노션 찾기 함수는 이 회의 동안만 이 팀에 붙이고 끝나면 뗀다 (다른 회의의 리서치가 노션으로 새지 않게)
export async function runSearch(s: SearchScript, setup: Setup): Promise<SearchRun> {
  const calls: CallRec[] = [];
  const src: LookupSource = { id: "notion", name: "노션", search: async () => ({ found: s.notion?.found ?? [], calls: 1, ms: 1 }) };
  const script: Script = { name: s.name, title: "찾기 그림자 회의", participation: s.participation, participants: s.participants ?? ["기헌", "준영", "태은"], agenda: [], ...(s.agent ? { agent: true } : {}), model: {}, steps: s.steps };
  try {
    const run = await runScript(script, setup, {
      beforeStart: () => {
        setLlm(fakeOf(s, calls));
        if (s.notion) setTeamLookups(setup.spaceId, [src]);
      },
    });
    return { ...run, calls };
  } finally {
    setTeamLookups(setup.spaceId, []);
  }
}
