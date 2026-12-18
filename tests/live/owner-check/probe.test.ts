// 담당 확인 규칙을 대본에 없는 말로 본다 (리뷰 1~4에 대한 확인, 모델 없음).
// 이 파일의 보기 줄은 새로 쓴 말이다. 역할 빈칸 대본(OG)이나 c02 판에서 따오지 않았고, 아래 "대본에 없는 말" 시험이 그것을 지킨다.
// 리뷰가 낸 시험 말(견적서, 리허설 "네.", "일단 A안으로 하자.", 받아쓰기로 끊긴 정하는 말, 다른 일에 붙은 "-ㄹ게요" 등)을 그대로 넣었다.
import fs from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { TRAIL } from "../../../src/lib/live/trail";
import { acks, agendaTalk, decides, ownerCheck, ownerSign, ownerSignAbout, ownerWaitStep, proposes, recordOwnersFor, selfClaim, TOGETHER } from "../../../src/lib/live/brain/owner-check";
import { OWNER_CHECK, ownerTally } from "../../../src/lib/live/brain/owner-check";
import { runScript, setupTeam, type Script, type Setup, type Step } from "../same-output/harness";

vi.mock("../../../src/server/live-store", async (orig) => {
  const real = await orig<typeof import("../../../src/server/live-store")>();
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

const P = ["김민수", "이서연", "박준호", "최하늘"];
const view = (texts: string[], task: string) => ({ lines: texts.map((text, i) => ({ id: i + 1, text })), task, participants: P, cards: [], recordOwners: [] });
const after = (texts: string[], from = 2) => texts.map((text, i) => ({ id: i + from, text }));

// 물어야 하는 자리: 정해졌고 담당이 없다
const ASK: [string, string[], string][] = [
  ["해야 하는 일 + 네", ["견적서는 이번 주 안에 업체에 보내야 돼요.", "네."], "견적서 업체에 보내기"],
  ["제안 + 네", ["리허설은 토요일에 한 번 하죠.", "네."], "리허설 토요일"],
  ["제안 + 맞장구 + 그쵸", ["리허설은 토요일에 한 번 하죠.", "음.", "그쵸, 토요일 괜찮아요."], "리허설 토요일"],
  ["일단 ~로 하자", ["일단 A안으로 하자."], "A안 진행"],
  ["오늘은 ~으로 ~하자", ["오늘은 이 버전으로 배포하자."], "이 버전 배포"],
  ["먼저 ~까지 ~해 보자", ["먼저 금요일까지 초안 써 보자."], "초안 작성"],
  ["받아쓰기로 끊긴 정하는 말", ["견적서는 금요일까지", "보내는 걸로 하자"], "견적서 보내기"],
  ["다른 일에 붙은 -ㄹ게요", ["견적서는 금요일까지 보내는 걸로 하자.", "아 잠깐 화면 공유할게요."], "견적서 보내기"],
  ["제가 보기엔", ["견적서는 금요일까지 보내는 걸로 하자.", "제가 보기엔 그게 맞아요."], "견적서 보내기"],
  ["우리가 늦으면", ["견적서 금요일까지 보내는 걸로 하자.", "우리가 늦으면 안 되니까."], "견적서 보내기"],
  ["다들 괜찮죠", ["견적서 금요일까지 보내는 걸로 하자.", "다들 괜찮죠?"], "견적서 보내기"],
  ["해야 하는 일 + 맞아요", ["발표 자료는 목요일 밤까지 공유 폴더에 넣어야 해요.", "맞아요."], "발표 자료 공유 폴더에 넣기"],
  ["해 두자", ["대관 신청은 이번 달 안에 해 두자."], "대관 신청"],
  ["~는 걸로 해요", ["홍보 영상은 다음 주 화요일까지 올리는 걸로 해요."], "홍보 영상 올리기"],
];
// 참아야 하는 자리: 담당이 있거나, 정한 일이 아니다
const HOLD: [string, string[], string, string][] = [
  ["바로 맡음", ["견적서 금요일까지 보내자.", "제가 할게요."], "견적서 보내기", "owner_named"],
  ["짧은 대답으로 맡음", ["대관 신청은 이번 달 안에 해 두자.", "네 그건 제가 할게요."], "대관 신청", "owner_named"],
  ["그 일과 겹치는 줄에서 맡음", ["회식 장소는 금요일까지 예약하자.", "회식 장소 예약은 제가 이따 전화해서 잡을게요."], "회식 장소 예약", "owner_named"],
  ["셋이서", ["회식 장소는 셋이서 알아보자."], "회식 장소", "together"],
  ["나중에 다시 정함", ["장비 대여는 나중에 다시 정하자."], "장비 대여 담당", "deferred"],
  ["아직 정하기엔", ["그건 아직 정하기엔 일러요."], "홍보 담당", "deferred"],
  ["이름", ["예산표는 박준호 씨가 맡아 주세요."], "예산표", "owner_named"],
  ["안건 꺼내기", ["오늘은 홍보 얘기부터 하자."], "홍보", "not_agreed"],
  ["안건 넘기기", ["그럼 다음 안건으로 넘어가죠."], "다음 안건", "not_agreed"],
  ["문제 말하기", ["회의실 와이파이가 자꾸 끊겨요."], "와이파이 문제", "not_agreed"],
  ["물음", ["포스터 인쇄비가 얼마였지?"], "포스터 인쇄비 확인", "not_agreed"],
];

describe("대본에 없는 말로 본 담당 확인", () => {
  for (const [name, lines, task] of ASK)
    it(`묻는다: ${name}`, () => {
      expect(ownerCheck(view(lines, task)).act).toBe("pass");
    });
  for (const [name, lines, task, code] of HOLD)
    it(`참는다: ${name}`, () => {
      expect(ownerCheck(view(lines, task))).toMatchObject({ act: "hold", code });
    });
  it("제안을 기다리다 맞장구는 안 세고 짧은 받음에서 푼다", () => {
    // 받음 뒤에 다른 말이 붙으면(사실 맞장구) 풀지 않는다. 다른 일을 맡는 말이 붙은 동의 줄에서도 풀지 않는다
    expect(ownerWaitStep(after(["맞아요. 작년에도 비가 왔었어요.", "장소는 강당이에요."]), P, "회식 금요일 저녁")).toEqual({ act: "hold", code: "not_agreed" });
    expect(ownerWaitStep(after(["좋아 그리고 현수막은 내가 맡을게", "현수막 크기는 크게."]), P, "회식 금요일 저녁")).toMatchObject({ act: "hold", code: "owner_named" });
    expect(ownerCheck(view(["회식은 금요일 저녁에 하죠."], "회식 금요일 저녁")).act).toBe("wait");
    expect(ownerWaitStep(after(["음.", "그쵸."]), P, "회식 금요일 저녁")).toEqual({ act: "release", code: "agreed", at: 3 });
    expect(ownerWaitStep(after(["네 근데 금요일은 안 돼요."]), P, "회식 금요일 저녁")).toEqual({ act: "wait", code: "proposal" });
    expect(ownerWaitStep(after(["네 그럼 그건 그렇고요.", "다음은 예산이요."]), P, "회식 금요일 저녁")).toEqual({ act: "hold", code: "not_agreed" });
  });
  it("말꼴 하나씩", () => {
    for (const t of ["네.", "그쵸, 그날 괜찮아요.", "맞아요.", "넵"]) expect(acks(t)).toBe(true);
    for (const t of ["네?", "네 근데 그건 어려워요.", "아니요.", "네 그건 그렇고요."]) expect(acks(t)).toBe(false);
    for (const t of ["오늘은 홍보 얘기부터 하자.", "자, 다음 안건.", "차례로 짚어 보자.", "오늘은 남은 일 정리하자."]) expect(agendaTalk(t)).toBe(true);
    for (const t of ["일단 A안으로 하자.", "먼저 금요일까지 초안 써 보자.", "우선 견적서를 보내자."]) {
      expect(agendaTalk(t)).toBe(false);
      expect(decides(t)).toBe(true);
    }
    for (const t of ["예산표는 수요일까지 고쳐야 돼요.", "그건 이번 주에 끝내야겠어요."]) expect(proposes(t)).toBe(true);
    for (const t of ["그거 확인해 봐야 돼요.", "회의실 와이파이가 자꾸 끊겨요."]) expect(proposes(t)).toBe(false);
    for (const t of ["그건 제 몫이에요.", "노트북은 내 거로 해."]) expect(selfClaim(t)).toBe(true);
    for (const t of ["둘이서 하자.", "다섯이 같이 가요.", "3명이서 나눠요."]) expect(TOGETHER.test(t)).toBe(true);
    for (const t of ["인터넷이 느려요.", "다들 괜찮죠?"]) expect(TOGETHER.test(t)).toBe(false);
    expect(ownerSign("제가 보기엔 그게 맞아요.", P)).toBeUndefined();
    expect(ownerSign("우리가 늦으면 안 되니까.", P)).toBeUndefined();
    expect(ownerSign("제가 금요일까지 보낼게요.", P)).toBe("owner_named");
    expect(ownerSign("그건 최하늘한테 부탁할게.", P)).toBe("owner_named");
    expect(ownerSign("견적서 양식은 제가 만들어 뒀어요.", P)).toBe("owner_named");
    // 주어 없는 "-ㄹ게요"는 약한 말: 그 일과 안 겹치고 짧은 대답도 아니면 담당으로 안 센다
    expect(ownerSign("아 잠깐 화면 공유할게요.", P)).toBe("owner_named");
    expect(ownerSignAbout({ id: 2, text: "아 잠깐 화면 공유할게요." }, "견적서 보내기", false, P)).toBeUndefined();
    expect(ownerSignAbout({ id: 2, text: "네, 그건 할게요." }, "견적서 보내기", false, P)).toBe("owner_named");
    for (const t of ["오늘은 다들 아홉 시까지 정문으로 와요.", "다들 우산 챙겨 와."]) expect(TOGETHER.test(t)).toBe(true);
    // 회의를 닫는 문장은 정하는 말이 아니다. 해야 하는 일을 묻는 말은 제안이 아니다
    for (const t of ["좋아, 오늘은 이만 마치자.", "자 여기까지 하자. 수고했어요."]) expect(decides(t)).toBe(false);
    expect(decides("견적서는 금요일까지 보내자. 오늘은 여기까지.")).toBe(true);
    expect(proposes("발표 순서도 정해야 하지 않아요?")).toBe(false);
  });
  it("기록의 담당은 그 일과 겹치는 기록만 센다", () => {
    const recs = [
      { owner: "이서연", status: "open", title: "부스 배치도 그리기", body: "" },
      { owner: "박준호", status: "open", title: "견적서 업체 발송", body: "" },
      { owner: "최하늘", status: "done", title: "견적서 양식 만들기", body: "" },
    ];
    expect(recordOwnersFor("견적서 업체에 보내기", recs)).toEqual(["박준호"]);
    expect(recordOwnersFor("홍보 영상 올리기", recs)).toEqual([]);
  });
});

// 이 파일의 보기 줄이 대본에 없는지 (대본에 맞춘 시험이 아니게)
describe("대본에 없는 말", () => {
  it("보기 줄은 tests/live/scenarios와 docs/agent/scenarios 어느 대본에도 없다", () => {
    const root = path.join(__dirname, "../../..");
    const dirs = ["tests/live/scenarios", "docs/agent/scenarios"].map((d) => path.join(root, d)).filter((d) => fs.existsSync(d));
    const norm = (t: string) => t.replace(/[\s.,!?~…]/g, "");
    const all = dirs.flatMap((d) => fs.readdirSync(d).filter((f) => f.endsWith(".md")).map((f) => norm(fs.readFileSync(path.join(d, f), "utf8"))));
    const probes = [...ASK.flatMap((x) => x[1]), ...HOLD.flatMap((x) => x[1])].filter((t) => norm(t).length >= 6);
    const found = probes.filter((t) => all.some((s) => s.includes(norm(t))));
    expect(found).toEqual([]);
  });
});

// 진짜 두뇌로 (가짜 watch): 리뷰 1의 네 자리. 끄면 셋을, 켜면 넷을 모두 묻는지
let setup: Setup;
beforeAll(async () => {
  setup = await setupTeam();
});
const say = (text: string, who: string): Step[] => [
  { say: text, who, after: 200 },
  { gap: 1500, after: 2500 },
];
const probeScript = (): Script => ({
  name: "g-owner-probe",
  title: "행사 준비 회의",
  participation: 5,
  participants: ["기헌", "준영", "태은", "지호"],
  agenda: [{ title: "견적", expected: ["담당자"] }],
  model: {
    watch: [
      { when: "#2 ", roles: [{ kind: "owner_gap", text: "견적서 업체에 보내기" }] },
      { when: "#7 ", roles: [{ kind: "owner_gap", text: "리허설 토요일에 하기" }] },
      { when: "#13 ", roles: [{ kind: "owner_gap", text: "일단 A안으로 시안 만들기" }] },
      { when: "#18 ", roles: [{ kind: "owner_gap", text: "서버 비용 정리해서 공유" }] },
    ],
  },
  steps: [
    ...say("견적서는 이번 주 안에 업체에 보내야 돼요.", "준영"),
    ...say("네.", "기헌"),
    ...say("그다음 포스터 얘기요.", "지호"),
    ...say("포스터는 색만 바꾸면 돼요.", "태은"),
    ...say("음 그렇네요.", "지호"),
    ...say("리허설은 토요일에 한 번 하죠.", "태은"),
    ...say("네.", "준영"),
    ...say("음.", "기헌"),
    ...say("그쵸, 토요일 괜찮아요.", "지호"),
    ...say("발표장은 강의실이에요.", "준영"),
    ...say("네 그럼 그건 그렇고요.", "기헌"),
    ...say("시안은 두 개 있어요.", "지호"),
    ...say("일단 A안으로 하자.", "기헌"),
    ...say("그리고 영상은 짧게요.", "태은"),
    ...say("배경음은 빼고요.", "준영"),
    ...say("자막은 넣고요.", "지호"),
    ...say("서버 비용은 금요일까지", "기헌"),
    ...say("정리해서 공유하는 걸로 하자", "기헌"),
    ...say("이따 화면 공유할게요.", "태은"),
    ...say("그럼 다음 거.", "준영"),
    ...say("오늘은 여기까지.", "기헌"),
    { end: true },
  ],
});
describe("진짜 두뇌로 본 리뷰 1의 네 자리 (가짜 watch)", () => {
  for (const mode of ["off", "on"] as const)
    it(mode, async () => {
      const was = { mode: OWNER_CHECK.mode, trail: TRAIL.on };
      OWNER_CHECK.mode = mode;
      TRAIL.on = false;
      try {
        const { meeting } = await runScript(probeScript(), setup);
        const made = meeting.cands.filter((c) => c.kind === "owner_gap").map((c) => c.uttId);
        if (mode === "on") {
          // 견적서는 2줄("네."), 리허설은 7줄("네."), A안은 13줄, 서버 비용은 18줄에서 후보를 만든다
          expect(made).toEqual([2, 7, 13, 18]);
          expect(ownerTally(meeting).pass).toBe(4);
        } else {
          expect(made.length).toBeGreaterThanOrEqual(3);
        }
      } finally {
        OWNER_CHECK.mode = was.mode;
        TRAIL.on = was.trail;
      }
    }, 60_000);
});
