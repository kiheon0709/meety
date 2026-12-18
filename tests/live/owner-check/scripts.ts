// 역할 빈칸 담당 확인(MEETY_OWNER_CHECK) 시험의 회의 대본. watch가 역할 빈칸 후보(roles: owner_gap)를 내는 길만 쓴다.
// 이 대본의 golden(golden/*.json)은 담당 확인을 넣기 전 코드로 만들었다. 스위치를 끄거나 그림자로 두면 글자 그대로 같아야 한다.
// 줄마다 무엇을 보려는지:
// - 안건을 꺼내는 말(1), 혼자 낸 제안(2), 동의(3): 지금은 1과 2에서 묻는다
// - 정하는 말(6): 담당이 없으면 묻는다
// - 앞 줄에 담당이 나온 일(8, 9), 다 같이 하는 일(11), 다음 회의로 미룬 담당(13), 의견만 낸 말(15)
import type { Script, Step } from "../same-output/harness";

const say = (text: string, who: string): Step[] => [
  { say: text, who, after: 200 },
  { gap: 1500, after: 2500 },
];

export function ownerScripts(): Script[] {
  return [
    {
      name: "g-owner-watch-path",
      title: "전시 준비 회의",
      participation: 5,
      participants: ["기헌", "준영", "태은", "지호"],
      agenda: [
        { title: "리허설", expected: ["날짜", "담당자"] },
        { title: "설문", expected: ["기한"] },
      ],
      model: {
        watch: [
          { when: "#1 ", roles: [{ kind: "owner_gap", text: "리허설 날짜와 담당자 정하기" }] },
          { when: "#2 ", roles: [{ kind: "owner_gap", text: "리허설 토요일 오후 3시" }] },
          { when: "#6 ", roles: [{ kind: "owner_gap", text: "설문을 다음 주 수요일까지 돌리기" }] },
          { when: "#9 ", roles: [{ kind: "owner_gap", text: "포스터 인쇄 맡기기" }] },
          { when: "#11 ", roles: [{ kind: "owner_gap", text: "금요일 서명 받기" }] },
          { when: "#13 ", roles: [{ kind: "owner_gap", text: "유튜브 올릴 계정 정하기" }] },
          { when: "#15 ", roles: [{ kind: "owner_gap", text: "부스에 헤드셋 두기" }] },
        ],
      },
      steps: [
        ...say("오늘은 리허설 날짜부터 정하자.", "기헌"),
        ...say("리허설은 토요일 오후 세 시에 한 번 하죠.", "태은"),
        ...say("좋아요, 그렇게 해요.", "준영"),
        ...say("그럼 다음은 설문 얘기해요.", "지호"),
        ...say("문항은 일곱 개 안쪽이면 충분해요.", "태은"),
        ...say("좋아. 설문은 다음 주 수요일까지 돌리는 걸로 하자.", "기헌"),
        ...say("네 좋아요.", "준영"),
        ...say("포스터 인쇄는 제가 수요일에 맡길게요.", "지호"),
        ...say("그래, 인쇄소 맡기는 건 그렇게 하자.", "기헌"),
        ...say("서류는 사인이 빠지면 안 된대요.", "준영"),
        ...say("그럼 금요일에 다 같이 모여서 사인하자.", "기헌"),
        ...say("유튜브는 일부 공개로 올려요.", "태은"),
        ...say("올릴 계정은 다음 회의에 정하자.", "기헌"),
        ...say("부스가 시끄러워서 걱정이에요.", "지호"),
        ...say("헤드셋을 두면 어때요?", "준영"),
        ...say("오늘은 여기까지.", "기헌"),
        { end: true },
      ],
    },
  ];
}
