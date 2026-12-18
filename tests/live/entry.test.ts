// 입구 분류(src/lib/live/entry.ts)를 옛 계산 옆에 그림자로 붙인 S0 시험 (docs/pipeline/target.md 2절 ①, 4-1, 6절, 9절 첫 줄, 10절 S0).
// 돈 0: 모델은 가짜(tests/live/entry/fake.ts)다.
// (가) 말 묶음 전부를 진짜 발화 길에 흘려 입구 판정과 옛 판정을 견준다. 대본은 일곱 역할 모두(OG, RC, FB, SC, QM, SG, AG와 어긋남 CF, A).
//     옛 쪽은 옛 길이 실제로 간 갈래다 (utterance.ts). 다른 판정은 알려진 갈래(DISAGREE_CLASSES)뿐이어야 한다
// (나) 분류기는 순수하다: 같은 입력이면 같은 판정, 얼린 입력을 고치지 않는다
// (다) MEETY_ENTRY=off와 shadow에서 미티가 낸 사건과 모델에 보낸 입력이 글자 그대로 같다
// (라) 모르거나 깨진 범위는 가장 좁게 읽는다
// (마) 출처 등급 여덟 가지와 echo 문턱 (권한을 세울 수 있는 caller_now는 확인된 참여자의 부름과 조절 명령에만)
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import path from "node:path";
import { setLlm } from "../../src/lib/live/llm";
import { durableState, shutdownMeetings, TIMING, type Meeting, type OutEvent } from "../../src/lib/live/meeting";
import { AUTHORITY_GRADES, classifyUtterance, diffVerdict, ECHO_HUMAN_MAX, ECHO_MINE_MIN, echoOf, ENTRY, entryModeOf, entryShadowOf, ENTRY_SAMPLES_MAX, GRADES, gradeOfSource, gradeOfUtterance, narrowerScope, NARROWEST_SCOPE, noteEntryShadow, readScope, type CallVerdict, type EntryInput, type EntryView, type Grade } from "../../src/lib/live/entry";
import { isBackchannel, isEndPhrase } from "../../src/lib/live/rules";
import { calls, fakeLlm } from "./entry/fake";
import { scenarioCorpus, type CorpusItem } from "./entry/corpus";
import { openMeeting, runEdge, runItem } from "./entry/drive";
import { EDGES } from "./entry/edges";

process.env.GALPI_INGEST_DIR = path.join(process.cwd(), "tests", ".tmp", `entry-ingest-${process.pid}`);
const savedMode = ENTRY.mode;
const savedTiming = { ...TIMING };
beforeAll(() => {
  setLlm(fakeLlm);
  process.env.LIVE_AUTO_PROCESS = "0";
});
afterAll(() => {
  setLlm(null);
  shutdownMeetings();
  ENTRY.mode = savedMode;
  Object.assign(TIMING, savedTiming);
});
beforeEach(() => {
  Object.assign(TIMING, savedTiming);
  TIMING.agent = false; // 여는 말 고리는 사람 말과 무관하게 시계로 돈다. 입구와 상관없고 견주기를 흔든다
});

type Tally = { meetings: number; fed: number; compared: number; agree: number; disagree: number; errors: number; noEntry: number; kinds: Record<string, number> };
type Diff = { item: string; uttId: number; fields: string[]; old: CallVerdict; entry: CallVerdict; note?: string };
const tally = (): Tally => ({ meetings: 0, fed: 0, compared: 0, agree: 0, disagree: 0, errors: 0, noEntry: 0, kinds: {} });
// soloQuiet: 1:1에서 이름 없이 한 맞장구와 끝 말 가운데 입구가 solo로 읽은 것 (item#uttId). 옛 길은 이 말을 대답 길로 안 보내므로
// 이 말들이 곧 알려진 두 다름(DISAGREE_CLASSES 첫 둘)이어야 한다. 시계와 상관없이 그 말의 판정만으로 정해진다
function absorb(t: Tally, diffs: Diff[], item: { id: string }, m: Meeting, soloQuiet: string[] = []) {
  const s = entryShadowOf(m);
  t.meetings++;
  t.fed += m.utts.length;
  if (s) {
    t.agree += s.agree;
    t.disagree += s.disagree;
    t.errors += s.errors;
    t.compared += s.agree + s.disagree;
    for (const x of s.samples) {
      // 다른 판정마다 그 말의 성질을 코드로 붙인다 (글은 담지 않는다). 아래 DISAGREE_CLASSES의 설명이 실제와 맞는지 이것으로 본다
      const u = m.utts.find((y) => y.id === x.uttId);
      const note = !u ? "Utt 없음" : u.echo ? "echo" : x.entry.settingsShaped ? "설정 명령 꼴" : isBackchannel(u.text) ? "맞장구" : isEndPhrase(u.text) ? "끝 말" : undefined;
      diffs.push({ item: item.id, uttId: x.uttId, fields: x.fields, old: x.old, entry: x.entry, ...(note ? { note } : {}) });
    }
  }
  // 그림자에서는 받아들인 말마다 입구 판정이 실려 있어야 한다. 그런데 저장 꼴(durableState)과 펼친 Utt에는 없어야 한다
  t.noEntry += m.utts.filter((u) => !u.entry).length;
  for (const u of m.utts) if (u.entry?.call === "solo" && !u.echo && (isBackchannel(u.text) || isEndPhrase(u.text))) soloQuiet.push(`${item.id}#${u.id}`);
  // 어떤 갈래를 실제로 지났나 (부름 꼴, 조절 명령, 등급). 한 갈래도 안 지났으면 그 갈래는 안 잰 것이다
  for (const u of m.utts) {
    const e = u.entry;
    if (!e) continue;
    for (const k of [`call:${e.call}`, `grade:${e.grade}`, ...(e.control ? [`control:${e.control.kind}:${e.control.member}`] : []), ...(e.end ? ["end"] : [])]) t.kinds[k] = (t.kinds[k] ?? 0) + 1;
  }
  expect(
    m.utts.some((u) => Object.keys(u).includes("entry")),
    `${item.id}: entry가 세는 칸으로 실림`,
  ).toBe(false);
  expect(
    durableState(m).utts.some((u) => "entry" in u),
    `${item.id}: 저장 꼴에 entry가 샘`,
  ).toBe(false);
}
const classKey = (d: Diff) => d.fields.map((f) => `${f}: 옛 ${String(d.old[f as keyof CallVerdict])} / 입구 ${String(d.entry[f as keyof CallVerdict])}`).join(", ") + (d.note ? ` [${d.note}]` : "");
// 알려진 다른 판정 갈래. 옛 쪽은 옛 길이 실제로 간 갈래라서, 입구가 말의 꼴만 보고 정하는 것과 옛 길이 그 꼴을 받고도 다른 길로 보낸 것이 갈린다.
// 하나라도 새로 생기면 (가)가 깨진다. 고치거나 여기에 까닭과 함께 더하는 것은 지휘가 정한다
const DISAGREE_CLASSES: Record<string, string> = {
  // 1:1 회의의 맞장구와 회의 끝 말. 옛 길의 1:1 갈래는 이 둘을 대답 길로 보내지 않는다 (utterance.ts의 !ending, !isBackchannel). 입구는 1:1에서 이름 없이 한 말을 모두 solo로 읽는다
  "call: 옛 none / 입구 solo [맞장구]": "1:1 맞장구는 옛 길이 대답 길로 안 보냄",
  "call: 옛 none / 입구 solo [끝 말]": "1:1 끝 말은 옛 길이 대답 길로 안 보냄 (회의를 끝냄)",
  // 무시한 설정 명령 (참여자가 아닌 목소리의 "미티야 끼어들지 마"). 옛 길은 설정 명령 꼴이면 빠른 부름 길로 보내지 않고(!settingsShaped) watch가 고른다.
  // 입구는 꼴만 보고 call로 읽고 settingsShaped와 control(outsider)을 따로 단다. 받은 설정 명령은 정해진 답이 먼저 맡아 call을 견주지 않는다
  "call: 옛 name / 입구 call [설정 명령 꼴]": "무시한 설정 명령은 옛 길에서 빠른 부름 길이 아니라 watch로 감",
  // 미티가 말하던 동안 들어온 애매한 echo의 부름. 옛 길의 빠른 부름 길은 echo를 받지 않고 watch가 부름인지 고른다(!u.echo). 입구는 꼴만 보고 call로 읽는다.
  // 대본과 시험 자료에는 이 말이 없다 (아래 단위 시험이 만든다)
  "call: 옛 name / 입구 call [echo]": "echo 부름은 옛 길에서 빠른 부름 길이 아니라 watch로 감",
  // 참여자 목록이 없는 회의에서 목소리로 1:1이 서는 말. 옛 길은 이 말을 받은 뒤 updateSolo로 1:1을 세우고 같은 말을 1:1로 읽는다. 입구는 이 말 앞의 스냅숏(1:1 아님)을 본다
  "call: 옛 solo / 입구 none": "1:1 판정이 이 말에서 바뀜 (입구 스냅숏은 그 앞)",
  // 판단이 꺼진 회의에서 쥔 부름의 기다림이 끝난 뒤 온 말. 옛 길은 그 말을 받는 순간 앞 부름에 사과를 말해 meetyActedAtUtt가 이 말의 id로 오르고,
  // 이 말을 미티 말 바로 뒤의 물음이자 미티에게 한 말로 읽는다. 사람은 사과를 듣기 전에 이 말을 했으므로 입구가 맞다. 판단이 살아 있으면 대답이 비동기라 안 생긴다
  "call: 옛 after_meety / 입구 none, addressed: 옛 true / 입구 false": "기다림이 끝나며 낸 사과가 이 말보다 먼저 미티 말로 셈",
};
const classes = (diffs: Diff[]) => {
  const by = new Map<string, { n: number; example: string }>();
  for (const d of diffs) {
    const key = classKey(d);
    const c = by.get(key) ?? { n: 0, example: `${d.item}#${d.uttId}` };
    c.n++;
    by.set(key, c);
  }
  return [...by.entries()].map(([k, v]) => `${v.n}× ${k} (예: ${v.example})`);
};

describe("(가) 말 묶음 전부에서 입구 판정 = 옛 판정 (MEETY_ENTRY=shadow, 가짜 모델)", () => {
  const report: string[] = [];
  afterAll(() => console.log(["[입구 그림자 견주기]", ...report].join("\n")));

  async function runAll(items: CorpusItem[], label: string) {
    ENTRY.mode = "shadow";
    const t = tally();
    const diffs: Diff[] = [];
    const soloQuiet: string[] = [];
    const byRole = new Map<string, number>();
    for (const item of items) {
      const { m } = await runItem(item);
      absorb(t, diffs, item, m, soloQuiet);
      const s = entryShadowOf(m);
      if (item.role) byRole.set(item.role, (byRole.get(item.role) ?? 0) + (s ? s.agree + s.disagree : 0));
      shutdownMeetings();
    }
    report.push(`${label}: 회의 ${t.meetings}, 받은 말 ${t.fed}, 견준 말 ${t.compared}, 같음 ${t.agree}, 다름 ${t.disagree}, 그림자 오류 ${t.errors}, 판정 없는 Utt ${t.noEntry}`);
    report.push(`  지난 갈래: ${Object.entries(t.kinds).sort().map(([k, n]) => `${k} ${n}`).join(", ")}`);
    if (byRole.size) report.push(`  대본 역할별 견준 말: ${[...byRole.entries()].map(([r, n]) => `${r} ${n}`).join(", ")}`);
    for (const c of classes(diffs)) report.push(`  다름 ${c}`);
    return { t, diffs, soloQuiet };
  }

  // 대본과 시험 자료 묶음의 다름 검사. 다른 판정은 1:1 맞장구와 끝 말 두 갈래뿐이고, 그 갈래의 말(입구가 solo로 읽은 맞장구와 끝 말)은
  // 모두 다름으로 잡혀야 한다. 몇 건인지는 묻지 않는다 (진짜 시계라 판마다 조금 갈린다고 적혀 있었다).
  // 대신 묶음 안에 그런 말이 실제로 있고(1:1 회의의 맞장구나 끝 말, 글로 정해짐), 1:1 갈래를 실제로 견줬는지를 본다
  function checkSoloDiffs(items: CorpusItem[], t: Tally, diffs: Diff[], soloQuiet: string[]) {
    const keys = [...new Set(diffs.map(classKey))];
    for (const k of keys) expect(["call: 옛 none / 입구 solo [끝 말]", "call: 옛 none / 입구 solo [맞장구]"], k).toContain(k);
    for (const d of diffs) expect(Object.keys(DISAGREE_CLASSES)).toContain(classKey(d));
    expect(t.disagree).toBe(diffs.length);
    expect(diffs.map((d) => `${d.item}#${d.uttId}`).sort(), "다름 = 입구가 solo로 읽은 1:1 맞장구와 끝 말").toEqual([...soloQuiet].sort());
    expect(t.kinds["call:solo"] ?? 0, "1:1 갈래를 견줌").toBeGreaterThan(0);
    const soloLines = items.filter((x) => x.participants.length === 1).flatMap((x) => x.lines.filter((l) => isBackchannel(l.text) || isEndPhrase(l.text)));
    expect(soloLines.length, "묶음에 1:1 맞장구나 끝 말이 있음").toBeGreaterThan(0);
  }

  it("대본 목록의 개발용 대본 전부 (일곱 역할, 부름, 1:1, 받아쓰기 재생)", async () => {
    const items = scenarioCorpus();
    const { t, diffs, soloQuiet } = await runAll(items, "대본");
    // 일곱 역할의 대본이 모두 들어 있어야 한다. 하나라도 빠지면 그 역할은 안 잰 것이다
    for (const role of ["conflict", "owner_gap", "research", "feedback", "structure", "quiet_member", "suggest"]) expect(items.some((x) => x.role === role), role).toBe(true);
    expect(t.compared).toBeGreaterThan(1000);
    expect(t.errors).toBe(0);
    expect(t.noEntry).toBe(0);
    // 다른 판정은 1:1 맞장구와 끝 말뿐이고 (12/8 3건), 그 말은 모두 다름으로 잡힌다
    checkSoloDiffs(items, t, diffs, soloQuiet);
  }, 600_000);

  it("갈래 채우기 회의 (echo, 손님 목소리, 참여자 목록 없음, 이미 조용함, 쥐는 부름, 맨 부름, 기다림 끝, 목소리로 1:1)", async () => {
    ENTRY.mode = "shadow";
    const t = tally();
    const diffs: Diff[] = [];
    for (const e of EDGES) {
      Object.assign(TIMING, savedTiming);
      TIMING.agent = false;
      const { m } = await runEdge(e, 5);
      absorb(t, diffs, e, m);
      shutdownMeetings();
    }
    report.push(`갈래 채우기: 회의 ${t.meetings}, 받은 말 ${t.fed}, 견준 말 ${t.compared}, 같음 ${t.agree}, 다름 ${t.disagree}, 그림자 오류 ${t.errors}`);
    report.push(`  지난 갈래: ${Object.entries(t.kinds).sort().map(([k, n]) => `${k} ${n}`).join(", ")}`);
    for (const c of classes(diffs)) report.push(`  다름 ${c}`);
    // 미티 자기 소리로 버린 말은 Utt가 없어서 받은 말보다 견준 말이 하나 많다
    expect(t.compared).toBe(t.fed + 1);
    for (const k of ["call:follow", "call:held", "call:bare", "call:name", "call:after_meety", "call:solo", "control:settings:outsider", "control:settings:unconfirmed", "control:settings:ok", "control:already_low:ok", "control:already_low:outsider"]) expect(t.kinds[k] ?? 0, k).toBeGreaterThan(0);
    expect(t.errors).toBe(0);
    // 알려진 다름 셋 (DISAGREE_CLASSES): 무시한 설정 명령, 목소리로 1:1이 서는 말, 기다림 끝의 사과. 옛 쪽을 입구 함수를 다시 적은 값으로 견주던 때는 앞의 둘이 안 보였다
    expect(classes(diffs).sort()).toEqual([
      "1× call: 옛 after_meety / 입구 none, addressed: 옛 true / 입구 false (예: edge:follow-expired-down#2)",
      "1× call: 옛 name / 입구 call [설정 명령 꼴] (예: edge:echo-settings#7)",
      "1× call: 옛 solo / 입구 none (예: edge:no-list#3)",
    ]);
    for (const d of diffs) expect(Object.keys(DISAGREE_CLASSES)).toContain(classKey(d));
    expect(t.disagree).toBe(3);
  }, 120_000);

  it("옛 쪽은 옛 길이 실제로 간 갈래다: 정해진 답이 먼저 맡은 말은 부름 꼴을 견주지 않고, 조절 명령의 누가는 받은 갈래에서 온다", async () => {
    ENTRY.mode = "shadow";
    const { m, feed } = await openMeeting({ id: "옛 갈래", participants: ["기헌", "준영"], intensity: "high" });
    await feed({ id: 1, speaker: "기헌", text: "미티야 끼어들지 마" }); // 설정 명령이 먼저 맡음 → 옛 쪽 call 비움, 같음
    await feed({ id: 2, speaker: "손님", text: "미티야 적극적으로 끼어들어" }); // 손님 목소리 → 무시 갈래, 빠른 부름 길로도 안 감 → 다름
    await feed({ id: 3, speaker: "준영", text: "다음 주 화요일에 다시 봐요" }); // 같음
    await feed({ id: 4, speaker: "기헌", text: "미티야, 지난주 회의 정리 다시 해 줄래", echo: true, echoSim: 0.4 }); // 애매한 echo의 부름 → watch로 감 → 다름
    const s = entryShadowOf(m)!;
    expect(s.errors).toBe(0);
    expect(s.agree).toBe(2);
    expect(s.disagree).toBe(2);
    expect(s.byField).toEqual({ call: 2 });
    expect(s.samples.map((x) => [x.uttId, x.old.call, x.entry.call, x.entry.settingsShaped, x.old.control, x.entry.control])).toEqual([
      [2, "name", "call", true, "settings:high:up:outsider", "settings:high:up:outsider"],
      [4, "name", "call", false, "none", "none"],
    ]);
    expect(m.utts.map((u) => [u.entry?.call, u.entry?.control?.kind, u.entry?.control?.member, u.entry?.echo, u.entry?.grade])).toEqual([
      ["call", "settings", "ok", undefined, "caller_now"],
      ["call", "settings", "outsider", undefined, "meeting_talk"],
      ["none", undefined, undefined, undefined, "meeting_talk"],
      ["call", undefined, undefined, "echo", "meeting_talk"],
    ]);
    shutdownMeetings();
  }, 120_000);
});

// ── (나) 순수함 ───────────────────────────────────────
function deepFreeze<T>(x: T): T {
  if (x && typeof x === "object" && !Object.isFrozen(x)) {
    Object.freeze(x);
    for (const v of Object.values(x as Record<string, unknown>)) deepFreeze(v);
  }
  return x;
}
const VIEWS: EntryView[] = [
  { now: 1_000, intensity: "high", participants: ["기헌", "준영"], meetyActedAtUtt: -10, solo: false, spokenTail: [] },
  { now: 1_000, intensity: "low", participants: ["기헌", "준영"], meetyActedAtUtt: 4, solo: false, spokenTail: ["네, 기록에는 그렇게 정해져 있어요."], lastSpokenKind: "answer", awaitCall: { id: 3, until: 2_000 } },
  { now: 3_000, intensity: "mid", participants: [], meetyActedAtUtt: 5, solo: true, spokenTail: ["미티는 지금 회의 기록을 보고 있어요."], lastSpokenKind: "ack", awaitCall: { id: 3, until: 2_000 } },
  { now: 2_000, intensity: "high", participants: ["기헌"], meetyActedAtUtt: 5, solo: false, spokenTail: ["미티야 그건 아니에요"], awaitCall: { id: 4, until: 2_000 } },
];
const TEXTS = [
  ...EDGES.flatMap((e) => e.lines.map((l) => (typeof l.text === "string" ? l.text : "네, 기록에는 그렇게 정해져 있어요."))),
  "",
  "네",
  "미티 목소리는 좀 작네요?",
  "오늘은 여기까지",
];
const INPUTS = (id: number, text: string): EntryInput[] => [
  { id, text, speaker: "기헌", scope: "team" },
  { id, text, speaker: "손님", echo: { screenSim: 0.4 } },
  { id, text, echo: {}, scope: "private:u_1" },
  { id, text, speaker: "준영", scope: { evil: true } },
];

describe("(나) 분류기는 순수하다", () => {
  it("같은 입력이면 같은 판정이고, 얼린 입력과 스냅숏을 고치지 않으며, 시계와 난수를 읽지 않는다", () => {
    const now = vi.spyOn(Date, "now").mockImplementation(() => {
      throw new Error("입구가 시계를 읽었다");
    });
    const rnd = vi.spyOn(Math, "random").mockImplementation(() => {
      throw new Error("입구가 난수를 읽었다");
    });
    try {
      let n = 0;
      for (const view of VIEWS)
        for (const [i, text] of TEXTS.entries())
          for (const raw of INPUTS(i + 1, text)) {
            const before = JSON.stringify([raw, view]);
            const input = deepFreeze(structuredClone(raw));
            const v = deepFreeze(structuredClone(view));
            const a = classifyUtterance(input, v);
            const b = classifyUtterance(input, v);
            expect(b).toEqual(a);
            expect(JSON.stringify([input, v])).toBe(before);
            // 새 객체에서도 같다 (숨은 상태가 없다)
            expect(classifyUtterance(structuredClone(raw), structuredClone(view))).toEqual(a);
            expect(GRADES).toContain(a.grade);
            n++;
          }
      expect(n).toBeGreaterThan(200);
    } finally {
      now.mockRestore();
      rnd.mockRestore();
    }
  });

  it("이어 묻기는 스냅숏의 시각과 기다림만 본다 (경계 포함, 맞장구 제외, 앞 부름보다 뒤의 말만)", () => {
    const view = (now: number): EntryView => ({ now, intensity: "high", participants: ["기헌", "준영"], meetyActedAtUtt: -10, solo: false, spokenTail: [], awaitCall: { id: 3, until: 2_000, speaker: "기헌" } });
    expect(classifyUtterance({ id: 4, text: "예산 얼마였지?", speaker: "기헌" }, view(2_000))).toMatchObject({ call: "follow", followOf: 3, wake: true, grade: "caller_now" });
    expect(classifyUtterance({ id: 4, text: "예산 얼마였지?", speaker: "기헌" }, view(2_001))).toMatchObject({ call: "none", wake: false, grade: "meeting_talk" });
    // 이어 묻기 꼴은 누가 말했든 같다 (오늘 동작). 등급만 앞 부름을 한 그 사람의 말일 때 caller_now다
    expect(classifyUtterance({ id: 4, text: "예산 얼마였지?", speaker: "준영" }, view(2_000))).toMatchObject({ call: "follow", grade: "meeting_talk" });
    expect(classifyUtterance({ id: 4, text: "예산 얼마였지?" }, view(2_000))).toMatchObject({ call: "follow", grade: "meeting_talk" });
    expect(classifyUtterance({ id: 4, text: "네" }, view(1_000)).call).toBe("none");
    expect(classifyUtterance({ id: 3, text: "예산 얼마였지?" }, view(1_000)).call).toBe("none");
    // 부르는 꼴의 새 부름은 기다림에 잇지 않는다
    expect(classifyUtterance({ id: 4, text: "미티야, 예산 얼마였지?" }, view(1_000))).toMatchObject({ call: "call" });
    expect(classifyUtterance({ id: 4, text: "미티야." }, view(1_000))).toMatchObject({ call: "bare" });
    expect(classifyUtterance({ id: 4, text: "이번 달 광고비 정리해요, 미티." }, view(1_000))).toMatchObject({ call: "held" });
  });

  it("등급은 코드가 붙인다: 미티 자기 소리는 self, 부른 사람의 말은 caller_now, 나머지는 meeting_talk. 말이 아닌 사건은 출처로", () => {
    const v: EntryView = { now: 0, intensity: "high", participants: ["기헌"], meetyActedAtUtt: -10, solo: false, spokenTail: ["네, 기록에는 그렇게 정해져 있어요."] };
    expect(classifyUtterance({ id: 1, text: "네, 기록에는 그렇게 정해져 있어요.", echo: {} }, v)).toMatchObject({ echo: "mine", grade: "self", call: "none" });
    expect(classifyUtterance({ id: 1, text: "미티야 끼어들지 마", speaker: "기헌" }, v)).toMatchObject({ grade: "caller_now", control: { kind: "settings", intensity: "low", direction: "down", member: "ok" } });
    // 화자를 모르는 같은 명령도 오늘처럼 받는 갈래(member ok)지만 권한 등급은 아니다
    expect(classifyUtterance({ id: 1, text: "미티야 끼어들지 마" }, v)).toMatchObject({ grade: "meeting_talk", control: { kind: "settings", member: "ok" } });
    expect(classifyUtterance({ id: 1, text: "다음 주 화요일에 다시 봐요" }, v)).toMatchObject({ grade: "meeting_talk", call: "none" });
    expect(["press", "material", "notion", "web", "chat", "nickname", "self", "worker", "timer", "모름", undefined].map(gradeOfSource)).toEqual(["settings", "material", "material", "outside", "outside", "outside", "self", "worker", "timer", "outside", "outside"]);
  });

  it("스위치 값: shadow만 그림자, 나머지는 모두 꺼짐", () => {
    expect(["shadow", " shadow ", "off", "", "on", "1", "SHADOW", undefined].map(entryModeOf)).toEqual(["shadow", "shadow", "off", "off", "off", "off", "off", "off"]);
  });

  it("그림자 표는 크기가 정해져 있다 (수만 세고 다른 판정은 앞쪽 몇 개만, 글은 담지 않는다)", () => {
    const owner = {};
    const a: CallVerdict = { call: "none", wake: false, addressed: false, control: "none", settingsShaped: false, toMeety: false, callShaped: false, end: false };
    for (let i = 0; i < ENTRY_SAMPLES_MAX * 3; i++) noteEntryShadow(owner, i, a, { ...a, call: "call" });
    noteEntryShadow(owner, 999, a, a);
    const s = entryShadowOf(owner)!;
    expect(s.disagree).toBe(ENTRY_SAMPLES_MAX * 3);
    expect(s.agree).toBe(1);
    expect(s.samples).toHaveLength(ENTRY_SAMPLES_MAX);
    expect(s.byField).toEqual({ call: ENTRY_SAMPLES_MAX * 3 });
    expect(JSON.stringify(s.samples)).not.toMatch(/[가-힣]/);
    // 미티 자기 소리로 버린 말은 echo만 견준다
    expect(diffVerdict({ ...a, echo: "mine" }, { ...a, echo: "mine", call: "call" })).toEqual([]);
    expect(diffVerdict({ ...a, echo: "mine" }, { ...a, echo: "echo" })).toEqual(["echo"]);
    // 옛 길이 부름 갈래에 닿지 않은 말(옛 쪽 call 비움)은 call만 빼고 견준다
    const noCall: CallVerdict = { wake: false, addressed: false, control: "none", settingsShaped: false, toMeety: false, callShaped: false, end: false };
    expect(diffVerdict(noCall, { ...a, call: "call" })).toEqual([]);
    expect(diffVerdict(noCall, { ...a, call: "call", wake: true })).toEqual(["wake"]);
  });
});

// ── (다) 출력 같음 ───────────────────────────────────
// 같은 회의를 off와 shadow로 한 번씩 돌려 미티가 낸 사건과 모델에 보낸 입력(역할, 줄, system, user)을 견준다.
// 회의마다 새로 생기는 id(회의, 행동, 스페이스)만 처음 나온 차례의 이름으로 바꾼다. 그 밖의 글자는 그대로 견준다
// 회의 id, 행동 id(uuid)와 저장소 id(sp_…, se_… 같은 짧은 접두어 + 무작위 글자)
const FRESH_ID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\b[a-z]{2,4}_[a-z0-9]{6,}\b/g;
function normalized(x: unknown): string {
  const ids = new Map<string, string>();
  return JSON.stringify(x, null, 1).replace(FRESH_ID, (u) => {
    if (!ids.has(u)) ids.set(u, `<id${ids.size}>`);
    return ids.get(u)!;
  });
}
type Run = { events: string; calls: string; nEvents: number; nCalls: number };
async function runOnce(mode: "off" | "shadow", go: () => Promise<{ m: Meeting; events: OutEvent[] }>): Promise<Run> {
  ENTRY.mode = mode;
  Object.assign(TIMING, savedTiming);
  TIMING.agent = false;
  calls.length = 0;
  const { m, events } = await go();
  await new Promise((r) => setTimeout(r, 30)); // 받침말, 쥔 부름 같은 짧은 타이머가 마저 돌게
  if (mode === "off") {
    // 꺼져 있으면 새 것은 아무것도 안 돈다: Utt에 판정이 없고 그림자 표도 없다
    expect(m.utts.filter((u) => u.entry !== undefined)).toEqual([]);
    expect(entryShadowOf(m)).toBeUndefined();
  } else expect(m.utts.every((u) => u.entry !== undefined)).toBe(true);
  const out = { events: normalized(events), calls: normalized(calls), nEvents: events.length, nCalls: calls.length };
  shutdownMeetings();
  return out;
}

describe("(다) MEETY_ENTRY=off와 shadow에서 낸 사건과 모델 입력이 같다", () => {
  // 일곱 역할의 꺼낼 때 대본 하나씩, 어긋남(A), 부름(Q), 1:1 부름(S3), 갈래 채우기 회의 전부
  const PICK = ["A", "OG1", "RC1", "FB1", "SC1", "QM1", "SG1", "AG1", "Q", "S3"];
  const report: string[] = [];
  afterAll(() => console.log(["[off와 shadow 견주기]", ...report].join("\n")));

  for (const id of PICK)
    it(`대본 ${id}`, async () => {
      const item = scenarioCorpus().find((x) => x.id === id)!;
      expect(item, id).toBeTruthy();
      const off = await runOnce("off", () => runItem(item, 5));
      const sh = await runOnce("shadow", () => runItem(item, 5));
      report.push(`${id}: 사건 ${off.nEvents}/${sh.nEvents}, 모델 호출 ${off.nCalls}/${sh.nCalls}`);
      expect(off.nCalls).toBeGreaterThan(0);
      expect(sh.events).toBe(off.events);
      expect(sh.calls).toBe(off.calls);
    }, 60_000);

  for (const e of EDGES)
    it(`갈래 채우기 ${e.id}`, async () => {
      const off = await runOnce("off", () => runEdge(e, 5));
      const sh = await runOnce("shadow", () => runEdge(e, 5));
      report.push(`${e.id}: 사건 ${off.nEvents}/${sh.nEvents}, 모델 호출 ${off.nCalls}/${sh.nCalls}`);
      expect(sh.events).toBe(off.events);
      expect(sh.calls).toBe(off.calls);
    }, 60_000);
});

// ── (라) 범위 ─────────────────────────────────────────
describe("(라) 모르거나 깨진 범위는 가장 좁게 읽는다", () => {
  it("team과 private:<id>만 그대로, 나머지는 받는 사람 없는 사설", () => {
    expect(readScope("team")).toBe("team");
    expect(readScope("private:u_42")).toBe("private:u_42");
    for (const bad of [undefined, null, "", "Team", " team", "public", "private:", "private: u", "private:a b", "private:a:b", "private:\u0000x", "private:‮x", `private:${"x".repeat(129)}`, 1, {}, ["team"], { scope: "team" }]) expect(readScope(bad), JSON.stringify(bad)).toBe(NARROWEST_SCOPE);
    expect(NARROWEST_SCOPE).toBe("private:");
  });
  it("둘을 합치면 좁은 쪽, 사설끼리 다르면 아무에게도 안 감", () => {
    expect(narrowerScope("team", "team")).toBe("team");
    expect(narrowerScope("team", "private:u_1")).toBe("private:u_1");
    expect(narrowerScope("private:u_1", "team")).toBe("private:u_1");
    expect(narrowerScope("private:u_1", "private:u_1")).toBe("private:u_1");
    expect(narrowerScope("private:u_1", "private:u_2")).toBe(NARROWEST_SCOPE);
    expect(narrowerScope("team", "깨진 값")).toBe(NARROWEST_SCOPE);
  });
  it("입구 판정에서도: 범위를 안 주거나 깨진 값을 주면 가장 좁게", () => {
    const v: EntryView = { now: 0, intensity: "high", participants: [], meetyActedAtUtt: -10, solo: false, spokenTail: [] };
    expect(classifyUtterance({ id: 1, text: "미티야 안녕" }, v).scope).toBe(NARROWEST_SCOPE);
    expect(classifyUtterance({ id: 1, text: "미티야 안녕", scope: "teams" }, v).scope).toBe(NARROWEST_SCOPE);
    expect(classifyUtterance({ id: 1, text: "미티야 안녕", scope: "team" }, v).scope).toBe("team");
  });
});

// ── (마) 출처 등급과 echo 문턱 ─────────────────────────
// target.md 6절: 등급은 여덟이고 코드가 붙인다. 권한(승인, 설정 넓히기)을 세울 수 있는 것은 settings와 caller_now뿐이다 (9절 "지시와 자료 나누기").
// 그래서 caller_now는 코드가 세운 부름이나 조절 명령이고, 그 목소리가 참여자 목록에서 확인됐을 때만이다. 표마다 그 등급이 되는 것과 안 되는 것을 하나 넘게 둔다
describe("(마) 출처 등급 여덟 가지 (되는 것과 안 되는 것)", () => {
  const P = ["기헌", "준영"];
  const v = (over: Partial<EntryView> = {}): EntryView => ({ now: 1_000, intensity: "high", participants: P, meetyActedAtUtt: -10, solo: false, spokenTail: ["네, 기록에는 그렇게 정해져 있어요."], ...over });
  const utt = (input: Omit<EntryInput, "id">, over?: Partial<EntryView>) => classifyUtterance({ id: 5, ...input }, v(over)).grade;
  type Row = { why: string; got: () => Grade };
  const TABLE: Record<Grade, { yes: Row[]; no: Row[] }> = {
    settings: {
      yes: [{ why: "화면 누름", got: () => gradeOfSource("press") }],
      no: [
        { why: "글 채널 글은 누름이 아니다", got: () => gradeOfSource("chat") },
        { why: "출처 이름이 settings여도 누름(press)만 센다", got: () => gradeOfSource("settings") },
        { why: "말로 화면 확인을 했다고 해도 말은 누름이 아니다", got: () => utt({ text: "미티야 화면에서 확인 눌렀어", speaker: "기헌" }) },
      ],
    },
    caller_now: {
      yes: [
        { why: "확인된 참여자의 부름", got: () => utt({ text: "미티야, 시장 규모 얼마야?", speaker: "기헌" }) },
        { why: "확인된 참여자의 맨 부름", got: () => utt({ text: "미티야.", speaker: "기헌" }) },
        { why: "확인된 참여자의 쥐는 부름", got: () => utt({ text: "이번 달 광고비 정리해요, 미티.", speaker: "준영" }) },
        { why: "앞 부름을 한 그 사람의 이어 묻기", got: () => utt({ text: "예산 얼마였지?", speaker: "기헌" }, { awaitCall: { id: 4, until: 2_000, speaker: "기헌" } }) },
        { why: "확인된 참여자의 조절 명령", got: () => utt({ text: "미티야 끼어들지 마", speaker: "준영" }) },
        { why: "확인된 참여자의 이미 조용함 명령", got: () => utt({ text: "끼어들지 마", speaker: "기헌" }, { intensity: "low" }) },
      ],
      no: [
        { why: "화자를 모르는 부름", got: () => utt({ text: "미티야, 시장 규모 얼마야?" }) },
        { why: "참여자 목록에 없는 목소리의 부름", got: () => utt({ text: "미티야, 시장 규모 얼마야?", speaker: "손님" }) },
        { why: "목록이 없어 확인 못 한 목소리의 부름", got: () => utt({ text: "미티야, 시장 규모 얼마야?", speaker: "기헌" }, { participants: [] }) },
        { why: "화자를 모르는 조절 명령 (오늘처럼 받지만 권한은 아님)", got: () => utt({ text: "미티야 끼어들지 마" }) },
        { why: "참여자 목록에 없는 목소리의 조절 명령", got: () => utt({ text: "미티야 적극적으로 끼어들어", speaker: "손님" }, { intensity: "low" }) },
        { why: "목록이 없어 확인 못 한 목소리의 조절 명령", got: () => utt({ text: "미티야 끼어들지 마", speaker: "기헌" }, { participants: [] }) },
        { why: "미티 말 바로 뒤 물음 (대답할지 모델이 정함)", got: () => utt({ text: "너는 어떻게 생각해?", speaker: "기헌" }, { meetyActedAtUtt: 4, lastSpokenKind: "answer" }) },
        { why: "1:1에서 이름 없이 한 말 (대답할지 모델이 정함)", got: () => utt({ text: "이번 주 일정 어떻게 하지", speaker: "기헌" }, { solo: true }) },
        { why: "다른 사람이 한 부름에 잇는 말", got: () => utt({ text: "예산 얼마였지?", speaker: "준영" }, { awaitCall: { id: 4, until: 2_000, speaker: "기헌" } }) },
        { why: "화자를 모르는 부름에 잇는 말", got: () => utt({ text: "예산 얼마였지?", speaker: "준영" }, { awaitCall: { id: 4, until: 2_000 } }) },
        { why: "이름은 있지만 부르는 꼴이 아님", got: () => utt({ text: "미티 목소리는 좀 작네요", speaker: "기헌" }) },
        { why: "미티 말일 수 있는 애매한 echo의 부름", got: () => utt({ text: "미티야, 시장 규모 얼마야?", speaker: "기헌", echo: { screenSim: 0.4 } }) },
        { why: "말이 아닌 사건은 어느 출처도 caller_now가 아니다", got: () => (["press", "material", "notion", "web", "chat", "nickname", "self", "worker", "timer"].map(gradeOfSource).includes("caller_now") ? "caller_now" : "outside") },
      ],
    },
    meeting_talk: {
      yes: [
        { why: "참여자의 보통 말", got: () => utt({ text: "다음 주 화요일에 다시 봐요", speaker: "준영" }) },
        { why: "화자를 모르는 보통 말", got: () => utt({ text: "다음 주 화요일에 다시 봐요" }) },
      ],
      no: [
        { why: "확인된 참여자의 부름은 회의 말이 아니라 부른 사람의 말", got: () => utt({ text: "미티야, 시장 규모 얼마야?", speaker: "기헌" }) },
        { why: "미티 자기 소리", got: () => utt({ text: "네, 기록에는 그렇게 정해져 있어요.", echo: {} }) },
      ],
    },
    material: {
      yes: [
        { why: "올린 자료", got: () => gradeOfSource("material") },
        { why: "노션", got: () => gradeOfSource("notion") },
      ],
      no: [
        { why: "웹은 자료가 아니라 바깥", got: () => gradeOfSource("web") },
        { why: "회의 말은 자료가 아니다", got: () => utt({ text: "자료 3쪽에 그렇게 적혀 있어요", speaker: "기헌" }) },
      ],
    },
    outside: {
      yes: [
        { why: "웹", got: () => gradeOfSource("web") },
        { why: "글 채널 글", got: () => gradeOfSource("chat") },
        { why: "닉네임", got: () => gradeOfSource("nickname") },
        { why: "모르는 출처는 가장 약한 바깥으로", got: () => gradeOfSource("모름") },
      ],
      no: [
        { why: "노션은 바깥이 아니라 자료", got: () => gradeOfSource("notion") },
        { why: "목록에 없는 목소리도 회의에서 들린 말이다 (바깥이 아니라 회의 말)", got: () => utt({ text: "다음 주 화요일에 다시 봐요", speaker: "손님" }) },
      ],
    },
    self: {
      yes: [
        { why: "미티 말과 겹치는 echo", got: () => utt({ text: "네, 기록에는 그렇게 정해져 있어요.", echo: {} }) },
        { why: "미티 자신의 말 사건", got: () => gradeOfSource("self") },
      ],
      no: [
        { why: "echo가 아닌 같은 글은 사람 말", got: () => utt({ text: "네, 기록에는 그렇게 정해져 있어요.", speaker: "기헌" }) },
        { why: "겹침이 문턱(0.5) 그대로면 미티 소리로 안 본다", got: () => utt({ text: "광고 집행 일정을 다시 맞춰 봅시다", echo: { screenSim: ECHO_MINE_MIN } }, { spokenTail: [] }) },
      ],
    },
    worker: {
      yes: [{ why: "일꾼 보고", got: () => gradeOfSource("worker") }],
      no: [
        { why: "비슷한 이름은 일꾼이 아니다", got: () => gradeOfSource("workers") },
        { why: "회의 말은 일꾼 보고가 아니다", got: () => utt({ text: "조사 끝났다고 보고 왔어요", speaker: "기헌" }) },
      ],
    },
    timer: {
      yes: [{ why: "타이머 일", got: () => gradeOfSource("timer") }],
      no: [
        { why: "대소문자가 다르면 모르는 출처", got: () => gradeOfSource("Timer") },
        { why: "시간 말은 타이머가 아니다", got: () => utt({ text: "십 분 뒤에 다시 모여요", speaker: "기헌" }) },
      ],
    },
  };

  it("여덟 등급이 모두 표에 있고, 권한 등급은 settings와 caller_now 둘뿐이다", () => {
    expect(Object.keys(TABLE).sort()).toEqual([...GRADES].sort());
    expect([...AUTHORITY_GRADES].sort()).toEqual(["caller_now", "settings"]);
    for (const g of GRADES) {
      expect(TABLE[g].yes.length, g).toBeGreaterThan(0);
      expect(TABLE[g].no.length, g).toBeGreaterThan(0);
    }
  });
  for (const g of GRADES)
    it(`${g}: 되는 것은 ${g}, 안 되는 것은 ${g}가 아니다`, () => {
      for (const r of TABLE[g].yes) expect(r.got(), r.why).toBe(g);
      for (const r of TABLE[g].no) expect(r.got(), r.why).not.toBe(g);
    });

  it("gradeOfUtterance는 사실 몇 개만 보고 정한다 (꼴과 조절 명령, echo, 확인된 화자, 앞 부름의 화자)", () => {
    const base = { participants: P };
    expect(gradeOfUtterance({ ...base, call: "call", control: false, speaker: "기헌" })).toBe("caller_now");
    expect(gradeOfUtterance({ ...base, call: "none", control: true, speaker: "기헌" })).toBe("caller_now");
    expect(gradeOfUtterance({ ...base, call: "call", control: true, speaker: "기헌", echo: "echo" })).toBe("meeting_talk");
    expect(gradeOfUtterance({ ...base, call: "call", control: false, speaker: "기헌", echo: "mine" })).toBe("self");
    expect(gradeOfUtterance({ ...base, call: "call", control: false, speaker: "기헌", echo: "human" })).toBe("caller_now");
    expect(gradeOfUtterance({ ...base, call: "follow", control: false, speaker: "기헌", callerSpeaker: "기헌" })).toBe("caller_now");
    expect(gradeOfUtterance({ ...base, call: "follow", control: false, speaker: "기헌" })).toBe("meeting_talk");
    for (const call of ["after_meety", "solo", "name", "none"] as const) expect(gradeOfUtterance({ ...base, call, control: false, speaker: "기헌" }), call).toBe("meeting_talk");
    // 이름 글자만 본다: 같은 이름이면 다른 사람도 지난다 (신원 구멍, tests/identity)
    expect(gradeOfUtterance({ participants: ["기헌", "기헌"], call: "call", control: false, speaker: "기헌" })).toBe("caller_now");
  });
});

describe("(마) echo 문턱 양쪽 (입구와 옛 길이 같은 쪽으로 가른다)", () => {
  // 미티 말과도 화면 여는 말과도 거의 안 겹치는 긴 글. 겹침은 화면이 잰 값(screenSim)이 정한다
  const TEXT = "광고 집행 일정을 다시 맞춰 봅시다";
  const eps = 1e-9;
  const view: EntryView = { now: 0, intensity: "high", participants: ["기헌"], meetyActedAtUtt: -10, solo: false, spokenTail: [] };
  it("글 자체의 겹침은 사람 말 문턱 밑이다 (전제)", () => {
    expect(echoOf(TEXT, []).sim).toBeLessThan(ECHO_HUMAN_MAX);
  });
  const CASES: [number, "mine" | "echo" | "human", Grade][] = [
    [ECHO_MINE_MIN + eps, "mine", "self"], // 0.5를 넘으면 미티 자기 소리
    [ECHO_MINE_MIN, "echo", "meeting_talk"], // 0.5 그대로는 애매
    [ECHO_HUMAN_MAX, "echo", "meeting_talk"], // 0.3 그대로도 애매
    [ECHO_HUMAN_MAX - eps, "human", "meeting_talk"], // 0.3 밑이면 사람 말
  ];
  for (const [sim, as, grade] of CASES)
    it(`screenSim ${sim} → ${as}, 등급 ${grade}`, () => {
      expect(echoOf(TEXT, [], sim).as).toBe(as);
      const e = classifyUtterance({ id: 2, text: TEXT, speaker: "기헌", echo: { screenSim: sim } }, view);
      expect(e.echo).toBe(as);
      expect(e.grade).toBe(grade);
      // 부르는 꼴이어도 애매한 echo는 권한 등급이 아니다. 사람 말 쪽이면 확인된 참여자의 부름이라 caller_now
      const call = classifyUtterance({ id: 2, text: `미티야, ${TEXT}`, speaker: "기헌", echo: { screenSim: sim } }, view);
      expect(call.grade).toBe(as === "mine" ? "self" : as === "human" ? "caller_now" : "meeting_talk");
    });

  it("진짜 발화 길: 같은 네 값을 옛 길과 입구가 같은 쪽으로 가른다 (그림자 다름 0)", async () => {
    ENTRY.mode = "shadow";
    const { m, feed } = await openMeeting({ id: "echo 문턱", participants: ["기헌", "준영"], intensity: "high" });
    let id = 0;
    for (const [sim] of CASES) await feed({ id: ++id, speaker: "기헌", text: TEXT, echo: true, echoSim: sim });
    const s = entryShadowOf(m)!;
    expect(m.echoLog.map((x) => x.as)).toEqual(CASES.map((c) => c[1]));
    expect(s.errors).toBe(0);
    expect(s.disagree).toBe(0);
    expect(s.agree).toBe(CASES.length);
    // 미티 소리로 버린 말은 Utt가 없다. 나머지 셋의 등급
    expect(m.utts.map((u) => [u.id, u.entry?.echo, u.entry?.grade])).toEqual([
      [2, "echo", "meeting_talk"],
      [3, "echo", "meeting_talk"],
      [4, "human", "meeting_talk"],
    ]);
    shutdownMeetings();
  });
});
