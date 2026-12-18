// 역할 일곱 개(+어긋남)가 회의 중 화면에 실제로 뜨는지: 역할별 대본(tests/live/scenarios)을 진짜 두뇌에 흘리고
// 모델만 가짜(고정 응답)로 바꿔 끼운다. 나온 이벤트를 화면 리듀서에 넣어 화면 값(liveView)에 그 역할이 보이는지 본다.
// REPLAY_OUT=1이면 이벤트를 src/components/live-ui/replays/{이름}.json으로 적는다 (?replay= 시안, 스크린샷).
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { z } from "zod";
import { ingestFile } from "../../src/lib/ingest";
import type { Extractor } from "../../src/lib/ingest/extract";
import { addMember, createSpace } from "../../src/lib/service";
import type { ModelRole, RoleKind } from "../../src/lib/live/contract";
import { bindDoc, getFacts } from "../../src/lib/live/docs";
import { setLlm, type CallInput, type LlmFn } from "../../src/lib/live/llm";
import { onGap, onUtterance, resetTemplateCache, shutdownMeetings, startMeeting, subscribe, TIMING, type Meeting } from "../../src/lib/live/meeting";
import { CHECKLIST_SYSTEM, FEEDBACK_SYSTEM, PLAN_SYSTEM, SECOND_SYSTEM, STATE_SYSTEM, STRUCTURE_SYSTEM, SUGGEST_SYSTEM, TEMPLATE_SYSTEM, VERIFY_SYSTEM, WATCH_SYSTEM, ANSWER_SYSTEM, SOLO_SYSTEM } from "../../src/lib/live/prompts";
import { parseScenario } from "../../src/lib/live/scenario";
import { initState, reduce, type LiveAction, type LiveState } from "../../src/components/live/state";
import { liveView } from "../../src/components/live-ui/view-model";

const tmp = path.join(process.cwd(), "tests", ".tmp", `roles-${process.pid}`);
process.env.GALPI_INGEST_DIR = path.join(tmp, "ingest");

// 대본들이 기대는 기록 (줄마다 사실 하나)
const PLAN = `# 팀 기획 메모
제출 마감은 11월 2일이다.
9/22 회의: 구글 캘린더 연동은 이번 범위에 비해 너무 크다는 의견이 있었다.
입구는 웹 중심으로 하고 디스코드 봇은 2단계로 한다.
녹음은 브라우저 녹음과 붙여넣기를 함께 받는다.
발표 첫 장은 회의에서 결정이 어긋난 실제 장면으로 시작하자는 멘토 의견이 있었다.
시연 영상 담당은 아직 정하지 않았다.
`;
const lineExtractor: Extractor = async ({ chunks }) => ({
  facts: chunks.flatMap((c, i) =>
    c.text
      .split("\n")
      .map((l) => l.replace(/^[-#\s]+/, "").trim())
      .filter(Boolean)
      .map((l) => ({ chunk: i, kind: "plan" as const, text: l, quote: l, keys: [] })),
  ),
  usage: { model: "fake", input_tokens: 0, output_tokens: 0, cost_usd: 0, ms: 0, calls: 1 },
});
let DOC = "";
const F: Record<string, string> = {};
const fact = (word: string) => getFacts(DOC).find((f) => f.text.includes(word))!.id;

// ── 가짜 모델: 대본 글에 걸리는 말이 있으면 고정 응답 ──
const KIND = new Map<string, string>([
  [WATCH_SYSTEM, "watch"], [SECOND_SYSTEM, "second"], [TEMPLATE_SYSTEM, "template"], [VERIFY_SYSTEM, "verify"], [ANSWER_SYSTEM, "answer"], [CHECKLIST_SYSTEM, "checklist"],
  [FEEDBACK_SYSTEM, "feedback"], [STRUCTURE_SYSTEM, "structure"], [SUGGEST_SYSTEM, "suggest"], [SOLO_SYSTEM, "solo"], [STATE_SYSTEM, "state"], [PLAN_SYSTEM, "plan"],
]);
type Agree = { on: string; title: string; to: string; from?: string };
const fake = { agree: null as Agree | null, conflictOn: "", plan: { on: "", text: "NONE" } };
const stat = (role: string) => ({ role, model: "fake", ms: 1, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 });
const fakeLlm = (async (role: ModelRole, input: CallInput<z.ZodType>) => {
  const kind = KIND.get(input.system[0]) ?? (input.system[0].startsWith("회의 중간 요약") ? "summary" : "speak");
  const said = input.user.split(/## 이번 발화[^\n]*\n/)[1] ?? "";
  let text = "NONE";
  let out: unknown;
  if (kind === "watch") {
    const hit = !!fake.conflictOn && said.includes(fake.conflictOn);
    const a = fake.agree && said.includes(fake.agree.on) ? fake.agree : null;
    text = JSON.stringify({
      conflict: { found: hit, node_ids: [], fact_ids: hit ? [F.rec] : [], said: hit ? "붙여넣기만" : "", against: hit ? "기록" : "" },
      agreement: { found: !!a, title: a?.title ?? "", from: a?.from ?? null, to: a?.to ?? "", utt_ids: [1] },
      call: { addressed: false, want: "none", question: "" },
      resolved: [],
    });
    input.onText?.(text);
  } else if (kind === "template") {
    const ids = [...input.user.matchAll(/^(\S+) \|/gm)].map((x) => x[1]);
    text = ids.map((id) => `${id} | 10월 10일에 녹음은 브라우저 녹음과 붙여넣기를 함께 받기로 정했어요.`).join("\n");
  } else if (kind === "verify") text = `OK\n반대\n근거: ${F.rec}`;
  else if (kind === "second") text = "NO\n맞는 말\n근거:";
  else if (kind === "answer") {
    text = /언제였지/.test(input.user) ? `11월 2일이 마감이에요.\n근거: ${F.due}` : "NONE";
    input.onText?.(text);
  } else if (kind === "feedback") text = `9월 22일에 캘린더 연동은 범위가 너무 크다는 의견이 있었는데, 다른 안은 없었나요?\n근거: ${F.cal}`;
  else if (kind === "structure") text = `{"topic":"입구","a_label":"기헌","a":"웹을 먼저","b_label":"준영","b":"봇을 먼저"}`;
  else if (kind === "suggest") text = `회의에서 결정이 어긋난 실제 장면으로 시작하는 건 어때요?\n근거: ${F.first}`;
  else if (kind === "plan") text = fake.plan.on && input.user.includes(fake.plan.on) ? fake.plan.text : "NONE";
  else if (kind === "state") text = JSON.stringify({ topic: "발표 준비", decided: [], open: ["시연 영상 담당"], todos: [{ text: "11/2 제출", ids: [F.due] }] });
  else if (kind === "checklist") out = { items: [] };
  else if (kind === "summary") text = "요약";
  else text = fake.conflictOn ? "10월 10일에 녹음은 둘 다 받기로 정했어요." : "NONE";
  if (out === undefined) out = input.schema ? input.schema.parse(JSON.parse(text)) : text;
  return { text, out, stat: stat(role) };
}) as LlmFn;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function settle(m: Meeting) {
  await sleep(5);
  while (m.busy > 0) await sleep(5);
}

beforeAll(async () => {
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  setLlm(fakeLlm);
  process.env.LIVE_AUTO_PROCESS = "0";
  const file = path.join(tmp, "role-plan.md");
  fs.writeFileSync(file, PLAN);
  DOC = (await ingestFile(file, { extractor: lineExtractor })).info.id;
  Object.assign(F, { due: fact("11월 2일"), cal: fact("캘린더"), rec: fact("붙여넣기"), first: fact("발표 첫 장") });
});
afterAll(() => {
  setLlm(null);
  shutdownMeetings();
});

// 대본 하나를 회의로 흘리고, 화면이 받는 순서대로 LiveAction을 모은다.
// 미티 소리는 화면이 바로 첫 문장을 읽고(sentence 0), 다음 사람 말 전에 다 읽었다고(spoken) 친다
async function run(file: string, o: { participation?: number; roles?: RoleKind[]; agent?: boolean } = {}) {
  const sc = parseScenario(fs.readFileSync(path.join("tests/live/scenarios", file), "utf8"));
  resetTemplateCache();
  TIMING.agent = !!o.agent;
  TIMING.paceScale = o.agent ? 0.002 : 1;
  TIMING.openingDelayMs = o.agent ? 5 : 1500;
  TIMING.cooldownMs = o.agent ? 0 : 20_000;
  const sp = createSpace(`roles-${file}`);
  for (const p of sc.participants) addMember(sp.id, p);
  bindDoc(sp.id, DOC);
  const roles = o.roles ?? sc.roles;
  const m = startMeeting({
    spaceId: sp.id,
    title: sc.title,
    agenda: sc.agenda,
    intensity: sc.intensity,
    docIds: [DOC],
    participants: sc.participants,
    ...(o.participation !== undefined ? { participation: o.participation } : {}),
    ...(roles ? { roles: Object.fromEntries(["conflict", "owner_gap", "structure", "quiet_member", "research", "feedback", "suggest"].map((r) => [r, roles.includes(r as RoleKind)])) } : {}),
  });
  const acts: LiveAction[] = [];
  let open: string | null = null;
  subscribe(m, (ev) => {
    if (ev.type === "latency" || (ev.type === "prepare" && ev.actionId === "templates")) return;
    acts.push({ src: "agent", ev } as LiveAction);
    if (ev.type === "speak") {
      acts.push({ src: "ui", type: "sentence", actionId: ev.actionId, index: 0 });
      open = ev.actionId;
    }
  });
  await m.templatesReady;
  if (o.agent) await sleep(40);
  await settle(m);
  let id = 0;
  for (const l of sc.lines) {
    if (open) acts.push({ src: "ui", type: "spoken", actionId: open });
    open = null;
    id++;
    acts.push({ src: "voice", ev: { type: "final", id, t0: id, t1: id + 1, text: l.text, speaker: l.speaker } });
    onUtterance(m, { id, t0: id, t1: id + 1, text: l.text, speaker: l.speaker });
    await settle(m);
    onGap(m, id, l.pauseAfterMs ? 1500 : 800);
    if (o.agent && l.pauseAfterMs) await sleep(40);
    await settle(m);
  }
  return { sc, acts, participation: m.participation };
}

// 모은 이벤트를 화면 리듀서로 하나씩 넣으며 처음으로 보이는 때를 찾는다
function firstSeen(acts: LiveAction[], see: (s: LiveState) => boolean) {
  let s = initState("mid");
  for (let i = 0; i < acts.length; i++) {
    s = reduce(s, acts[i]);
    if (see(s)) return { at: i, state: s };
  }
  return null;
}

const OUT = path.join("src/components/live-ui/replays");
function save(name: string, r: { sc: { title: string; participants: string[] }; acts: LiveAction[]; participation: number }, at: number) {
  if (process.env.REPLAY_OUT !== "1") return;
  fs.mkdirSync(OUT, { recursive: true });
  const { sc, acts, participation } = r;
  fs.writeFileSync(path.join(OUT, `${name}.json`), JSON.stringify({ title: sc.title, participants: sc.participants, participation, at, acts }, null, 1) + "\n");
}

const roleOf = (k: RoleKind) => ({ conflict: "지난 결정 확인", owner_gap: "담당 챙기기", structure: "의견 정리", quiet_member: "조용한 팀원", research: "팀 자료 찾기", feedback: "피드백", suggest: "제안" })[k];

describe("역할별 대본 → 회의 중 화면", () => {
  it("어긋남 (C-change): 말하기 전 왜 카드, 말할 때 역할 이름과 근거 카드", async () => {
    fake.conflictOn = "붙여넣기만";
    fake.agree = { on: "좋아요", title: "입구", from: "웹 중심", to: "디스코드 봇 중심" };
    const r = await run("C-change.md");
    const { acts } = r;
    const why = firstSeen(acts, (s) => liveView(s).why?.role === roleOf("conflict"));
    const said = firstSeen(acts, (s) => liveView(s).speech?.role === roleOf("conflict"));
    expect(why, "왜 카드").not.toBeNull();
    expect(said, "말").not.toBeNull();
    const v = liveView(said!.state);
    expect(v.card?.kind).toBeTruthy();
    save("conflict", r, why!.at);
    save("conflict_speaking", r, said!.at + 1); // 첫 문장을 읽는 중
  });

  it("역할 빈칸 (OG1): 합의 뒤 '누가 맡을까요?'가 담당 챙기기로 뜬다", async () => {
    fake.conflictOn = "";
    fake.agree = { on: "좋아요", title: "리허설", to: "토요일 오후 세 시" };
    const r = await run("OG1-owner-gap.md");
    const { acts } = r;
    const seen = firstSeen(acts, (s) => {
      const v = liveView(s);
      return v.speech?.role === roleOf("owner_gap") || v.hands.some((h) => h.role === roleOf("owner_gap"));
    });
    expect(seen).not.toBeNull();
    expect(liveView(seen!.state).speech?.now ?? liveView(seen!.state).hands[0]?.preview).toMatch(/누가 맡/);
    save("owner_gap", r, seen!.at);
  });

  it("리서치 카드 (RC1): 말 없이 온 카드가 화면에 따로 뜨고 출처가 붙는다", async () => {
    fake.agree = null;
    const r = await run("RC1-research.md");
    const { acts } = r;
    const seen = firstSeen(acts, (s) => !!liveView(s).shown);
    expect(seen).not.toBeNull();
    const spec = liveView(seen!.state).shown!.spec;
    expect(spec.kind === "text" && spec.lines.join(" ")).toMatch(/11월 2일.*출처/);
    save("research", r, seen!.at);
  });

  it("피드백 (FB1): 반론 없이 정하면 질문 한 번이 피드백으로 (다이얼 5는 손들기)", async () => {
    fake.agree = { on: "좋아요", title: "캘린더 연동", to: "구글 캘린더 연동까지 넣기" };
    const r = await run("FB1-feedback.md");
    const { acts } = r;
    const seen = firstSeen(acts, (s) => {
      const v = liveView(s);
      return v.hands.some((h) => h.role === roleOf("feedback")) || v.speech?.role === roleOf("feedback");
    });
    expect(seen).not.toBeNull();
    save("feedback", r, seen!.at);
  });

  it("갈등 구조 (SC1): 손 든 카드에 두 입장 비교가 같이 뜬다", async () => {
    fake.agree = null;
    const r = await run("SC1-structure.md");
    const { acts } = r;
    const seen = firstSeen(acts, (s) => liveView(s).hands.some((h) => h.role === roleOf("structure") && h.card?.kind === "compare"));
    expect(seen).not.toBeNull();
    save("structure", r, seen!.at);
  });

  it("조용한 멤버 (QM1): 지호 화면에만 뜨고 호스트 화면에는 안 뜬다", async () => {
    const r = await run("QM1-quiet-member.md");
    const { acts } = r;
    const ev = acts.find((a) => a.src === "agent" && a.ev.type === "private");
    expect(ev && ev.src === "agent" && ev.ev.type === "private" && ev.ev.to).toBe("지호");
    const mine = firstSeen(acts, (s) => liveView(s, { me: "지호", host: false }).privates.length > 0);
    expect(mine).not.toBeNull();
    expect(liveView(mine!.state).privates).toHaveLength(0); // 호스트(이 화면) 몫이 아니다
    save("quiet_member", r, mine!.at);
  });

  it("제안 (SG1): 다이얼 5는 소리 없이 제안 카드가 뜬다", async () => {
    const r = await run("SG1-suggest.md");
    const { acts } = r;
    const seen = firstSeen(acts, (s) => liveView(s).shown?.spec.kind === "text");
    expect(seen).not.toBeNull();
    const spec = liveView(seen!.state).shown!.spec;
    expect(spec.kind === "text" && spec.title).toBe("미티의 제안");
    save("suggest", r, seen!.at);
  });

  it("제안 1:1 (AG1): 침묵에 먼저 꺼낸 말이 제안으로 뜬다", async () => {
    fake.plan = { on: "뭐부터 해야 할지", text: `TODO\n11월 2일 제출이라 발표 자료부터 이번 주에 끝내면 어때요?\n근거: ${F.due}` };
    const r = await run("AG1-solo-planning.md", { agent: true, participation: 7 });
    const { acts } = r;
    fake.plan = { on: "", text: "NONE" };
    const seen = firstSeen(acts, (s) => liveView(s).speech?.role === roleOf("suggest") || liveView(s).why?.role === roleOf("suggest"));
    expect(seen).not.toBeNull();
    save("suggest_solo", r, seen!.at);
  });
});
