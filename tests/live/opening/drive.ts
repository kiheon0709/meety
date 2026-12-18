// 여는 말 시험 틀: 합치기 문이 쓰는 정해진 빠르기 대본 재생(scripts/live-lib.ts runScenario)을 진짜 두뇌와 가짜 모델로,
// 가짜 시계 위에서 돌린다. 가짜 모델은 호출마다 정해진 만큼 늦게 답한다 (모델 응답 속도를 바꿔 넣는 자리).
// 저장소(live-store)는 시험 파일이 vi.mock으로 바꿔 끼운다 (same-output과 같다).
import crypto from "node:crypto";
import { vi } from "vitest";
import type { z } from "zod";
import type { ModelRole } from "../../../src/lib/live/contract";
import { setLlm, type CallInput, type LlmFn } from "../../../src/lib/live/llm";
import * as meeting from "../../../src/lib/live/meeting";
import type { Meeting } from "../../../src/lib/live/meeting";
import { AGREE_SYSTEM, CHECKLIST_SYSTEM, PLAN_SYSTEM, STATE_SYSTEM, SUMMARY_SYSTEM, TEMPLATE_SYSTEM, WATCH_SYSTEM } from "../../../src/lib/live/prompts";
import { DECIDE_SYSTEM } from "../../../src/lib/ai/decide";
import { OPEN_TRIGGER } from "../../../src/lib/live/brain/proactive";
import { OPENING, openingOf, type OpeningMode } from "../../../src/lib/live/opening";
import { runScenario, type Driver, type Got, type RunResult, type Snap } from "../../../scripts/live-lib";
import type { Scenario } from "../../../src/lib/live/scenario";
import { BASE_TIMING, EPOCH } from "../same-output/harness";

// 호출 자리마다 늦는 시간 (ms)
export interface Latency {
  templates: number; // 미리 만든 말 (회의 시작 때 한 번, 미티가 준비되는 때를 정한다)
  state: number; // 상태 메모
  plan: number; // 먼저 꺼내기 판단 (여는 말 판단도 이것)
  other: number; // 그 밖 (decide, watch, 체크리스트, 요약)
}
export const OPENING_TEXT = "오늘 안건부터 볼까요? 어디부터 할지 정해 봐요.";

const KINDS: Record<string, string> = { [TEMPLATE_SYSTEM]: "template", [STATE_SYSTEM]: "state", [PLAN_SYSTEM]: "plan", [WATCH_SYSTEM]: "watch", [DECIDE_SYSTEM]: "decide", [CHECKLIST_SYSTEM]: "checklist", [AGREE_SYSTEM]: "agree", [SUMMARY_SYSTEM]: "summary" };
const kindOf = (s: string) => KINDS[s] ?? "other";

export function slowModel(lat: Latency): LlmFn {
  return (async (role: ModelRole, input: CallInput<z.ZodType>) => {
    const kind = kindOf(input.system[0]);
    const wait = kind === "template" ? lat.templates : kind === "state" ? lat.state : kind === "plan" ? lat.plan : lat.other;
    await new Promise((r) => setTimeout(r, wait));
    let text = "NONE";
    let out: unknown;
    switch (kind) {
      case "template":
        text = [...input.user.matchAll(/^(\S+) \| .*?: (.+)$/gm)].map(([, id, body]) => `${id} | 잠깐만요, 정한 건 이거예요: ${body.slice(0, 20)}`).join("\n");
        break;
      case "state":
        text = JSON.stringify({ topic: "회의", decided: [], open: [], todos: [] });
        break;
      case "plan":
        text = input.user.includes(OPEN_TRIGGER) ? `ASK\n${OPENING_TEXT}\n근거:` : "NONE";
        break;
      case "decide":
        text = "ignore"; // watch를 건너뛴다 (여는 말만 본다)
        break;
      case "watch":
        text = JSON.stringify({ conflict: { found: false, node_ids: [], fact_ids: [], said: "", against: "" }, agreement: { found: false, title: "", from: null, to: "", utt_ids: [] }, call: { addressed: false, want: "none", question: "" }, resolved: [], roles: [] });
        break;
      case "agree":
        text = JSON.stringify({ found: false, title: "", from: null, to: "" });
        break;
      case "checklist":
        out = { items: [] };
        break;
      case "summary":
        text = "회의를 했다.";
        break;
    }
    input.onText?.(text);
    if (out === undefined) out = input.schema ? input.schema.parse(JSON.parse(text)) : text;
    return { text, out, stat: { role, model: "fake", ms: wait, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 } };
  }) as LlmFn;
}

// 같은 프로세스 드라이버 (scripts/live-eval.ts inProcess와 같은 일. 역할은 모두 켠다: 합치기 문의 allRoles와 같다)
function driver(spaceId: string, hold: { m?: Meeting }): Driver {
  const events: Got[] = [];
  let unsub = () => {};
  return {
    events,
    async start(sc, docIds) {
      hold.m = meeting.startMeeting({ spaceId, title: sc.title, agenda: sc.agenda, intensity: sc.intensity, participants: sc.participants, docIds, ...(sc.mode ? { mode: sc.mode } : {}) });
      unsub = meeting.subscribe(hold.m, (ev) => events.push({ at: Date.now(), ev }));
    },
    templatesReady: () => hold.m!.templatesReady,
    async utter(u) {
      meeting.onUtterance(hold.m!, u);
    },
    async gap(afterId, ms) {
      meeting.onGap(hold.m!, afterId, ms);
    },
    async speech() {
      meeting.onSpeechStart(hold.m!);
    },
    end: () => meeting.endMeeting(hold.m!),
    async snapshot() {
      return meeting.snapshot(hold.m!) as unknown as Snap;
    },
    close: () => unsub(),
  };
}

// 여는 말 한 판의 결과: 나갔나, 어떤 꼴로, 채점기가 몇 번째 줄 것으로 셌나, 첫 줄의 제안·추천 참을 칸이 지켜졌나
export interface OpeningRun {
  opened: boolean;
  form: "speak" | "show" | null;
  line: number | null; // 채점기 lineOf가 셈한 줄 (0부터, 소리는 후보의 발화 번호로 -1이면 첫 말 전, 카드는 시각으로)
  firstHoldOk: boolean | null; // 첫 줄에 걸린 제안·추천 참을 칸 (대본 전체 칸 포함). 없으면 null
  stray: boolean; // 기대 밖으로 셌나
  code: string | null; // 규칙 길의 까닭 코드 (race는 null)
  would: { go: boolean; code: string } | null; // 그림자 길이 적은 "규칙이라면" (shadow만, 나머지는 null)
  result: RunResult;
}

export async function runOpening(sc: Scenario, opts: { mode: OpeningMode; lat: Latency; spaceId: string; docIds: string[]; holdRoles?: string[] }): Promise<OpeningRun> {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "setImmediate", "clearImmediate", "Date"] });
  vi.setSystemTime(EPOCH);
  let n = 0;
  const uuid = vi.spyOn(crypto, "randomUUID").mockImplementation(() => {
    n++;
    return `${n.toString(16).padStart(8, "0")}-0000-4000-8000-${n.toString(16).padStart(12, "0")}` as `${string}-${string}-${string}-${string}-${string}`;
  });
  const was = OPENING.mode;
  const hold: { m?: Meeting } = {};
  try {
    OPENING.mode = opts.mode;
    Object.assign(meeting.TIMING, structuredClone(BASE_TIMING), { agent: true });
    meeting.resetTemplateCache();
    setLlm(slowModel(opts.lat));
    let done = false;
    const p = runScenario(sc, driver(opts.spaceId, hold), opts.docIds, { speed: 2, patience: 4000, pauseMs: 1200, holdRoles: opts.holdRoles ?? [] }).finally(() => (done = true));
    for (let i = 0; i < 20_000 && !done; i++) await vi.advanceTimersByTimeAsync(100);
    const result = await p;
    const m = hold.m!;
    const acts = [...m.openingIds];
    const got = m.events.map((e) => e.ev).find((e) => (e.type === "speak" || e.type === "show") && "actionId" in e && acts.includes(e.actionId));
    const strayHit = result.strays.some((x) => "actionId" in x.got.ev && acts.includes(x.got.ev.actionId));
    const lineOfOpening = (() => {
      const x = [...result.extras].find((e) => "actionId" in e.got.ev && acts.includes(e.got.ev.actionId));
      return x ? x.line : null;
    })();
    const firstHold = result.holds.find((h) => h.role === "suggest" && h.line === 0);
    return {
      opened: !!got,
      form: got ? (got.type as "speak" | "show") : null,
      line: lineOfOpening,
      firstHoldOk: firstHold ? firstHold.ok : null,
      stray: strayHit,
      code: openingOf(m)?.outcome?.code ?? null,
      would: (() => {
        const w = openingOf(m)?.would;
        return w ? { go: w.go, code: w.code } : null;
      })(),
      result,
    };
  } finally {
    OPENING.mode = was;
    vi.clearAllTimers();
    meeting.shutdownMeetings();
    setLlm(null);
    uuid.mockRestore();
    vi.useRealTimers();
  }
}
