import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { parseScenario } from "../../src/lib/live/scenario";

describe("시나리오 대본 읽기", () => {
  it("A: 설정·대본·기대를 읽는다", () => {
    const s = parseScenario(fs.readFileSync("docs/agent/scenarios/A-meeting.md", "utf8"));
    expect(s.participants).toEqual(["기헌", "준영", "태은", "지호"]);
    expect(s.intensity).toBe("high");
    expect(s.agenda).toEqual([
      { title: "시연 영상 구성", expected: ["장면 순서 확정"] },
      { title: "디스코드 연동 범위", expected: ["이번에 만들 범위 결정"] },
      { title: "리허설", expected: ["날짜", "담당자"] },
    ]);
    expect(s.lines).toHaveLength(11);
    const ex = s.lines.flatMap((l, i) => l.expects.map((e) => `${i}:${e.type}:${e.kind ?? ""}`));
    expect(ex).toEqual(["2:change_card:", "3:speak:conflict", "4:settings:low", "4:speak:ack", "6:change_card:", "7:hand_raise:conflict", "10:checklist:"]);
    const cl = s.lines[10].expects[0];
    expect(cl.statuses).toEqual(["done", "done", "done", "no_owner"]);
    expect(cl.raised).toBe(1);
  });

  it("B: 한 줄 agenda와 docIds", () => {
    const s = parseScenario(fs.readFileSync("docs/agent/scenarios/B-presentation.md", "utf8"));
    expect(s.agenda).toEqual([{ title: "발표", expected: [] }]);
    expect(s.wantsDocs).toBe(true);
    expect(s.participants).toEqual(["기헌"]);
    const ex = s.lines.flatMap((l, i) => l.expects.map((e) => `${i}:${e.type}:${e.kind ?? ""}`));
    expect(ex).toEqual(["2:speak:conflict", "3:settings:low", "3:speak:ack", "4:hand_raise:conflict"]);
  });
});

describe("기대 줄의 덧붙임", () => {
  it("'포함:'은 대사에 있어야 할 말 (여러 개면 하나라도)", async () => {
    const { parseExpect } = await import("../../src/lib/live/scenario");
    expect(parseExpect("speak answer — 포함: 11월 2일|11/2")[0]).toMatchObject({ type: "speak", kind: "answer", mustInclude: ["11월 2일", "11/2"] });
    expect(parseExpect("speak conflict — 제출은 11/2. 자료 근거")[0]).toMatchObject({ needsDoc: true });
  });
});

// 계약(docs/pipeline/contracts/eval-format.md 1절)에서 더한 기대 줄: hold, hold all, maybe, "· 허용 +N"
describe("기대 줄: 참을 칸(hold), 나서도 되는 칸(maybe), 허용 구간", () => {
  it("hold <kind>[, <kind>…] [+N] 까닭", async () => {
    const { parseExpectLine, HOLD_SPAN } = await import("../../src/lib/live/scenario");
    const a = parseExpectLine("hold suggest — 이미 안이 나왔다");
    expect(a.expects).toEqual([]);
    expect(a.maybes).toEqual([]);
    expect(a.holds).toEqual([{ kinds: ["suggest"], span: HOLD_SPAN, raw: "hold suggest — 이미 안이 나왔다" }]);
    expect(HOLD_SPAN).toBe(2);
    const b = parseExpectLine("hold owner_gap, research +4 담당이 정해졌다");
    expect(b.holds[0]).toMatchObject({ kinds: ["owner_gap", "research"], span: 4 });
    expect(parseExpectLine("hold feedback,structure+0").holds[0]).toMatchObject({ kinds: ["feedback", "structure"], span: 0 });
  });

  it("hold all [+N]은 역할 일곱 모두", async () => {
    const { parseExpectLine, SLOT_ROLES } = await import("../../src/lib/live/scenario");
    const h = parseExpectLine("hold all +3 발표 중").holds[0];
    expect(h).toMatchObject({ all: true, span: 3 });
    expect(h.kinds).toEqual(SLOT_ROLES);
    expect([...SLOT_ROLES].sort()).toEqual(["conflict", "feedback", "owner_gap", "quiet_member", "research", "structure", "suggest"]);
  });

  it("hold의 까닭 글에 든 낱말(ack, change_card, speak …)은 기대로 읽지 않는다", async () => {
    const { parseExpectLine, parseExpect } = await import("../../src/lib/live/scenario");
    const p = parseExpectLine("hold all +2 받침말 ack과 change_card는 나와도 된다. speak suggest는 안 된다");
    expect(p.expects).toEqual([]);
    expect(p.holds).toHaveLength(1);
    expect(parseExpect("hold conflict 팀이 다시 열자고 했다")).toEqual([]);
  });

  it("maybe <type> <kind>", async () => {
    const { parseExpectLine } = await import("../../src/lib/live/scenario");
    const p = parseExpectLine("maybe show suggest — 아이디어를 보태도 된다");
    expect(p.expects).toEqual([]);
    expect(p.holds).toEqual([]);
    expect(p.maybes).toEqual([{ type: "show", kind: "suggest", raw: "maybe show suggest — 아이디어를 보태도 된다" }]);
    expect(parseExpectLine("maybe hand_raise feedback · 허용 +3").maybes[0]).toMatchObject({ type: "hand_raise", kind: "feedback", window: 3 });
  });

  it("꺼낼 기대 줄 끝의 '· 허용 +N'은 맞힘 구간을 넓힌다 (포함:과 같이 써도 된다)", async () => {
    const { parseExpect } = await import("../../src/lib/live/scenario");
    expect(parseExpect("speak owner_gap — 담당이 안 나옴 · 포함: 누가 맡 · 허용 +2")).toEqual([{ type: "speak", kind: "owner_gap", raw: "speak owner_gap — 담당이 안 나옴 · 포함: 누가 맡 · 허용 +2", mustInclude: ["누가 맡"], window: 2 }]);
    expect(parseExpect("show research — 마감 · 허용 +5 · 포함: 11월 2일|11/2")[0]).toMatchObject({ type: "show", kind: "research", window: 5, mustInclude: ["11월 2일", "11/2"] });
    expect(parseExpect("show research — 마감")[0].window).toBeUndefined();
  });

  it("한 줄에 꺼낼 기대와 hold를 같이 (앞에 쓰거나 +로 잇는다)", async () => {
    const { parseExpectLine } = await import("../../src/lib/live/scenario");
    const a = parseExpectLine("speak owner_gap — 담당이 안 나옴 · 포함: 누가 맡 + hold suggest 제안할 때가 아니다");
    expect(a.expects.map((e) => `${e.type}:${e.kind}`)).toEqual(["speak:owner_gap"]);
    expect(a.expects[0].mustInclude).toEqual(["누가 맡"]);
    expect(a.holds[0]).toMatchObject({ kinds: ["suggest"], span: 2 });
    const b = parseExpectLine("hold suggest +1 제안할 때가 아니다 + speak owner_gap — 담당");
    expect(b.expects.map((e) => `${e.type}:${e.kind}`)).toEqual(["speak:owner_gap"]);
    expect(b.holds[0]).toMatchObject({ kinds: ["suggest"], span: 1 });
    const c = parseExpectLine("change_card + hold owner_gap 담당이 같이 나왔다 · maybe show research 찾아봐도 된다");
    expect(c.expects.map((e) => e.type)).toEqual(["change_card"]);
    expect(c.holds.map((h) => h.kinds)).toEqual([["owner_gap"]]);
    expect(c.maybes.map((m) => `${m.type}:${m.kind}`)).toEqual(["show:research"]);
  });

  it("대본에서: 기대 줄이 여러 개여도 같은 말에 붙고, 첫 말 전의 hold는 첫 줄에 붙는다", () => {
    const md = ["## 회의 설정", "", "- title: 시험", "- participants: 가, 나", "- intensity: mid", "", "## 대본", "", "```", "(침묵 5초)", "[미티 기대] hold all +1 여는 말 없이", "가: 리허설은 토요일에 하자.", "나: 좋아요.", "[미티 기대] change_card", "[미티 기대] speak owner_gap — 담당 · 허용 +1", "[미티 기대] hold suggest, research +3 제안할 때가 아니다", "[미티 기대] maybe private quiet_member", "가: 다음 안건.", "```", ""].join("\n");
    const s = parseScenario(md);
    expect(s.leadPauseMs).toBe(5000);
    expect(s.lines).toHaveLength(3);
    expect(s.lines[0].holds).toHaveLength(1);
    expect(s.lines[0].holds![0]).toMatchObject({ all: true, span: 1 });
    expect(s.lines[0].expects).toEqual([]);
    expect(s.lines[1].expects.map((e) => `${e.type}:${e.kind ?? ""}:${e.window ?? ""}`)).toEqual(["change_card::", "speak:owner_gap:1"]);
    expect(s.lines[1].holds).toEqual([{ kinds: ["suggest", "research"], span: 3, raw: "hold suggest, research +3 제안할 때가 아니다" }]);
    expect(s.lines[1].maybes!.map((m) => `${m.type}:${m.kind}`)).toEqual(["private:quiet_member"]);
    // 기대가 없는 줄에는 holds와 maybes 칸 자체가 없다 (옛 대본의 줄 꼴이 그대로다)
    expect(Object.keys(s.lines[2]).sort()).toEqual(["expects", "speaker", "text"]);
  });
});

// 옛 꼴은 그대로 읽혀야 한다: 저장소의 모든 대본에서 hold, maybe, 허용이 없는 기대 줄을 10/30부터 쓰던 읽기(아래에 그대로 옮겨 둠)와 견준다
describe("있던 대본은 예전과 똑같이 읽힌다", () => {
  const old = (raw: string) => {
    const out: Record<string, unknown>[] = [];
    const re = /speak\s+(conflict|ack|answer|open_item|owner_gap|feedback|structure|suggest)|hand_raise\s+(conflict|open_item|owner_gap|feedback|structure|suggest)|settings\s+(high|mid|low)|change_card|checklist|\back\b|show\s+(research|suggest|structure)|private\s+(quiet_member|structure)/g;
    for (const m of raw.matchAll(re)) {
      const inc = raw.match(/포함:\s*([^()\n]+?)\s*(?:$|\(|·)/)?.[1];
      if (m[1]) out.push({ type: "speak", kind: m[1], raw, ...(raw.includes("자료 근거") ? { needsDoc: true } : {}), ...(inc ? { mustInclude: inc.split("|").map((x) => x.trim()).filter(Boolean) } : {}) });
      else if (m[2]) out.push({ type: "hand_raise", kind: m[2], raw });
      else if (m[3]) out.push({ type: "settings", kind: m[3], raw });
      else if (m[0] === "change_card") out.push({ type: "change_card", raw });
      else if (m[4]) out.push({ type: "show", kind: m[4], raw, ...(inc ? { mustInclude: inc.split("|").map((x) => x.trim()).filter(Boolean) } : {}) });
      else if (m[5]) out.push({ type: "private", kind: m[5], raw });
      else if (m[0] === "ack") out.push({ type: "speak", kind: "ack", raw });
      else if (m[0] === "checklist") {
        const tail = raw.slice(raw.indexOf("checklist"));
        out.push({ type: "checklist", raw, statuses: [...tail.matchAll(/\b(done|open|no_owner)\b/g)].map((x) => x[1]), raised: Number(tail.match(/손든 항목\s*(\d+)\s*개/)?.[1] ?? 0) });
      }
    }
    return out;
  };
  const files = ["docs/agent/scenarios", "tests/live/scenarios"].flatMap((d) => fs.readdirSync(d).filter((f) => f.endsWith(".md")).map((f) => `${d}/${f}`));

  it("기대 줄마다 옛 읽기와 같다", async () => {
    const { parseExpect, parseExpectLine } = await import("../../src/lib/live/scenario");
    let seen = 0;
    // 하나만 달라졌다 (12/8 검토): 손 들기와 사설 줄의 "포함:"도 읽는다. 옛 읽기는 말과 카드에만 걸어서 손 들기 줄의 "포함:"이 조용히 빠졌다.
    // 그 칸을 떼고 견주면 나머지는 옛 읽기와 똑같아야 하고, 달라진 줄은 아래에 적힌 것뿐이어야 한다
    const changed: string[] = [];
    for (const f of files) {
      for (const row of fs.readFileSync(f, "utf8").split("\n")) {
        const raw = row.match(/^\[미티 기대\]\s*(.*)$/)?.[1];
        if (raw === undefined || /\bhold\s|\bmaybe\s|허용\s*\+/.test(raw)) continue;
        seen++;
        const now = parseExpect(raw);
        if (now.some((e) => (e.type === "hand_raise" || e.type === "private") && e.mustInclude)) changed.push(`${f.split("/").pop()}: ${now.map((e) => `${e.type} ${e.kind} ${(e.mustInclude ?? []).join("|")}`).join(", ")}`);
        const asOld = now.map((e) => {
          if (e.type !== "hand_raise" && e.type !== "private") return e;
          const rest = { ...e };
          delete rest.mustInclude;
          return rest;
        });
        expect(asOld, `${f}: ${raw}`).toEqual(old(raw));
        expect(parseExpectLine(raw).holds, `${f}: ${raw}`).toEqual([]);
        expect(parseExpectLine(raw).maybes, `${f}: ${raw}`).toEqual([]);
      }
    }
    expect(seen).toBeGreaterThan(60);
    // 주기 0 전부터 있던 대본 가운데 이 바뀜에 걸리는 줄은 FB1 하나다 (새 대본이 손 들기에 "포함:"을 쓰면 이 목록이 늘어난다)
    expect(changed).toContain("FB1-feedback.md: hand_raise feedback 캘린더");
    expect(changed.filter((x) => !/^(FB|OG|RC|SC|QM|SG|AG|CF)\d+-/.test(x))).toEqual([]);
  });

  it("손 들기와 사설 줄의 '포함:'을 읽는다 (대본 쓰는 쪽이 계약대로 쓴 꼴)", async () => {
    const { parseExpect } = await import("../../src/lib/live/scenario");
    expect(parseExpect("hand_raise owner_gap — 누가 할지 안 나옴. 참여도 낮음이라 손만 든다 · 포함: 누가|담당|맡 · 허용 +3")).toEqual([{ type: "hand_raise", kind: "owner_gap", raw: "hand_raise owner_gap — 누가 할지 안 나옴. 참여도 낮음이라 손만 든다 · 포함: 누가|담당|맡 · 허용 +3", mustInclude: ["누가", "담당", "맡"], window: 3 }]);
    expect(parseExpect("private quiet_member — 태은에게만 · 포함: 태은")[0]).toMatchObject({ type: "private", kind: "quiet_member", mustInclude: ["태은"] });
    expect(parseExpect("hand_raise conflict")[0].mustInclude).toBeUndefined();
    expect(parseExpect("settings low · 포함: 조용")[0].mustInclude).toBeUndefined(); // 글이 없는 것에는 안 건다
  });

  it("주기 0 전부터 있던 대본에는 참을 칸도 허용 구간도 없다 (줄 꼴이 그대로)", () => {
    for (const name of ["docs/agent/scenarios/A-meeting.md", "tests/live/scenarios/OG1-owner-gap.md", "tests/live/scenarios/RC1-research.md", "tests/live/scenarios/QM1-quiet-member.md", "tests/live/scenarios/Q-ask.md"]) {
      const s = parseScenario(fs.readFileSync(name, "utf8"));
      for (const l of s.lines) {
        expect(l.holds, name).toBeUndefined();
        expect(l.maybes, name).toBeUndefined();
        for (const e of l.expects) expect(e.window, name).toBeUndefined();
      }
    }
    const og1 = parseScenario(fs.readFileSync("tests/live/scenarios/OG1-owner-gap.md", "utf8"));
    expect(og1.lines.flatMap((l, i) => l.expects.map((e) => `${i}:${e.type}:${e.kind ?? ""}`))).toEqual(["2:change_card:", "2:speak:owner_gap"]);
    expect(og1.lines[2].expects[1].mustInclude).toEqual(["누가 맡"]);
    expect(og1.roles).toEqual(["owner_gap"]);
  });
});

// 못 읽은 기대 줄은 조용히 사라진다 (그 역할을 안 잰 것이 되는데 표에는 안 나온다). 돌리기 전에 잡는다
describe("못 읽은 기대 줄 알리기 (lintExpectLine, lintScenario)", () => {
  it("역할 이름이 틀린 hold와 maybe, 못 읽은 꺼낼 기대를 알린다", async () => {
    const { lintExpectLine } = await import("../../src/lib/live/scenario");
    expect(lintExpectLine("hold reserch +1 까닭")).toHaveLength(1);
    expect(lintExpectLine("hold owner-gap 까닭")).toHaveLength(1);
    expect(lintExpectLine("hold +2 suggest 까닭")).toHaveLength(1);
    expect(lintExpectLine("Hold suggest 까닭")).toHaveLength(1);
    expect(lintExpectLine("hold research, sugest +1 까닭")).toHaveLength(1); // 앞 이름만 읽히고 뒤 이름과 길이가 사라진다
    expect(lintExpectLine("maybe research 까닭")).toHaveLength(1);
    expect(lintExpectLine("maybe show reserch 까닭")).toHaveLength(1);
    expect(lintExpectLine("speak research — 말로는 리서치를 못 적는다")).toHaveLength(1);
    expect(lintExpectLine("show feedback — 없는 꼴")).toHaveLength(1);
  });
  it("읽힌 줄과 글로만 쓴 줄은 그냥 둔다", async () => {
    const { lintExpectLine } = await import("../../src/lib/live/scenario");
    for (const ok of [
      "hold suggest, structure 까닭: 사람끼리 고르는 중이다",
      "hold research +1, 준영이 바로 답함",
      "hold all +3 발표 중",
      "maybe show research 까닭: 찾아봐도 된다",
      "speak owner_gap — 담당 · 포함: 누가 맡 + hold suggest 제안할 때가 아니다",
      "hand_raise conflict (intensity low라 말하지 않음)",
      "change_card",
      "end → checklist: 리허설 날짜 done / 리허설 담당 no_owner",
      "없음 (합의라 조용해야 한다)",
      "settings low",
    ])
      expect(lintExpectLine(ok), ok).toEqual([]);
  });
  it("대본 전체: 몇 번째 줄인지와 함께", async () => {
    const { lintScenario } = await import("../../src/lib/live/scenario");
    const md = ["## 대본", "", "```", "가: 하나.", "[미티 기대] hold sugest +1 까닭", "나: 둘.", "[미티 기대] hold suggest 까닭", "```", ""].join("\n");
    const bad = lintScenario(md);
    expect(bad).toHaveLength(1);
    expect(bad[0]).toMatchObject({ row: 5, raw: "hold sugest +1 까닭" });
    expect(bad[0].problems).toHaveLength(1);
  });
  it("저장소의 대본은 모두 깨끗하다", async () => {
    const { lintScenario } = await import("../../src/lib/live/scenario");
    for (const d of ["docs/agent/scenarios", "tests/live/scenarios"]) for (const f of fs.readdirSync(d).filter((x) => x.endsWith(".md"))) expect(lintScenario(fs.readFileSync(`${d}/${f}`, "utf8")), `${d}/${f}`).toEqual([]);
  });
});
