// 계기 고정 답 시험 (docs/pipeline/target.md 9절 마지막 줄, 11절 M2-fixture). 모델 없이 돈다.
// 고칠 쪽 대본의 기대 줄마다 칸 하나를 만들고(collect.ts), 지금 코드의 계기가 그 구간에서 서는지 진짜 함수로 본다(probes.ts).
// 결과는 current.json과 같아야 한다. UPDATE_TRIGGERS=1이면 사진을 다시 쓴다 (지휘 세션만. README.md)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { lintScenario, parseScenario, type Scenario } from "../../../src/lib/live/scenario";
import { asRole, ROLE_COLS, score, type CandSnap, type Got, type RoleCol, type Snap } from "../../../scripts/live-lib";
import { countsFromSlots, devRefs, loadDev, parserCounts, slotsOf, type Slot } from "./collect";
import { buildSnapshot, GATE_NOTES, PART_INFO, probeScenario, probeSlot, ROLE_INFO, ROLE_PARTS, TRIGGERS_SCHEMA } from "./probes";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..", "..", "..");
const SNAP_FILE = path.join(here, "current.json");

const dev = loadDev(root);
const built = JSON.parse(JSON.stringify(buildSnapshot(root))) as ReturnType<typeof buildSnapshot>;
if (process.env.UPDATE_TRIGGERS === "1") fs.writeFileSync(SNAP_FILE, `${JSON.stringify(built, null, 2)}\n`);

describe("칸: 고칠 쪽 대본의 기대 줄마다 하나", () => {
  it("고칠 쪽 md 대본을 모두 읽는다 (홀드아웃, 긴 판, 대조 판은 뺀다)", () => {
    expect(dev.length).toBeGreaterThan(50);
    for (const r of devRefs(root)) {
      expect(r.split).toBe("dev");
      expect(r.path).not.toContain(`${path.sep}holdout${path.sep}`);
    }
  });

  it("대본마다 칸 수가 파서가 읽은 기대 수와 같다 (꺼낼 기대, hold의 역할 수, maybe)", () => {
    for (const d of dev) {
      const raw = fs.readFileSync(path.join(root, d.info.file), "utf8");
      expect(parserCounts(parseScenario(raw)), d.info.name).toEqual(d.info.parser);
      expect(countsFromSlots(slotsOf(d)), d.info.name).toEqual(d.info.parser);
      // 못 읽은 기대 줄은 칸이 조용히 사라진다. 그런 줄이 없어야 "기대 줄마다 칸"이 참이다
      expect(lintScenario(raw), d.info.name).toEqual([]);
    }
  });

  it("역할 일곱이 모두 칸에 나온다 (꺼낼 칸과 참을 칸 둘 다)", () => {
    for (const role of ROLE_COLS) {
      expect(built.slots.some((s) => s.role === role && s.kind === "fire"), `${role} 꺼낼 칸`).toBe(true);
      expect(built.slots.some((s) => s.role === role && s.kind === "hold"), `${role} 참을 칸`).toBe(true);
      expect(built.roles[role], role).toBeDefined();
    }
  });

  it("코드 계기가 없는 역할은 '안 쟀다'이고 수가 null이다 (통과로 세지 않는다)", () => {
    for (const role of ROLE_COLS) {
      const r = built.roles[role];
      if (ROLE_INFO[role].trigger === "none") {
        expect(r.status, role).toBe("not_measured");
        expect(r.why, role).toContain("안 쟀다");
        expect([r.fire.stand, r.fire.notStand, r.hold.stand, r.hold.notStand], role).toEqual([null, null, null, null]);
        expect(built.slots.filter((s) => s.role === role).every((s) => s.result === "no_code_trigger"), role).toBe(true);
      } else {
        expect(r.status, role).toBe("measured");
        expect((r.fire.stand ?? 0) + (r.fire.notStand ?? 0), role).toBe(r.fire.slots);
        expect((r.hold.stand ?? 0) + (r.hold.notStand ?? 0), role).toBe(r.hold.slots);
      }
      expect(Object.keys(r.parts).sort(), role).toEqual([...ROLE_PARTS[role]].sort());
    }
  });
});

// ── 채점기(scripts/live-lib.ts score)와 같은 뜻인가 ──
const sentAt = (n: number) => Array.from({ length: n }, (_, i) => (i + 1) * 1000);
const snapOf = (cands: CandSnap[]): Snap => ({ busy: 0, cost: 0, templates: 0, templateStats: null, sessionId: null, cands, byRole: {}, tokenLog: [], stats: [], errors: [] });
const nth = (s: Slot) => Number(s.id.split(":").at(-1));

// i번째 줄에 대한 미티 행동 하나. 말과 손 들기는 후보의 발화 번호로, 나머지는 시각으로 줄이 정해진다 (score의 lineOf)
function actAt(type: string, kind: string | undefined, line: number, text: string, doc: boolean): { got: Got[]; cands: CandSnap[] } {
  const actionId = `t${type}${line}`;
  const at = (line + 1) * 1000 + 500;
  const cands: CandSnap[] = kind ? [{ actionId, kind, uttId: line + 1, state: "delivered", said: "", sentences: [], t: { final: 0 } }] : [];
  const evidence = doc ? [{ label: "자료", docId: "d", loc: "1" }] : [];
  const ev =
    type === "speak"
      ? { type, actionId, kind, text, sentences: [text], evidence }
      : type === "hand_raise"
        ? { type, actionId, kind, preview: text, evidence }
        : type === "show"
          ? { type, actionId, canvas: { kind: "text", title: "카드", lines: [text] } }
          : type === "private"
            ? { type, actionId, to: "누군가", kind, text, evidence: [] }
            : type === "settings"
              ? { type, intensity: kind, by: "누군가" }
              : { type: "change_card", cardId: actionId, title: "바뀐 것", to: "새 값", evidence: [] };
  return { got: [{ at, ev: ev as Got["ev"] }], cands };
}

describe("채점기와 같은 뜻 (고칠 쪽 대본 전부)", () => {
  it("행동이 없을 때 score가 세는 꺼낼 줄, maybe, 참을 칸이 칸과 같다", () => {
    for (const d of dev) {
      const slots = slotsOf(d);
      const r = score(d.sc, [], snapOf([]), {}, sentAt(d.sc.lines.length), 0, { holdRoles: d.holdRoles, rolesOn: d.info.rolesOn });
      expect(r.rows.length, d.info.name).toBe(slots.filter((s) => s.kind === "fire").length);
      expect(r.maybes.length, d.info.name).toBe(slots.filter((s) => s.kind === "maybe").length);
      const mine = slots.filter((s) => s.kind === "hold" && s.scored).map((s) => `${s.from}:${s.to}:${s.role}:${!!s.whole}`).sort();
      expect(r.holds.map((h) => `${h.line}:${h.to}:${h.role}:${!!h.whole}`).sort(), d.info.name).toEqual(mine);
      for (const role of ROLE_COLS) {
        expect(r.four[role].miss, `${d.info.name} ${role}`).toBe(slots.filter((s) => s.kind === "fire" && s.role === role).length);
        expect(r.four[role].correct, `${d.info.name} ${role}`).toBe(slots.filter((s) => s.kind === "hold" && s.scored && s.role === role).length);
      }
    }
  });

  it("꺼낼 칸과 maybe의 구간 끝: 칸의 마지막 줄에 나서면 맞힘, 한 줄 뒤나 한 줄 앞이면 아님", () => {
    let checked = 0;
    for (const d of dev) {
      const last = d.sc.lines.length - 1;
      for (const s of slotsOf(d).filter((x) => (x.kind === "fire" || x.kind === "maybe") && x.type !== "checklist")) {
        const src = s.kind === "fire" ? d.sc.lines[s.line].expects[nth(s)] : d.sc.lines[s.line].maybes![nth(s)];
        const only: Scenario = { ...d.sc, lines: d.sc.lines.map((l, i) => ({ ...l, expects: s.kind === "fire" && i === s.line ? [src] : [], holds: undefined, maybes: s.kind === "maybe" && i === s.line ? [src] : undefined })) };
        const text = src.mustInclude?.[0] ?? "말";
        const tryAt = (line: number) => {
          const a = actAt(src.type, src.kind, line, text, !!src.needsDoc);
          const r = score(only, a.got, snapOf(a.cands), {}, sentAt(d.sc.lines.length), 0, { rolesOn: [...ROLE_COLS] });
          return s.kind === "fire" ? r.rows[0].ok : !!r.maybes[0].got;
        };
        expect(tryAt(s.to), `${s.id} 마지막 줄`).toBe(true);
        if (s.to < last) expect(tryAt(s.to + 1), `${s.id} 한 줄 뒤`).toBe(false);
        if (s.from > 0) expect(tryAt(s.from - 1), `${s.id} 한 줄 앞`).toBe(false);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(50);
  });

  it("참을 칸의 구간 끝: 칸의 마지막 줄에 나서면 헛나섬, 한 줄 뒤면 바르게 참음", () => {
    let checked = 0;
    for (const d of dev) {
      const last = d.sc.lines.length - 1;
      for (const s of slotsOf(d).filter((x) => x.kind === "hold" && !x.whole)) {
        const pairs = (d.sc.lines[s.line].holds ?? []).flatMap((h) => h.kinds.map((k) => ({ h, k })));
        const { h, k } = pairs[nth(s)];
        expect(asRole(k), s.id).toBe(s.role);
        const only: Scenario = { ...d.sc, lines: d.sc.lines.map((l, i) => ({ ...l, expects: [], maybes: undefined, holds: i === s.line ? [{ ...h, kinds: [s.role as RoleCol], all: undefined }] : undefined })) };
        const tryAt = (line: number) => {
          const a = actAt("show", s.role as string, line, "말", false);
          return score(only, a.got, snapOf(a.cands), {}, sentAt(d.sc.lines.length), 0, { rolesOn: [s.role as string] }).holds[0].ok;
        };
        expect(tryAt(s.to), `${s.id} 마지막 줄`).toBe(false);
        if (s.to < last) expect(tryAt(s.to + 1), `${s.id} 한 줄 뒤`).toBe(true);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(20);
  });
});

// ── 탐침이 진짜로 계기를 보는가 (지어낸 짧은 대본) ──
const scenario = (participants: string, body: string[]) => parseScenario(["## 회의 설정", "", "- title: 계기 시험", `- participants: ${participants}`, "- intensity: mid", "", "## 대본", "", "```", ...body, "```", ""].join("\n"));
const lineOf = (sc: Scenario, i: number) => probeScenario(sc)[i];

describe("탐침: 지어낸 대본에서 계기를 본다", () => {
  it("리서치: 기억 안 나는 물음 뒤 답이 아닌 말이면 다음 줄에서 서고, 답이 나오면 안 선다", () => {
    const sc = scenario("가, 나", ["가: 발표 날짜가 언제였지?", "나: 저도 잘 모르겠어요.", "가: 그럼 나중에 봐요."]);
    expect(lineOf(sc, 0).research).toMatchObject({ pending: true, startNext: false });
    expect(lineOf(sc, 1).research).toMatchObject({ startNext: true });
    const answered = scenario("가, 나", ["가: 발표 날짜가 언제였지?", "나: 다음 주 화요일이요.", "가: 그럼 나중에 봐요."]);
    expect(probeScenario(answered).some((p) => p.research.startNext || p.research.silence)).toBe(false);
  });

  it("리서치와 제안의 침묵 길: 대본의 침묵이 타이머 기다림보다 길 때만", () => {
    const sc = scenario("가, 나", ["가: 장소가 어디였더라?", "(침묵 3초)", "나: 다른 얘기 해요."]);
    expect(lineOf(sc, 0).research.silence).toBe(true);
    const sg = scenario("가, 나", ["가: 홍보 아이디어 뭐 없을까?", "(침묵 3초)", "나: 다른 얘기 해요.", "가: 홍보 아이디어 뭐 없을까?", "(침묵 7초)", "나: 다른 얘기 해요."]);
    const p = probeScenario(sg);
    expect([p[0].suggest.silence, p[2].suggest.silence]).toEqual([false, true]);
  });

  it("제안: 아이디어 찾는 말 뒤 막힌 말이면 서고, 누가 안을 내면 안 선다", () => {
    const sc = scenario("가, 나", ["가: 홍보 아이디어 뭐 없을까?", "나: 음… 글쎄요."]);
    expect(lineOf(sc, 1).suggest.startNext).toBe(true);
    const given = scenario("가, 나", ["가: 홍보 아이디어 뭐 없을까?", "나: 포스터를 학생회관에 붙여요."]);
    expect(lineOf(given, 1).suggest.startNext).toBe(false);
  });

  it("갈등 구조: 두 사람이 같은 논점에서 맞서는 말을 세 번 넘게 하면 서고, 격한 말이 있으면 안 선다", () => {
    const body = ["가: 첫 화면은 달력으로 가야 해요.", "나: 근데 첫 화면은 목록이 낫지 않아요?", "가: 아니 첫 화면은 달력이어야 한눈에 봐요.", "나: 그래도 첫 화면은 목록이 먼저죠."];
    const p = probeScenario(scenario("가, 나", body));
    expect(p.map((x) => x.structure.check)).toEqual([false, false, false, true]);
    const heated = probeScenario(scenario("가, 나", [...body.slice(0, 3), "나: 왜 자꾸 말을 끊어요, 그래도 첫 화면은 목록이죠."]));
    expect(heated[3].structure.check).toBe(false);
  });

  it("조용한 멤버: 참석자 셋에 한 사람이 30마디 동안 말이 없으면 사설이 선다 (참석자 둘이면 안 선다)", () => {
    const body = Array.from({ length: 31 }, (_, i) => `${i % 2 ? "나" : "가"}: 그다음 일정은 ${i + 1}번째로 볼게요.`);
    const p = probeScenario(scenario("가, 나, 다", body));
    expect(p.findIndex((x) => x.quiet)).toBe(29);
    expect(probeScenario(scenario("가, 나", body)).some((x) => x.quiet)).toBe(false);
  });

  it("역할 빈칸: watch 후보가 와도 '제가 할게요' 꼴이면 코드가 막는다. 칸 값은 no_code_trigger", () => {
    const sc = scenario("가, 나", ["가: 일정표는 정리해야 해요.", "나: 그건 제가 할게요."]);
    const p = probeScenario(sc);
    expect(GATE_NOTES.owner_gap.pass).toContain(p[0].ownerGate);
    expect(GATE_NOTES.owner_gap.veto).toContain(p[1].ownerGate);
    const slot: Slot = { id: "x:1:fire:owner_gap:0", scenario: "x", line: 0, kind: "fire", role: "owner_gap", type: "speak", from: 0, to: 1, scored: true };
    expect(probeSlot(slot, p)).toMatchObject({ result: "no_code_trigger", parts: { role_gate: true, owner_named: true } });
  });

  it("watch 앞 거름: 맞장구와 짧은 말은 watch를 안 부른다", () => {
    const p = probeScenario(scenario("가, 나", ["가: 발표는 금요일로 정리해 볼게요.", "나: 흠흠", "가: 그건 좀"]));
    expect(p.map((x) => x.watchSkip)).toEqual(["", "맞장구 거름", "짧은 말 거름"]);
  });

  it("어긋남과 피드백은 늘 no_code_trigger다", () => {
    const p = probeScenario(scenario("가, 나", ["가: 발표는 금요일로 하죠.", "나: 좋아요, 그렇게 해요."]));
    for (const role of ["conflict", "feedback"] as const) expect(probeSlot({ id: "x", scenario: "x", line: 0, kind: "fire", role, type: "speak", from: 0, to: 1, scored: true }, p).result).toBe("no_code_trigger");
    expect(p[1].agreeRecheck).toBe(true); // 동의 말이 앞 제안과 묶여 합의 다시 보기를 깨운다 (모델이 정함)
  });
});

describe("설명 글이 제품과 맞는가", () => {
  // 역할 대본 판(live-eval, gate)은 vitest 밖에서 돈다. 그때 TIMING.agent(먼저 꺼내기, debateLoop가 깨우는 plan)는 켜져 있다.
  // 설명 글이 "기본 판에서 돌지 않는다"고 적으면 debate_loop를 채점 판과 상관없는 것으로 읽게 된다
  it("debate_loop 설명: 역할 대본 판에서는 TIMING.agent가 켜져 있다고 적는다", async () => {
    const saved = { VITEST: process.env.VITEST, LIVE_AGENT: process.env.LIVE_AGENT };
    vi.resetModules();
    delete process.env.VITEST;
    delete process.env.LIVE_AGENT;
    try {
      const { TIMING } = await import("../../../src/lib/live/brain/state");
      expect(TIMING.agent).toBe(true);
    } finally {
      process.env.VITEST = saved.VITEST;
      if (saved.LIVE_AGENT !== undefined) process.env.LIVE_AGENT = saved.LIVE_AGENT;
      vi.resetModules();
    }
    for (const text of [ROLE_INFO.structure.model, PART_INFO.debate_loop, fs.readFileSync(path.join(here, "README.md"), "utf8")]) {
      expect(text).not.toMatch(/기본 판에서 돌지 않는다|시험 기본값에서는 (`TIMING\.agent`가 )?꺼/);
    }
    expect(ROLE_INFO.structure.model).toContain("역할 대본 판에서는 켜져");
    expect(PART_INFO.debate_loop).toContain("역할 대본 판에서는 켜져");
  });
});

describe("사진 (current.json)", () => {
  it("watch 후보 거름이 남기는 까닭 글이 아는 것뿐이다 (제품이 바뀌면 여기서 알린다)", () => {
    const known = (k: keyof typeof GATE_NOTES) => [...GATE_NOTES[k].pass, ...GATE_NOTES[k].veto, ...GATE_NOTES[k].other] as string[];
    for (const d of dev)
      for (const p of probeScenario(d.sc)) {
        if (p.skipped) continue;
        expect(known("owner_gap"), `${d.info.name}:${p.line + 1}`).toContain(p.ownerGate);
        expect(known("research"), `${d.info.name}:${p.line + 1}`).toContain(p.research.gate);
        expect(known("feedback"), `${d.info.name}:${p.line + 1}`).toContain(p.feedbackGate);
      }
  });

  it("탐침 결과가 current.json과 같다 (다르면 지휘 세션이 UPDATE_TRIGGERS=1로 다시 찍는다)", () => {
    expect(fs.existsSync(SNAP_FILE), "current.json이 없다. UPDATE_TRIGGERS=1 npx vitest run tests/live/triggers").toBe(true);
    const saved = JSON.parse(fs.readFileSync(SNAP_FILE, "utf8"));
    expect(saved.schema).toBe(TRIGGERS_SCHEMA);
    expect(built.roles).toEqual(saved.roles);
    expect(built.scenarios).toEqual(saved.scenarios);
    expect(built.slots).toEqual(saved.slots);
    expect(built).toEqual(saved);
  });
});
