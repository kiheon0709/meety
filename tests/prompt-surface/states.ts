// 프롬프트 표면을 찍는 회의 상태. 모두 이 시험을 위해 손으로 쓴 작은 회의다 (대본이나 받아쓰기 글을 옮기지 않았다).
// "full"은 한 회의 안에서 역할 일곱이 저마다 한 번씩 계기가 서도록 짰다. 역할 하나씩 끈 판은 같은 회의를 그 역할만 끄고 돈다.
// 역할 빈칸과 조용한 멤버는 코드만 쓰는 역할이라 따로 부르는 모델 호출이 없다. 그 둘이 남긴 흔적(미티가 한 말)이 뒤 호출에 들어가는지는 스냅숏에 남는다.
import type { RoleKind } from "../../src/lib/live/contract";
import { ROLE_KINDS } from "../../src/lib/live/roles";
import type { Setup, State, Step } from "./harness";

export const ALL_ON: Record<RoleKind, boolean> = Object.fromEntries(ROLE_KINDS.map((r) => [r, true])) as Record<RoleKind, boolean>;

// 조용한 멤버 계기를 세우려고 채우는 말 (앞단 결정이 "볼 것 없음"으로 거른다)
const fillers = (n: number): Step[] =>
  Array.from({ length: n }, (_, i) => ({ say: `준비물 메모 ${["가", "나", "다", "라"][i % 4]}${["하나", "둘", "셋"][i % 3]} 적었어요.`, who: i % 2 ? "도현" : "서윤", after: 100 }));

function fullSteps(): Step[] {
  return [
    { wait: 3000 }, // 능동형: 회의 열기 (상태 메모, 여는 말 판단, 그 판단이 고른 찾아보기)
    { say: "오늘은 장터 자리 이야기부터 할게요.", who: "서윤" },
    { say: "저는 천막 쪽을 알아볼게요.", who: "하린" },
    // 어긋남 짚기: 자료와 다른 말 (미리 만든 말로), 기록과 다른 말 (미리 만든 말이 없어 말을 새로 만든다)
    { say: "자리 하나는 2만 원으로 받죠.", who: "도현", after: 200 },
    { gap: 900, after: 3000 },
    { say: "입장할 때 천 원씩 받으면 어때요?", who: "서윤", after: 200 },
    { gap: 900, after: 3000 },
    // watch가 늦어 판단 시간 상한을 넘김: 사슬 밖 새 watch
    { say: "토요일 말고 일요일에도 장터 열죠.", who: "도현", after: 200 },
    { gap: 900, after: 4000 },
    // 받아쓰기 중간 글로 미리 보기, 그다음 확정
    { partial: "전단은 300장 찍어도 될 것 같아요", stable: 17, who: "도현" },
    { say: "전단은 300장 찍어도 될 것 같아요.", who: "도현", after: 200 },
    { gap: 900, after: 3000 },
    // 부르면 답하기, 웹 찾기, 노션 찾기
    { say: "미티야, 정리는 몇 시부터 하기로 했지?", who: "도현", after: 200 },
    { gap: 900, after: 4000 },
    { say: "미티야, 다른 동네 장터는 자리 값을 보통 얼마 받는지 찾아 줘.", who: "서윤", after: 200 },
    { gap: 900, after: 6000 },
    { say: "미티야, 노션에서 천막 더 빌릴 곳 찾아 줘.", who: "서윤", after: 200 },
    { gap: 900, after: 4000 },
    { say: "미티야, 너 버전 올라갔어?", who: "도현", after: 200 },
    { gap: 900, after: 3000 },
    // 합의 카드 뒤 피드백과 역할 빈칸
    { say: "현수막은 정문 기둥에 걸죠.", who: "도현" },
    { say: "좋아요, 그렇게 해요.", who: "서윤", after: 500 },
    { gap: 900, after: 3000 },
    // watch가 합의를 못 낸 동의 말: 합의 카드 다시 보기
    { say: "포장 봉투는 종이로 하죠.", who: "도현" },
    { say: "좋아요, 그걸로 해요.", who: "서윤", after: 500 },
    { gap: 900, after: 3000 },
    // watch는 어긋남 없다고 했지만 확정 항목과 말이 많이 겹침: 두 번째로 보기
    { say: "정리는 오후 여섯 시에 시작해요.", who: "서윤", after: 200 },
    { gap: 900, after: 3000 },
    // 역할 빈칸: watch 역할 후보로 담당 없는 일
    { say: "전단 붙이는 일도 누군가 해야 해요.", who: "도현", after: 200 },
    { gap: 900, after: 3000 },
    // 리서치 카드
    { say: "장소 신청 마감이 언제였지?", who: "도현" },
    { gap: 1600, after: 3000 },
    // watch 역할 후보에서 온 리서치 (찾을 것과 근거 id를 같이 준다). 앞 리서치 카드의 1분 쉼이 지나도록 기다린다
    { wait: 61_000 },
    { say: "천막이 몇 개 남았는지는 잘 모르겠어요.", who: "서윤" },
    { gap: 1600, after: 3000 },
    // 갈등 구조 제안
    { say: "음료는 병으로 팔죠.", who: "서윤" },
    { say: "근데 음료는 컵으로 팔아야죠.", who: "도현" },
    { say: "그래도 음료는 병이 편해요.", who: "서윤" },
    { say: "아니 음료는 컵이 더 싸요.", who: "도현", after: 500 },
    { gap: 900, after: 3000 },
    // 조용한 멤버: 하린이 한 번 말한 뒤 오래 조용하다
    ...fillers(16),
    // 제안·추천
    { say: "손님 모을 아이디어 뭐 없을까?", who: "서윤" },
    { say: "글쎄요, 잘 모르겠네요.", who: "도현", after: 500 },
    { gap: 900, after: 3000 },
    // 먼저 꺼내기 (조용할 때 판단, 찾아보기)
    { gap: 1600, after: 9000 },
    // 글 채팅으로 들어온 물음
    { text: "장터 끝나고 남는 천막은 어디에 두기로 했어요?", who: "도현" },
    { say: "오늘은 여기까지 할게요.", who: "서윤", after: 1000 },
    { end: true },
  ];
}

function fullModel(s: Setup): State["model"] {
  const { F } = s;
  return {
    watch: [
      { when: "2만 원으로 받죠", conflict: [F("1만 원")] },
      { when: "천 원씩 받으면", conflict: ["n1"] },
      { when: "300장 찍어도", conflict: [F("200장")] },
      { when: "일요일에도 장터", conflict: [F("토요일 하루")] },
      { when: "전단 붙이는 일도", roles: [{ kind: "owner_gap", text: "전단 붙이는 일 담당이 없음", ids: [] }] },
      { when: "몇 개 남았는지는", roles: [{ kind: "research", text: "남은 천막 개수", ids: ["n3"] }] },
      { when: "좋아요, 그렇게 해요", agreement: { title: "현수막 위치", to: "현수막은 정문 기둥에 건다" } },
    ],
    templateSkip: ["n1"],
    slowWatch: ["일요일에도 장터"],
    decideIgnore: ["준비물 메모"],
    answer: [
      { when: "정리는 몇 시", text: `정리는 오후 다섯 시에 시작해요.\n근거: ${F("다섯 시")}` },
      { when: "자리 값을 보통", text: "한번 찾아볼게요.\n웹: 동네 장터 자리 값 평균" },
    ],
    research: [
      { when: "마감이 언제", text: "구청 신청은 11월 28일까지예요.\n근거: n2" },
      { when: "몇 개 남았는지는", text: "기록에는 천막이 네 개뿐이라고 되어 있어요.\n근거: n3" },
    ],
    feedback: [{ when: "현수막 위치", text: `현수막은 자료에 주차장 쪽 담장이라고 적혀 있는데 괜찮을까요?\n근거: ${F("주차장")}` }],
    agree: [{ when: "포장 봉투", json: JSON.stringify({ found: true, title: "봉투: 종이 봉투로 한다", from: null, to: "포장 봉투는 종이로 한다" }) }],
    structure: [{ when: "컵이 더 싸요", json: JSON.stringify({ topic: "음료 용기", a_label: "서윤", a: "병으로 판다", b_label: "도현", b: "컵으로 판다", minority: "", criteria: [{ name: "값", a: "?", b: "싸다" }] }) }],
    suggest: [{ when: "아이디어 뭐 없을까", text: `입구에 자리 값 안내판을 크게 세워 보면 어때요?\n근거: ${F("1만 원")}` }],
    plan: [{ when: "까닭: 회의 시작", text: "LOOKUP\n천막 개수" }], // 여는 말 판단이 찾아보기를 고른다 (web.ts lookup)
    textAsk: "한번 찾아볼게요.\n웹: 장터 천막 보관 방법",
    lookup: [{ when: "천막 개수", text: "천막은 지금 네 개예요.\n근거: n3" }],
  };
}

const PEOPLE3 = ["서윤", "도현", "하린"];
const AGENDA = [
  { title: "자리", expected: ["자리 값"] },
  { title: "홍보", expected: ["전단 수", "현수막 담당"] },
];

// 스냅숏 이름 (시험이 모을 때 쓴다. states()가 내는 순서와 같다)
export const STATE_NAMES = ["full-all-on", ...ROLE_KINDS.map((r) => `full-off-${r}`), "full-dial-2", "full-dial-9", "solo"];

export function states(s: Setup): State[] {
  const full = (name: string, about: string, roles: Partial<Record<RoleKind, boolean>> | undefined, participation = 7): State => ({
    name,
    about,
    title: "장터 준비 회의",
    participation,
    participants: PEOPLE3,
    agenda: AGENDA,
    ...(roles ? { roles } : {}),
    notion: true,
    model: fullModel(s),
    steps: fullSteps(),
    after: "fixOneLine",
  });
  return [
    full("full-all-on", "세 사람 회의, 다이얼 7, 역할 일곱 모두 켬, 자료와 기록과 노션 있음 (자료와 노션에 지시처럼 생긴 줄 포함)", ALL_ON),
    ...ROLE_KINDS.map((r) => full(`full-off-${r}`, `full-all-on과 같은 회의에서 ${r} 하나만 끔`, { ...ALL_ON, [r]: false })),
    full("full-dial-2", "full-all-on과 같은 회의를 다이얼 2로 (역할 켜고 끔은 다이얼 기본값)", undefined, 2),
    full("full-dial-9", "full-all-on과 같은 회의를 다이얼 9로 (역할 켜고 끔은 다이얼 기본값)", undefined, 9),
    {
      name: "solo",
      about: "한 사람과 미티의 1:1 회의, 다이얼 7, 역할 일곱 모두 켬",
      title: "장터 전단 회의",
      participation: 7,
      participants: ["서윤"],
      agenda: [{ title: "전단", expected: ["전단 문구"] }],
      roles: ALL_ON,
      model: {
        watch: [{ when: "2만 원으로 올릴까", conflict: [s.F("1만 원")] }],
        solo: [{ when: "같이 생각해", text: `자리 값 1만 원을 크게 적어 보면 어때요?\n근거: ${s.F("1만 원")}` }],
        plan: [{ when: "1:1", text: "NONE" }],
      },
      steps: [
        { wait: 3000 },
        { say: "장터 전단 문구를 같이 생각해 볼까요?", who: "서윤", after: 200 },
        { gap: 900, after: 4000 },
        { say: "자리 값은 2만 원으로 올릴까 해요.", who: "서윤", after: 200 },
        { gap: 900, after: 4000 },
        { say: "음, 전단 첫 줄을 뭐로 하지", who: "서윤", after: 200 },
        { gap: 1600, after: 8000 },
        { say: "오늘은 여기까지.", who: "서윤", after: 1000 },
        { end: true },
      ],
    },
  ];
}
