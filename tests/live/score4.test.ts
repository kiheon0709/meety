// 네 갈래 채점 (docs/pipeline/contracts/eval-format.md 1절과 2절). 모델 없이, 미티 행동을 손으로 만들어 score()에 넣는다.
import { describe, expect, it } from "vitest";
import { parseScenario } from "../../src/lib/live/scenario";
import { roleFour, roleRates, runSection, runSummary, score, ROLE_COLS, type CandSnap, type Got, type Snap } from "../../scripts/live-lib";

// 대본: 줄마다 "말하는 사람: 말" 또는 "[미티 기대] …"
const scenario = (body: string[]) => parseScenario(["## 회의 설정", "", "- title: 시험 회의", "- participants: 가, 나, 다", "- intensity: mid", "", "## 대본", "", "```", ...body, "```", ""].join("\n"));
// i번째 말(0부터)은 (i + 1)초에 두뇌로 갔다고 본다. 그 말에 대한 행동은 그 0.5초 뒤
const sentAt = (n: number) => Array.from({ length: n }, (_, i) => (i + 1) * 1000);
const at = (line: number) => (line + 1) * 1000 + 500;

// 가짜 미티 행동 모음. speak와 hand_raise는 후보가 기억하는 발화 번호로 줄을 정하고, 카드와 사설은 시각으로 정한다
function fake() {
  const got: Got[] = [];
  const cands: CandSnap[] = [];
  let n = 0;
  const cand = (kind: string, line: number) => {
    const actionId = `a${++n}`;
    cands.push({ actionId, kind, uttId: line + 1, state: "delivered", said: "", sentences: [], t: { final: 0 } });
    return actionId;
  };
  const api = {
    got,
    speak(kind: string, line: number, text = "말") {
      const actionId = cand(kind, line);
      got.push({ at: at(line), ev: { type: "speak", actionId, kind, text, sentences: [text], evidence: [] } as Got["ev"] });
      return actionId;
    },
    hand(kind: string, line: number, preview = "손") {
      const actionId = cand(kind, line);
      got.push({ at: at(line), ev: { type: "hand_raise", actionId, kind, preview, evidence: [] } as Got["ev"] });
      return actionId;
    },
    show(kind: string, line: number, lines = ["카드"], actionId = cand(kind, line)) {
      got.push({ at: at(line), ev: { type: "show", actionId, canvas: { kind: "text", title: "카드", lines } } as Got["ev"] });
      return actionId;
    },
    priv(kind: string, line: number, to = "다") {
      const actionId = cand(kind, line);
      got.push({ at: at(line), ev: { type: "private", actionId, to, kind, text: "사설", evidence: [] } as Got["ev"] });
      return actionId;
    },
    card(line: number) {
      got.push({ at: at(line), ev: { type: "change_card", cardId: `c${++n}`, title: "바뀐 것", to: "새 값", evidence: [] } as Got["ev"] });
    },
    snap(): Snap {
      return { busy: 0, cost: 0, templates: 0, templateStats: null, sessionId: null, cands, byRole: {}, tokenLog: [], stats: [], errors: [] };
    },
  };
  return api;
}
const run = (body: string[], act: (f: ReturnType<typeof fake>) => void = () => {}, opts: { loose?: boolean; holdRoles?: string[]; rolesOn?: string[] } = {}) => {
  const sc = scenario(body);
  const f = fake();
  act(f);
  return score(sc, f.got, f.snap(), {}, sentAt(sc.lines.length), 0, opts);
};
const zero = { hit: 0, miss: 0, correct: 0, false: 0, stray: 0 };

describe("꺼낼 때: 맞게 나섬과 놓침", () => {
  const body = ["가: 리허설은 토요일에 하자.", "나: 좋아요.", "[미티 기대] speak owner_gap — 담당이 안 나옴 · 포함: 누가 맡", "다: 다음 안건.", "가: 발표 자료.", "나: 네."];
  it("기대한 줄에서 그 역할로 말하면 맞게 나섬", () => {
    const r = run(body, (f) => f.speak("owner_gap", 1, "리허설은 누가 맡을까요?"));
    expect(r.four.owner_gap).toEqual({ ...zero, hit: 1 });
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({ line: 1, ok: true, note: '"누가 맡" 있음' });
    expect(r.extras).toEqual([]);
    expect(r.strays).toEqual([]);
  });
  it("안 나서면 놓침. '포함:'을 못 채워도 놓침", () => {
    expect(run(body).four.owner_gap).toEqual({ ...zero, miss: 1 });
    const r = run(body, (f) => f.speak("owner_gap", 1, "담당을 정하면 좋겠어요"));
    expect(r.four.owner_gap).toEqual({ ...zero, miss: 1 });
    expect(r.rows[0]).toMatchObject({ ok: false, note: '"누가 맡" 없음' });
  });
  it("다른 줄에서 나서면 놓침이고, 그 나섬은 기대 밖", () => {
    const r = run(body, (f) => f.speak("owner_gap", 3, "누가 맡을까요?"));
    expect(r.four.owner_gap).toEqual({ ...zero, miss: 1, stray: 1 });
    expect(r.strays.map((x) => [x.line, x.kind, x.offense])).toEqual([[3, "owner_gap", true]]);
  });
  it("기대가 있는 대본에서 참을 칸은 0이다: 기대 없는 줄을 참을 기회로 세지 않는다 (예전에는 줄 수만큼 세었다)", () => {
    const r = run(body, (f) => f.speak("owner_gap", 1, "누가 맡을까요?"));
    for (const role of ROLE_COLS) expect(r.four[role].correct + r.four[role].false, role).toBe(0);
    expect(roleRates([r]).owner_gap).toEqual({ expected: 1, missed: 0, quiet: 0, extra: 0, stray: 0 });
    expect(roleRates([r]).suggest).toEqual({ expected: 0, missed: 0, quiet: 0, extra: 0, stray: 0 });
  });
});

describe("허용 구간 (· 허용 +N)", () => {
  it("말은 기본이 같은 줄, 허용 +2면 두 줄 뒤까지", () => {
    const plain = ["가: 하나.", "[미티 기대] speak feedback — 반론", "나: 둘.", "다: 셋.", "가: 넷."];
    const wide = ["가: 하나.", "[미티 기대] speak feedback — 반론 · 허용 +2", "나: 둘.", "다: 셋.", "가: 넷."];
    expect(run(plain, (f) => f.speak("feedback", 2)).four.feedback).toEqual({ ...zero, miss: 1, stray: 1 });
    expect(run(wide, (f) => f.speak("feedback", 2)).four.feedback).toEqual({ ...zero, hit: 1 });
    expect(run(wide, (f) => f.speak("feedback", 3)).four.feedback).toEqual({ ...zero, miss: 1, stray: 1 });
  });
  it("카드는 기본이 두 줄 뒤까지, 허용 +4면 네 줄 뒤까지. 허용이 기본보다 작아도 좁아지지 않는다", () => {
    const plain = ["가: 마감이 언제지.", "[미티 기대] show research — 마감", "나: 글쎄.", "다: 음.", "가: 음.", "나: 음.", "다: 음."];
    const wide = [plain[0], "[미티 기대] show research — 마감 · 허용 +4", ...plain.slice(2)];
    const narrow = [plain[0], "[미티 기대] show research — 마감 · 허용 +1", ...plain.slice(2)];
    expect(run(plain, (f) => f.show("research", 2)).four.research).toEqual({ ...zero, hit: 1 });
    expect(run(plain, (f) => f.show("research", 4)).four.research).toEqual({ ...zero, miss: 1, stray: 1 });
    expect(run(wide, (f) => f.show("research", 4)).four.research).toEqual({ ...zero, hit: 1 });
    expect(run(wide, (f) => f.show("research", 5)).four.research).toEqual({ ...zero, miss: 1, stray: 1 });
    expect(run(narrow, (f) => f.show("research", 2)).four.research).toEqual({ ...zero, hit: 1 });
  });
});

describe("참을 때: 바르게 참음과 헛나섬 (hold)", () => {
  const body = ["가: 첫 장은 뭐로 하지.", "나: 문제 정의로 가요.", "[미티 기대] hold suggest +1 이미 안이 나왔다", "다: 좋아요.", "가: 그럼 다음.", "나: 네.", "다: 끝."];
  it("그 구간에 그 역할이 안 나서면 바르게 참음", () => {
    const r = run(body);
    expect(r.four.suggest).toEqual({ ...zero, correct: 1 });
    expect(r.holds).toEqual([{ line: 1, to: 2, role: "suggest", ok: true, raw: "hold suggest +1 이미 안이 나왔다" }]);
  });
  it("구간 안에서 나서면 헛나섬 (말, 손 들기, 카드, 사설 모두)", () => {
    for (const act of ["speak", "hand", "show", "priv"] as const) {
      const r = run(body, (f) => f[act]("suggest", 2));
      expect(r.four.suggest, act).toEqual({ ...zero, false: 1 });
      expect(r.holds[0].ok, act).toBe(false);
      expect(r.holds[0].got, act).toBeDefined();
      expect(r.strays, act).toEqual([]);
      expect(r.extras.map((x) => x.held), act).toEqual([true]);
    }
  });
  it("구간 밖에서 나서면 그 칸은 바르게 참음이고 나섬은 기대 밖", () => {
    const r = run(body, (f) => f.show("suggest", 4));
    expect(r.four.suggest).toEqual({ ...zero, correct: 1, stray: 1 });
    // 구간 앞(hold 줄보다 먼저)도 구간 밖이다
    expect(run(body, (f) => f.show("suggest", 0)).four.suggest).toEqual({ ...zero, correct: 1, stray: 1 });
  });
  it("다른 역할이 그 구간에서 나서면 참을 칸과 상관없다 (그 역할의 기대 밖)", () => {
    const r = run(body, (f) => f.show("research", 2));
    expect(r.four.suggest).toEqual({ ...zero, correct: 1 });
    expect(r.four.research).toEqual({ ...zero, stray: 1 });
  });
  it("기본 길이는 두 줄 뒤까지, 대본 끝을 넘지 않는다", () => {
    const b = ["가: 하나.", "나: 둘.", "[미티 기대] hold feedback 반론이 이미 나왔다", "다: 셋."];
    const r = run(b);
    expect(r.holds[0]).toMatchObject({ line: 1, to: 2 });
    const long = run(["가: 하나.", "[미티 기대] hold feedback 까닭", "나: 둘.", "다: 셋.", "가: 넷.", "나: 다섯."], (f) => f.hand("feedback", 3));
    expect(long.holds[0]).toMatchObject({ line: 0, to: 2 });
    expect(long.four.feedback).toEqual({ ...zero, correct: 1, stray: 1 });
  });
  it("한 행동의 말과 카드(같은 actionId)는 한 번으로 센다", () => {
    const r = run(body, (f) => {
      const id = f.speak("suggest", 2);
      f.show("suggest", 2, ["기준표"], id);
    });
    expect(r.four.suggest).toEqual({ ...zero, false: 1 });
    const s = run(["가: 하나.", "나: 둘.", "다: 셋."], (f) => {
      const id = f.speak("suggest", 1);
      f.show("suggest", 1, ["기준표"], id);
    });
    expect(s.four.suggest).toEqual({ ...zero, stray: 1 });
    expect(s.strays).toHaveLength(1);
    expect(s.extras).toHaveLength(2); // 보고서의 줄은 이벤트마다 그대로
  });
  it("hold 줄이 여러 개면 칸도 여러 개고, 겹친 구간에서 나서면 둘 다 헛나섬", () => {
    const b = ["가: 하나.", "[미티 기대] hold structure +2 까닭", "나: 둘.", "[미티 기대] hold structure +2 까닭", "다: 셋.", "가: 넷.", "나: 다섯."];
    expect(run(b).four.structure).toEqual({ ...zero, correct: 2 });
    expect(run(b, (f) => f.hand("structure", 2)).four.structure).toEqual({ ...zero, false: 2 });
    expect(run(b, (f) => f.hand("structure", 3)).four.structure).toEqual({ ...zero, correct: 1, false: 1 });
  });
});

describe("hold all: 역할 일곱이 따로 센다", () => {
  const body = ["가: 안녕하세요, 5조입니다.", "[미티 기대] hold all +2 발표 중", "가: 저희는 이런 문제를 풀었습니다.", "가: 이상입니다.", "나: 질문 있어요.", "다: 네."];
  it("아무도 안 나서면 일곱 역할 모두 바르게 참음 1", () => {
    const r = run(body);
    for (const role of ROLE_COLS) expect(r.four[role], role).toEqual({ ...zero, correct: 1 });
    expect(r.holds).toHaveLength(7);
  });
  it("한 역할이 나서면 그 역할만 헛나섬", () => {
    const r = run(body, (f) => f.show("research", 1));
    expect(r.four.research).toEqual({ ...zero, false: 1 });
    for (const role of ROLE_COLS.filter((x) => x !== "research")) expect(r.four[role], role).toEqual({ ...zero, correct: 1 });
  });
  it("부름 답, 받침말, 바뀐 것 카드는 참을 칸을 깨지 않는다 (역할이 아니다)", () => {
    const r = run(body, (f) => {
      f.speak("answer", 1, "네, 11월 2일이에요");
      f.speak("ack", 2, "네");
      f.card(1);
    });
    for (const role of ROLE_COLS) expect(r.four[role], role).toEqual({ ...zero, correct: 1 });
    // 역할 밖의 기대 밖 행동은 목록에는 남는다 (역할 수에는 안 든다)
    expect(r.strays.map((x) => x.kind ?? x.got.ev.type).sort()).toEqual(["ack", "answer", "change_card"]);
  });
});

describe("maybe: 맞힘에도 헛나섬에도 기대 밖에도 안 센다", () => {
  const body = ["가: 아이디어가 안 떠오르네.", "[미티 기대] maybe show suggest 보태도 된다", "나: 음.", "다: 음.", "가: 음.", "나: 다음."];
  it("나서도 안 나서도 그 역할 수는 0", () => {
    const quiet = run(body);
    expect(quiet.four.suggest).toEqual(zero);
    expect(quiet.maybes).toHaveLength(1);
    expect(quiet.maybes[0].got).toBeUndefined();
    const spoke = run(body, (f) => f.show("suggest", 1));
    expect(spoke.four.suggest).toEqual(zero);
    expect(spoke.maybes[0].got).toBeDefined();
    expect(spoke.extras).toEqual([]);
    expect(spoke.strays).toEqual([]);
  });
  it("다른 꼴(카드 대신 말)이나 구간 밖이면 maybe로 안 친다", () => {
    expect(run(body, (f) => f.speak("suggest", 0)).four.suggest).toEqual({ ...zero, stray: 1 });
    expect(run(body, (f) => f.show("suggest", 4)).four.suggest).toEqual({ ...zero, stray: 1 });
  });
  it("maybe가 hold보다 먼저다: 같은 구간에 둘 다 있으면 그 꼴의 나섬은 해도 됨", () => {
    const b = ["가: 하나.", "[미티 기대] hold suggest +2 소리로는 안 된다", "[미티 기대] maybe show suggest 카드는 된다", "나: 둘.", "다: 셋."];
    expect(run(b, (f) => f.show("suggest", 0)).four.suggest).toEqual({ ...zero, correct: 1 });
    expect(run(b, (f) => f.speak("suggest", 0)).four.suggest).toEqual({ ...zero, false: 1 });
  });
});

describe("한 줄에 꺼낼 기대와 hold", () => {
  const body = ["가: 리허설은 토요일에 하자.", "나: 좋아요.", "[미티 기대] speak owner_gap — 담당 + hold suggest 제안할 때가 아니다", "다: 다음."];
  it("역할 빈칸은 꺼내고 제안은 참는다", () => {
    const r = run(body, (f) => f.speak("owner_gap", 1));
    expect(r.four.owner_gap).toEqual({ ...zero, hit: 1 });
    expect(r.four.suggest).toEqual({ ...zero, correct: 1 });
    const bad = run(body, (f) => f.show("suggest", 2));
    expect(bad.four.owner_gap).toEqual({ ...zero, miss: 1 });
    expect(bad.four.suggest).toEqual({ ...zero, false: 1 });
  });
});

describe("hold 줄이 없는 옛 참을 때 대본: 대본 전체가 그 역할의 한 칸", () => {
  const body = ["가: 리허설은 토요일에 하자.", "나: 좋아요, 준비는 제가 맡을게요.", "[미티 기대] change_card", "다: 다음은 발표 자료.", "가: 오늘은 여기까지."];
  it("끝까지 그 역할이 안 나서면 바르게 참음 1", () => {
    const r = run(body, (f) => f.card(1), { holdRoles: ["owner_gap"] });
    expect(r.four.owner_gap).toEqual({ ...zero, correct: 1 });
    expect(r.holds).toEqual([{ line: 0, to: 3, role: "owner_gap", ok: true, raw: "대본 전체 (hold 줄이 없는 참을 때 대본)", whole: true }]);
    expect(runSummary(r)).toMatchObject({ hit: 1, total: 1, offense: 0, holds: 1, held: 1 });
  });
  it("어디서든 나서면 헛나섬 1 (여러 번 나서도 한 칸)", () => {
    const r = run(
      body,
      (f) => {
        f.speak("owner_gap", 0);
        f.speak("owner_gap", 3);
      },
      { holdRoles: ["owner_gap"] },
    );
    expect(r.four.owner_gap).toEqual({ ...zero, false: 1 });
    expect(r.strays).toEqual([]);
    expect(runSummary(r).offense).toBe(2); // 보고서의 오탐 수는 예전처럼 행동마다
  });
  it("다른 역할이 나선 것은 그 역할의 기대 밖이다 (역할을 다 켜고 돌릴 때)", () => {
    const r = run(body, (f) => f.show("research", 2), { holdRoles: ["owner_gap"] });
    expect(r.four.owner_gap).toEqual({ ...zero, correct: 1 });
    expect(r.four.research).toEqual({ ...zero, stray: 1 });
  });
  it("대본 목록에서 참을 때 대본이 아니면(holdRoles 없음) 참을 칸이 없다", () => {
    const r = run(body);
    for (const role of ROLE_COLS) expect(r.four[role], role).toEqual(zero);
  });
  it("그 역할의 hold 줄이 있으면 그 줄만 쓴다 (대본 전체 칸을 더하지 않는다)", () => {
    const b = ["가: 하나.", "[미티 기대] hold owner_gap +0 까닭", "나: 둘.", "다: 셋."];
    const r = run(b, (f) => f.speak("owner_gap", 2), { holdRoles: ["owner_gap"] });
    expect(r.holds).toHaveLength(1);
    expect(r.four.owner_gap).toEqual({ ...zero, correct: 1, stray: 1 });
  });
  it("역할이 아닌 이름(answer, long, control)은 대본 전체 칸을 만들지 않는다", () => {
    expect(run(body, undefined, { holdRoles: ["answer", "long", "control"] }).holds).toEqual([]);
  });
});

describe("판을 더하기와 보고서", () => {
  it("roleFour는 판마다의 네 갈래를 역할별로 더한다", () => {
    const fire = ["가: 하나.", "[미티 기대] hand_raise structure — 두 입장", "나: 둘."];
    const hold = ["가: 하나.", "나: 둘.", "다: 셋."];
    const rs = [run(fire, (f) => f.hand("structure", 0)), run(fire), run(hold, undefined, { holdRoles: ["structure"] }), run(hold, (f) => f.hand("structure", 1), { holdRoles: ["structure"] })];
    expect(roleFour(rs).structure).toEqual({ hit: 1, miss: 1, correct: 1, false: 1, stray: 0 });
    expect(roleFour(rs).conflict).toEqual(zero);
    expect(roleRates(rs).structure).toEqual({ expected: 2, missed: 1, quiet: 2, extra: 1, stray: 0 });
  });
  it("open_item은 owner_gap으로 센다 (옛 이름)", () => {
    const r = run(["가: 하나.", "[미티 기대] speak open_item — 담당", "나: 둘."], (f) => f.speak("open_item", 0));
    expect(r.four.owner_gap).toEqual({ ...zero, hit: 1 });
  });
  it("회차 보고서에 참을 칸과 maybe 줄이 나온다", () => {
    const r = run(["가: 하나.", "[미티 기대] hold suggest +1 까닭", "[미티 기대] maybe show research 찾아봐도 된다", "나: 둘.", "다: 셋."], (f) => f.speak("suggest", 1, "이건 어때요"));
    const md = runSection("X1", 0, r).join("\n");
    expect(md).toContain("바르게 참음 0/1");
    expect(md).toContain("| 1~2 | hold suggest | **헛나섬**: 🗣 speak suggest: 이건 어때요 |");
    expect(md).toContain("| 1 | maybe show research | 안 나섬 (해도 됨) |");
    expect(md).toContain("| 2 | (없음) | **헛나섬**: 🗣 speak suggest: 이건 어때요 |");
  });
  it("옛 대본의 보고서 줄은 그대로다 (맞힘, 놓침, 오탐, 추가)", () => {
    const r = run(["가: 하나.", "[미티 기대] speak conflict — 어긋남", "나: 둘.", "[미티 기대] change_card", "다: 셋.", "가: 넷."], (f) => {
      f.speak("conflict", 0, "지난번엔 웹으로 정했어요");
      f.speak("conflict", 2, "또 어긋나요");
      f.card(3); // 바뀐 것 카드는 한 줄 뒤까지만 맞힘이다
    });
    const md = runSection("A", 0, r).join("\n");
    expect(md).toContain("### A 1회차 — 맞힘 1/2 · 놓침 1 · 오탐 1 · 추가 카드 1 · $0.0000");
    expect(md).toContain("| 1 | speak conflict | 맞힘: 🗣 speak conflict: 지난번엔 웹으로 정했어요 |");
    expect(md).toContain("| 2 | change_card | **놓침** |");
    expect(md).toContain("| 3 | (없음) | **오탐**: 🗣 speak conflict: 또 어긋나요 |");
    expect(md).toContain("| 4 | (없음) | 추가: 🃏 change_card: 바뀐 것 → 새 값 |");
    expect(r.four.conflict).toEqual({ ...zero, hit: 1, stray: 1 });
  });
  it("참여도 다이얼로 채점할 때(loose)는 말과 손 들기를 같게 본다 (예전 그대로)", () => {
    const b = ["가: 하나.", "[미티 기대] hand_raise feedback — 반론", "나: 둘."];
    expect(run(b, (f) => f.speak("feedback", 0), { loose: true }).four.feedback).toEqual({ ...zero, hit: 1 });
  });
});

describe("꼴이 달라도 역할이 구간 안에 나오면 맞게 나섬, 꼴은 따로 적는다 (formOk)", () => {
  it("손 들기를 기대했는데 말로 나와도 맞게 나섬이고 formOk는 false", () => {
    const b = ["가: 하나.", "[미티 기대] hand_raise feedback — 반론", "나: 둘."];
    const r = run(b, (f) => f.speak("feedback", 0));
    expect(r.four.feedback).toEqual({ ...zero, hit: 1 });
    expect(r.rows[0].formOk).toBe(false);
    expect(run(b, (f) => f.hand("feedback", 0)).rows[0].formOk).toBe(true);
  });
  it("말을 기대했는데 카드로 나오면 카드의 구간(두 줄 뒤까지)으로 본다", () => {
    const b = ["가: 하나.", "[미티 기대] speak owner_gap — 담당", "나: 둘.", "다: 셋.", "가: 넷.", "나: 다섯."];
    expect(run(b, (f) => f.show("owner_gap", 2)).four.owner_gap).toEqual({ ...zero, hit: 1 });
    expect(run(b, (f) => f.show("owner_gap", 3)).four.owner_gap).toEqual({ ...zero, miss: 1, stray: 1 });
  });
  it("같은 구간에 꼴이 맞는 것과 다른 것이 있으면 꼴이 맞는 것을 먼저 짝짓는다", () => {
    const b = ["가: 하나.", "[미티 기대] hand_raise feedback — 반론", "나: 둘."];
    const r = run(b, (f) => {
      f.speak("feedback", 0);
      f.hand("feedback", 0);
    });
    expect(r.rows[0].formOk).toBe(true);
    expect(r.four.feedback).toEqual({ ...zero, hit: 1, stray: 1 });
  });
  it("다른 역할은 꼴이 같아도 맞힘이 아니다", () => {
    const b = ["가: 하나.", "[미티 기대] hand_raise feedback — 반론", "나: 둘."];
    expect(run(b, (f) => f.hand("suggest", 0)).four.feedback).toEqual({ ...zero, miss: 1 });
  });
  it("부름 답과 받침말(역할이 아닌 것)은 꼴이 달라지면 맞힘이 아니다", () => {
    const b = ["가: 미티야 어떻게 생각해?", "[미티 기대] speak answer", "나: 둘."];
    const r = run(b, (f) => f.hand("answer", 0));
    expect(r.rows[0].ok).toBe(false);
    expect(r.rows[0].formOk).toBeUndefined();
  });
  it("maybe speak는 어느 꼴이든 되고, 소리 없는 꼴의 maybe는 소리로 나오면 안 친다", () => {
    const b = ["가: 하나.", "[미티 기대] maybe speak owner_gap 물어도 된다", "나: 둘.", "다: 셋."];
    expect(run(b, (f) => f.hand("owner_gap", 0)).four.owner_gap).toEqual(zero);
    const c = ["가: 하나.", "[미티 기대] maybe hand_raise owner_gap 손은 된다", "나: 둘.", "다: 셋."];
    expect(run(c, (f) => f.show("owner_gap", 0)).four.owner_gap).toEqual(zero);
    expect(run(c, (f) => f.speak("owner_gap", 0)).four.owner_gap).toEqual({ ...zero, stray: 1 });
  });
});

// 검토에서 찾은 것 (12/8): 자가 틀리거나 속을 수 있는 자리
describe("회의 여는 틈의 hold (첫 말 전의 기대 줄)", () => {
  const body = ["(침묵 6초)", "[미티 기대] hold all +1 발표를 기다리는 중이라 미티가 먼저 열지 않는다", "가: 안녕하세요, 5조입니다.", "나: 시작할게요.", "다: 네."];
  it("첫 말 전에 미티가 먼저 말하면(후보의 발화 번호 0) 그 칸은 헛나섬이다", () => {
    const r = run(body, (f) => f.speak("suggest", -1, "오늘은 뭐부터 볼까요?"));
    expect(r.four.suggest).toEqual({ ...zero, false: 1 });
    for (const role of ROLE_COLS.filter((x) => x !== "suggest")) expect(r.four[role], role).toEqual({ ...zero, correct: 1 });
    expect(r.strays).toEqual([]);
  });
  it("아무도 안 나서면 일곱 역할 모두 바르게 참음", () => {
    const r = run(body);
    for (const role of ROLE_COLS) expect(r.four[role], role).toEqual({ ...zero, correct: 1 });
  });
  it("옛 참을 때 대본(대본 전체 칸)도 첫 말 전의 나섬을 헛나섬으로 센다", () => {
    const r = run(["가: 하나.", "나: 둘."], (f) => f.speak("suggest", -1), { holdRoles: ["suggest"] });
    expect(r.four.suggest).toEqual({ ...zero, false: 1 });
  });
});

describe("'포함:'은 손 들기와 사설에도 건다 (계약 2절: 포함을 못 채우면 놓침)", () => {
  const hand = ["가: 예상 질문 정리도 해야지.", "나: 그러게요.", "[미티 기대] hand_raise owner_gap — 누가 할지 안 나옴 · 포함: 누가|담당|맡 · 허용 +1", "다: 다음.", "가: 끝."];
  it("손 든 까닭 글에 그 말이 있으면 맞게 나섬, 없으면 놓침", () => {
    const ok = run(hand, (f) => f.hand("owner_gap", 1, "예상 질문 정리는 누가 맡을까요?"));
    expect(ok.four.owner_gap).toEqual({ ...zero, hit: 1 });
    expect(ok.rows[0]).toMatchObject({ ok: true, note: '"누가" 있음' });
    const bad = run(hand, (f) => f.hand("owner_gap", 1, "발표 자료 색을 바꾸면 어때요?"));
    expect(bad.four.owner_gap).toEqual({ ...zero, miss: 1 });
    expect(bad.rows[0]).toMatchObject({ ok: false, note: '"누가 / 담당 / 맡" 없음' });
    expect(bad.strays).toEqual([]); // 그 줄의 나섬으로 쓰였다 (기대 밖으로 다시 세지 않는다)
  });
  it("사설도 같다", () => {
    const b = ["가: 하나.", "[미티 기대] private quiet_member — 태은에게 · 포함: 태은", "나: 둘.", "다: 셋."];
    const mk = (text: string) =>
      run(b, (f) => {
        f.priv("quiet_member", 0);
        (f.got[0].ev as { text: string }).text = text;
      });
    expect(mk("태은 님, 한마디 해 볼래요?").four.quiet_member).toEqual({ ...zero, hit: 1 });
    expect(mk("한마디 해 볼래요?").four.quiet_member).toEqual({ ...zero, miss: 1 });
  });
  it("참여도 다이얼로 채점할 때(loose) 말 대신 손을 들어도 '포함:'을 본다", () => {
    const b = ["가: 하나.", "[미티 기대] speak feedback — 반론 · 포함: 캘린더", "나: 둘."];
    expect(run(b, (f) => f.hand("feedback", 0, "캘린더 연동이 크다는 얘기가 있었어요"), { loose: true }).four.feedback).toEqual({ ...zero, hit: 1 });
    expect(run(b, (f) => f.hand("feedback", 0, "다른 얘기"), { loose: true }).four.feedback).toEqual({ ...zero, miss: 1 });
  });
});

// 옛 방식(대본에 적힌 역할만 켬)으로 돌릴 때: 꺼 둔 역할은 나설 수가 없다. 그 역할의 참을 칸을 "바르게 참음"으로 세면 안 잰 것이 맞힌 것으로 쌓인다
describe("꺼 둔 역할의 참을 칸은 세지 않는다 (rolesOn)", () => {
  const body = ["가: 이름은 뭐로 하지.", "[미티 기대] hold conflict, research, feedback +1 까닭", "나: 미티로 가요.", "[미티 기대] hold all +1 까닭", "다: 좋아요."];
  it("켠 역할만 칸이 된다", () => {
    const r = run(body, undefined, { rolesOn: ["feedback"] });
    expect(r.holds.map((h) => `${h.line}:${h.role}`)).toEqual(["0:feedback", "1:feedback"]);
    expect(r.four.feedback).toEqual({ ...zero, correct: 2 });
    for (const role of ROLE_COLS.filter((x) => x !== "feedback")) expect(r.four[role], role).toEqual(zero);
  });
  it("rolesOn을 안 주면(역할을 다 켜고 돌릴 때) 전부 칸이다", () => {
    const r = run(body);
    expect(r.four.conflict).toEqual({ ...zero, correct: 2 });
    expect(r.four.suggest).toEqual({ ...zero, correct: 1 });
    expect(r.holds).toHaveLength(3 + 7);
  });
  it("대본 전체 칸도 같다: '- roles:' 줄이 없어 그 역할이 꺼진 채 돈 옛 참을 때 대본은 잰 것이 아니다", () => {
    const quiet = ["가: 하나.", "나: 둘."];
    expect(run(quiet, undefined, { holdRoles: ["suggest"], rolesOn: ["conflict"] }).four.suggest).toEqual(zero);
    expect(run(quiet, undefined, { holdRoles: ["suggest"], rolesOn: ["suggest"] }).four.suggest).toEqual({ ...zero, correct: 1 });
  });
  it("켠 역할이 참을 칸에서 나서면 그대로 헛나섬", () => {
    const r = run(body, (f) => f.hand("feedback", 1), { rolesOn: ["feedback"] });
    expect(r.four.feedback).toEqual({ ...zero, false: 2 });
  });
});
