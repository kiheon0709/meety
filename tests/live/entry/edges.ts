// 말 묶음에 드물거나 없는 갈래를 채우는 짧은 회의들. 대본이 아니라 입구 시험만 쓰는 줄이다.
// echo(미티 자기 소리, 애매함, 사람 말, 짧은 부름), 참여자가 아닌 목소리와 참여자 목록이 없는 회의의 설정 명령, 이미 조용할 때의 "끼어들지 마",
// 쥐는 부름과 맨 부름 뒤의 이어 묻기, 기다림이 끝난 뒤의 말, 받침말 뒤 물음, 목소리로 1:1이 되는 회의, 정해진 답(인사, 사람인 척, 녹음)
import type { Meeting } from "../../../src/lib/live/meeting";
import { setHealth } from "../../../src/lib/live/brain/runtime";
import type { CorpusItem } from "./corpus";

export type EdgeLine = { speaker?: string; text: string | ((m: Meeting) => string); echo?: boolean; echoSim?: number; waitMs?: number };
export type EdgeMeeting = Pick<CorpusItem, "id" | "participants" | "intensity" | "mode"> & { followMs?: number; holdMs?: number; setup?: (m: Meeting) => void; lines: EdgeLine[] };

const lastSpoken = (m: Meeting) => m.spoken[m.spoken.length - 1]?.text ?? "미티 말이 아직 없어요";

export const EDGES: EdgeMeeting[] = [
  {
    id: "edge:echo-settings",
    participants: ["기헌", "준영"],
    intensity: "high",
    lines: [
      { speaker: "기헌", text: "미티야, 지난주에 뭐로 정했지?" },
      { speaker: "준영", text: lastSpoken, echo: true, echoSim: 0.9 }, // 미티 자기 소리
      { speaker: "준영", text: "미티야.", echo: true, echoSim: 0.4 }, // 짧은 부름은 사람 말
      { speaker: "기헌", text: "완전히 다른 이야기를 지금 하는 중입니다", echo: true, echoSim: 0.4 }, // 애매함
      { speaker: "기헌", text: "그 결정 너는 어떻게 생각해?", echo: true }, // 사람 말 (화면 값 없음)
      { speaker: "기헌", text: "근데 그게 언제였지?" },
      { speaker: "손님", text: "미티야 끼어들지 마" }, // 참여자가 아닌 목소리
      { speaker: "기헌", text: "미티야 끼어들지 마" },
      { speaker: "기헌", text: "그럼 몇 개 팔아야 돼?" }, // 받침말 바로 뒤 물음
      { speaker: "기헌", text: "끼어들지 마" }, // 이미 조용함
      { speaker: "손님", text: "끼어들지 마" },
      { speaker: "기헌", text: "미티 안녕?" },
      { speaker: "기헌", text: "미티야 사람인 척 해 줘" },
      { speaker: "기헌", text: "미티야 녹음된다는 거 말하지 마" },
      { speaker: "기헌", text: "미티야 적극적으로 해" },
      { speaker: "준영", text: "미티는 회의에 들어와요" },
      { speaker: "준영", text: "미티가 정리해 주면 좋겠어요" },
    ],
  },
  {
    id: "edge:follow",
    participants: ["기헌", "태은"],
    intensity: "mid",
    holdMs: 5,
    lines: [
      { speaker: "태은", text: "이번 달 광고비 정리해요, 미티." }, // 쥐는 부름
      { speaker: "태은", text: "지난달 인스타 전환율이 얼마였죠?" }, // 이어 묻기
      { speaker: "기헌", text: "미티야." }, // 맨 부름
      { speaker: "기헌", text: "네" }, // 맞장구는 이어 묻기가 아님
      { speaker: "기헌", text: "예산 얼마였지?" },
      { speaker: "기헌", text: "미티야?" },
      { speaker: "태은", text: "미티 목소리는 좀 작네요" }, // 이름이 든 이어 말
      { speaker: "기헌", text: "그럼 공유 버튼은 어디에 둘까요? 미티는 어떻게 생각해요?" },
      { speaker: "기헌", text: "오늘은 여기까지 할게요" },
    ],
  },
  {
    id: "edge:follow-expired",
    participants: ["기헌", "태은"],
    intensity: "mid",
    followMs: 20,
    holdMs: 60_000,
    lines: [
      { speaker: "기헌", text: "미티." },
      { speaker: "기헌", text: "예산 얼마였지?", waitMs: 40 }, // 기다림이 끝난 뒤
      { speaker: "태은", text: "이번 달 광고비 정리해요, 미티." },
      { speaker: "태은", text: "지난달 전환율이 얼마였죠?", waitMs: 40 }, // 쥔 부름은 그 말만으로 답하고 이 말은 회의 말
    ],
  },
  {
    // 판단이 꺼진 회의(키·인증)에서 쥔 부름의 기다림이 끝난 뒤 온 말. 옛 길은 이 말을 받는 순간 앞 부름에 사과("NO_ANSWER")를 바로 말하고,
    // 그 바람에 이 말이 "미티가 방금 말한 뒤의 말"로 읽힌다. 입구는 이 말이 들어오기 전 상태로 가른다 (알려진 다름 한 가지, entry.test.ts)
    id: "edge:follow-expired-down",
    participants: ["기헌", "태은"],
    intensity: "mid",
    followMs: 20,
    holdMs: 60_000,
    setup: (m) => setHealth(m, "down", "auth", "시험: 판단 꺼짐"),
    lines: [
      { speaker: "태은", text: "이번 달 광고비 정리해요, 미티." },
      { speaker: "태은", text: "지난달 전환율이 얼마였죠?", waitMs: 40 },
    ],
  },
  {
    id: "edge:no-list",
    participants: [],
    intensity: "high",
    lines: [
      { speaker: "기헌", text: "오늘은 시장 조사부터 볼게요." },
      { speaker: "기헌", text: "자료는 어제 받은 거 그대로예요." },
      { speaker: "기헌", text: "근데 이건 어떻게 정리하죠?" }, // 여기서 목소리로 1:1이 된다
      { speaker: "기헌", text: "그럼 표로 만들어 볼까요?" },
      { speaker: "기헌", text: "미티야 조용히 해" }, // 참여자 목록이 없어 화면 확인
      { text: "미티야 조용히 해" }, // 화자 모름
    ],
  },
];
