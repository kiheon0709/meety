// 출력 같음 시험의 회의 대본. 일곱 역할이 저마다 한 번 이상 나서고 한 번 이상 참도록 나눠 짰다.
// 가짜 모델 답은 대본마다 정한다 (harness.ts의 ModelRules). F는 자료 글 일부로 사실 id를 찾는다.
import type { Script, Setup } from "./harness";

export function scripts(s: Setup): Script[] {
  const { F } = s;
  return [
    // A: 어긋남 짚기 (말로, 같은 말 되풀이 참기, 확인에서 걸러 참기), 부르면 답하기, 조절 명령, 손들기, 회의 끝 체크리스트
    {
      name: "a-conflict-call-end",
      title: "축제 부스 가격 회의",
      participation: 7,
      participants: ["기헌", "준영", "태은"],
      agenda: [{ title: "가격", expected: ["커피 가격"] }],
      model: {
        watch: [
          { when: "4000원으로 받죠", conflict: [F("3000원")] },
          { when: "4000원이 낫지", conflict: [F("3000원")] },
          { when: "토요일 오전", conflict: [F("리허설")] },
          { when: "앱 사전 주문", conflict: ["n1"] },
        ],
        verifyNo: ["토요일 오전"],
        answer: [{ when: "홍보 예산", text: `홍보 예산은 30만 원으로 적혀 있어요.\n근거: ${F("홍보 예산")}` }],
      },
      steps: [
        { say: "오늘은 축제 부스 가격 이야기를 해요.", who: "기헌" },
        { say: "커피 한 잔은 4000원으로 받죠.", who: "준영", after: 200 },
        { gap: 900, after: 3000 },
        { say: "그래도 커피는 4000원이 낫지 않아요?", who: "태은", after: 200 },
        { gap: 900, after: 3000 },
        { say: "리허설은 토요일 오전에 하자.", who: "기헌", after: 200 },
        { gap: 900, after: 3000 },
        { say: "미티야, 홍보 예산 얼마였지?", who: "준영", after: 200 },
        { gap: 900, after: 4000 },
        { say: "미티야 끼어들지 마", who: "태은", after: 1000 },
        { say: "주문은 앱 사전 주문으로 받자.", who: "기헌", after: 200 },
        { gap: 900, after: 3000 },
        { say: "오늘은 여기까지.", who: "기헌", after: 1000 },
        { end: true },
      ],
    },

    // B: 합의 카드 뒤 피드백(말로)과 역할 빈칸, 반론이 나온 결정의 피드백 참기, 담당이 나와 역할 빈칸 거두기, 담당이 필요 없는 결정
    {
      name: "b-card-feedback-owner",
      title: "축제 부스 홍보 회의",
      participation: 7,
      participants: ["기헌", "준영", "태은"],
      agenda: [
        { title: "포스터", expected: ["포스터 담당"] },
        { title: "메뉴판", expected: ["메뉴판 담당"] },
      ],
      model: {
        watch: [
          { when: "정문 앞에 붙이죠", agreement: { title: "포스터 위치", to: "포스터는 정문 앞에 붙인다" } },
          { when: "현수막은", agreement: { title: "현수막 위치", to: "현수막은 정문에 건다" } },
          { when: "메뉴판은 손글씨", agreement: { title: "메뉴판 형식", to: "메뉴판은 손글씨로 쓴다" } },
        ],
        feedback: [{ when: "포스터 위치", text: `포스터는 자료에 학생회관 게시판에 붙인다고 적혀 있었어요.\n근거: ${F("포스터")}` }],
      },
      steps: [
        { say: "오늘은 홍보 이야기부터 해요.", who: "기헌" },
        { say: "포스터는 정문 앞에 붙이죠.", who: "준영" },
        { say: "좋아요, 그렇게 해요.", who: "태은", after: 500 },
        { gap: 900, after: 3000 },
        { say: "다음은 현수막 이야기요.", who: "기헌", after: 500 },
        { gap: 900, after: 3000 },
        { say: "현수막은 정문에 걸죠, 근데 비 오면 걱정이네요.", who: "준영" },
        { say: "좋아요, 그렇게 해요.", who: "태은", after: 500 },
        { gap: 900, after: 3000 },
        { say: "메뉴판은 손글씨로 쓰죠.", who: "기헌" },
        { say: "좋아요, 그렇게 하자.", who: "준영", after: 500 },
        { say: "메뉴판은 제가 맡을게요.", who: "태은", after: 500 },
        { gap: 900, after: 3000 },
        { end: true },
      ],
    },

    // C: 리서치 카드 (나섬, 사람이 먼저 답해 참음, 1분 쉼에 걸려 참음), 갈등 구조 (비교 카드와 손들기, 3분 쉼, 격한 말에 참음)
    {
      name: "c-research-structure",
      title: "축제 부스 운영 회의",
      participation: 5,
      participants: ["기헌", "준영", "태은"],
      agenda: [{ title: "운영", expected: ["운영 시간"] }],
      model: {
        research: [{ when: "며칠이었지", text: `부스 운영은 이틀 동안 하기로 적혀 있어요.\n근거: ${F("이틀")}` }],
        structure: [{ when: "따뜻한 게 더 남아요", json: JSON.stringify({ topic: "커피 온도", a_label: "아이스", a: "아이스만 판다", b_label: "둘 다", b: "따뜻한 것도 판다", minority: "", criteria: [] }) }],
      },
      steps: [
        { say: "부스 운영 이야기 시작할게요.", who: "기헌" },
        { say: "부스 운영은 며칠이었지?", who: "준영" },
        { gap: 1600, after: 3000 },
        { say: "포스터는 언제 붙였더라?", who: "태은" },
        { say: "포스터는 다음 주 월요일에 붙여요.", who: "기헌" },
        { say: "리허설은 언제였지?", who: "준영" },
        { gap: 1600, after: 3000 },
        { say: "커피는 아이스로만 팔죠.", who: "기헌" },
        { say: "근데 커피는 따뜻한 것도 팔아야죠.", who: "준영" },
        { say: "그래도 커피는 아이스가 잘 팔려요.", who: "기헌" },
        { say: "아니 커피는 따뜻한 게 더 남아요.", who: "준영", after: 500 },
        { gap: 900, after: 3000 },
        { say: "그래도 커피는 아이스가 맞아요.", who: "기헌" },
        { wait: 181_000 },
        { say: "근데 아이스는 금방 녹아요.", who: "태은" },
        { say: "왜 자꾸 그래요, 짜증나네.", who: "기헌" },
        { say: "아니 그래도 커피는 따뜻한 게 낫죠.", who: "준영" },
        { end: true },
      ],
    },

    // D: 조용한 멤버 (서른 마디가 넘은 뒤 한 번, 그 뒤로는 참음), 제안·추천 (말로, 15초 쉼에 걸려 참음, 다른 사람이 아이디어를 내서 참음)
    {
      name: "d-quiet-suggest",
      title: "축제 부스 준비 회의",
      participation: 8,
      participants: ["기헌", "준영", "태은"],
      agenda: [{ title: "준비", expected: ["준비물"] }],
      model: {
        decideIgnore: ["진행 메모"],
        suggest: [{ when: "홍보 아이디어 뭐 없을까", text: `학생회관 게시판 포스터에 커피 가격을 크게 적어 보면 어때요.\n근거: ${F("포스터")}` }],
      },
      steps: [
        ...Array.from({ length: 30 }, (_, i) => ({ say: `진행 메모 ${["가", "나", "다", "라", "마", "바"][i % 6]}${["하나", "둘", "셋", "넷", "다섯"][i % 5]} 확인했어요.`, who: i % 2 ? "준영" : "기헌", after: 100 })),
        { say: "홍보 아이디어 뭐 없을까?", who: "기헌" },
        { say: "글쎄요, 잘 모르겠네요.", who: "준영", after: 500 },
        { gap: 900, after: 3000 },
        { say: "추천할 만한 거 있어요?", who: "기헌" },
        { say: "글쎄요.", who: "준영", after: 500 },
        { say: "다른 방법 뭐 없을까?", who: "기헌" },
        { say: "전단지를 나눠 주면 돼요.", who: "준영", after: 500 },
        { say: "진행 메모 마지막 확인했어요.", who: "기헌", after: 100 },
        { end: true },
      ],
    },

    // E: 능동형 켬 (먼저 꺼내기 판단: 새 거리 없어 안 부름, 부른 뒤 꺼냄, 상태 메모)
    {
      name: "e-agent-plan",
      title: "축제 부스 꾸미기 회의",
      participation: 7,
      participants: ["기헌", "준영", "태은"],
      agenda: [{ title: "꾸미기", expected: ["꾸미기 방향"] }],
      agent: true,
      model: {
        plan: [{ when: "어떻게 하면 좋을까", text: "IDEA\n입구에 풍선을 달아 보면 어때요.\n근거:" }],
      },
      steps: [
        { say: "부스 꾸미기 이야기를 해요.", who: "기헌" },
        { gap: 1600, after: 8000 },
        { say: "꾸미기는 어떻게 하면 좋을까?", who: "준영" },
        { gap: 1600, after: 12_000 },
        { say: "풍선 좋네요.", who: "태은" },
        { gap: 1600, after: 8000 },
        { end: true },
      ],
    },

    // F: 참여도 3 (묶음 판단, 피드백·갈등 구조·제안 꺼짐, 어긋남은 손들기)
    {
      name: "f-low-dial",
      title: "축제 부스 짧은 회의",
      participation: 3,
      participants: ["기헌", "준영", "태은"],
      agenda: [{ title: "가격", expected: ["커피 가격"] }],
      model: {
        watch: [
          { when: "5000원", conflict: [F("3000원")] },
          { when: "정문 앞에 붙이죠", agreement: { title: "포스터 위치", to: "포스터는 정문 앞에 붙인다" } },
        ],
      },
      steps: [
        { say: "짧게 가격만 볼게요.", who: "기헌" },
        { say: "커피는 5000원으로 하죠.", who: "준영" },
        { gap: 900, after: 3000 },
        { say: "포스터는 정문 앞에 붙이죠.", who: "준영" },
        { say: "좋아요, 그렇게 해요.", who: "태은" },
        { say: "근데 커피는 따뜻한 것도 팔아야죠.", who: "준영" },
        { say: "그래도 커피는 아이스가 잘 팔려요.", who: "기헌" },
        { say: "아니 커피는 따뜻한 게 더 남아요.", who: "준영" },
        { say: "홍보 아이디어 뭐 없을까?", who: "기헌" },
        { say: "글쎄요.", who: "준영" },
        { gap: 900, after: 3000 },
        { end: true },
      ],
    },
  ];
}
