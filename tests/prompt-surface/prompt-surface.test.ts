// 프롬프트 표면 시험 (docs/pipeline/target.md 7절, 9절 "프롬프트 표면", 10절 S0). README.md에 무엇을 보는지 적었다.
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// 프롬프트, 모델 줄, 저장소를 바꿀 수 있는 환경 변수를 비워 둔다 (모듈이 읽기 전에). 시험이 끝나면 되돌린다. MEETY_LEAN(싼 모델 하네스 자리)도 줄을 바꾸므로 비운다. MEETY_OPENING(여는 말 규칙)도 rule 값이 여는 말의 때와 꼴을 바꾸므로 비운다.
// 개발자 셸의 값이 스냅숏을 깨거나 다르게 통과시키지 못하게 한다. 아래 "환경 변수" 시험이 src/lib가 읽는 이름을 모두 모아 여기 갈래에 없으면 깨진다.
// MEETY_TRAIL, MEETY_ENTRY, MEETY_FLOOR는 비우지 않는다: 그 스위치를 켜고 돌려도 스냅숏이 글자 그대로 같아야 한다 (S0)
// 회의 시간 값(LIVE_PARTIAL, MEETY_DECIDE 등)은 harness.ts가 TIMING을 BASE_TIMING으로 덮어쓰지만, 읽는 자리가 늘어도 새지 않게 같이 비운다.
// TZ는 비우지 않고 Asia/Seoul로 고정한다 (지금은 스냅숏이 시간대를 안 타지만, 지역 시각을 쓰는 글이 생겨도 셸 따라 갈리지 않게)
const ENV = vi.hoisted(() => {
  const PIN = /^(?:(?:OPENROUTER|GROQ|CEREBRAS|GEMINI|OPENAI|OPENGATEWAY)_API_KEY|OPENAI_BASE_URL|ANTHROPIC_(?:BASE_URL|AUTH_TOKEN)|MEETY_LOCAL_LLM|MEETY_BASE_URL_\w+|MEETY_ROUTE_\w+|MEETY_LEAN|MEETY_OPENING|MEETY_WATCH_ROLES\w*|MEETY_GUARD\w*|MEETY_OWNER_CHECK|MEETY_EPHEMERAL\w*|MEETY_STATS_TEXT|MEETY_POST_VERIFY_MODEL|LIVE_ANSWER_MODEL|(?:MEETY|GALPI)_(?:LIVE_EXTRACT_MODEL|LIVE_EXTRACT_EFFORT|EXTRACT_MODEL|BRIEF_MODEL|LIVE_HINTS)|BRIEF_MODEL|LIVE_EXTRACT_\w+|LIVE_WEB\w*|LIVE_AGENT|LIVE_MEETING_BUDGET_USD|GALPI_INGEST_DIR|MEETY_STORE|DATABASE_URL|PG_POOL_MAX|GALPI_(?:UPLOAD_DIR|MODELS_DIR|EMBED)|MEETY_UPLOAD_DIR|MEETY_TEAM_MAX_MINUTES|MEETY_DEFAULT_MODE|LIVE_(?:PARTIAL|PHRASE_SPEAK|PRE_ANSWER|PRE_ANSWER_LONG|PRE_CALL|FAST_FIRST|SPLIT_SPEAK|INSECURE|TEMP_SPEAKERS)|MEETY_(?:DECIDE|DECIDE_PARTIAL|PLAN_GATE|EARLY_ACK|EARLY_PRE|DRAFT|CALL_FOLLOW_MS)|MEETY_TOKEN_KEY|MEETY_INTERNAL_URL|NEXT_PUBLIC_API|APP_URL|DISCORD_DRY_RUN|NOTION_MCP_\w+)$/;
  // 비우지 않는 이름. FREE: S0 스위치 (켜도 같아야 함). SET: vitest 설정, 이 시험, vitest가 정하는 값 (TZ는 아래에서 고정)
  const FREE = ["MEETY_TRAIL", "MEETY_ENTRY", "MEETY_FLOOR", "MEETY_TRAIL_STORE", "MEETY_TRAIL_DIR", "MEETY_GROUND", "MEETY_LEAN_CAPTURE"]; // 가운데 둘은 사건 기록 저장 (작업자 프로세스에서만 달린다. 켜도 같아야 함). MEETY_GROUND는 근거 검사 그림자 (세기만 한다). MEETY_LEAN_CAPTURE는 싼 모델 하네스 입력 모음 (파일에 적기만 한다)
  const SET = ["ANTHROPIC_API_KEY", "GALPI_DB_PATH", "MEETY_TOKEN_KEY_FILE", "LIVE_AUTO_PROCESS", "VITEST", "NODE_ENV", "TZ"];
  const saved: Record<string, string | undefined> = { ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY, TZ: process.env.TZ };
  for (const k of Object.keys(process.env)) if (PIN.test(k)) saved[k] = process.env[k];
  for (const k of Object.keys(saved)) delete process.env[k];
  process.env.ANTHROPIC_API_KEY = "test"; // vitest 설정과 같은 가짜 글자. 회사 연결부는 가짜 흐름으로 바꿔 끼우고, 빠지면 아래 막음이 던진다
  process.env.TZ = "Asia/Seoul";
  return { saved, PIN, FREE, SET };
});

// 밖으로 안 나감 (닫힌 쪽으로 실패). 가짜 흐름(setStreamForTest)이 어떤 까닭으로 빠져도 회사 연결부는 네트워크로 가지 않고 던진다.
// 라우터는 불러올 때 이 두 함수를 STREAMS 표에 넣으므로 모듈을 바꿔 끼운다. fetch도 막는다 (다른 길로 나가려 해도 던진다). 시도는 NET.tried에 남긴다
const NET = vi.hoisted(() => {
  const tried: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = ((url: unknown) => {
    tried.push(`fetch:${String(url)}`);
    return Promise.reject(new Error("프롬프트 표면 시험: fetch로 밖에 나가려 함. 막았다"));
  }) as typeof fetch;
  // for await가 첫 next에서 던지는 흐름 (생성기 함수 대신 반복자를 직접 만든다)
  const blocked = (who: string) => (spec: { id: string }) => ({
    [Symbol.asyncIterator]() {
      return this;
    },
    async next(): Promise<IteratorResult<never>> {
      tried.push(`${who}:${spec.id}`);
      throw new Error(`프롬프트 표면 시험: 가짜 흐름 없이 회사 연결부(${who})로 나가려 함. 막았다`);
    },
  });
  return { tried, realFetch, blocked };
});
vi.mock("../../src/lib/ai/anthropic", async (orig) => {
  const real = await orig<typeof import("../../src/lib/ai/anthropic")>();
  return { ...real, anthropicStream: NET.blocked("anthropic") as unknown as typeof real.anthropicStream };
});
vi.mock("../../src/lib/ai/openai-compat", async (orig) => {
  const real = await orig<typeof import("../../src/lib/ai/openai-compat")>();
  return { ...real, openaiCompatStream: NET.blocked("openai-compat") as unknown as typeof real.openaiCompatStream };
});

// 울타리 끝 표시(FENCE_TAG)와 지시문 표지(CANARY)는 프로세스마다 crypto.randomBytes(4), (5)로 뽑는다. 그 둘만 고정한다 (가리지 않고 고정)
vi.mock("node:crypto", async (orig) => {
  const real = await orig<typeof import("node:crypto")>();
  const PINNED: Record<number, string> = { 4: "fe0ce7a9", 5: "ca0a1e5000" };
  const randomBytes = ((n: number, ...rest: unknown[]) => (PINNED[n] && !rest.length ? Buffer.from(PINNED[n], "hex") : (real.randomBytes as (...a: unknown[]) => Buffer)(n, ...rest))) as typeof real.randomBytes;
  return { ...real, randomBytes, default: { ...real, randomBytes } };
});

// 라우터 앞에서 받아 적는다. llm.ts call → guardInput → direct → runChain 순서라 여기서 보는 입력은 방어 겹을 지난 뒤다
vi.mock("../../src/lib/ai/router", async (orig) => {
  const real = await orig<typeof import("../../src/lib/ai/router")>();
  const cap = await import("./capture");
  const runChain: typeof real.runChain = (role, chain, route, input) => {
    cap.noteRun(role, chain, input as unknown as Record<string, unknown>);
    return real.runChain(role, chain, route, input);
  };
  return { ...real, runChain };
});

// 회의 끝 저장은 아무것도 저장하지 않는 가짜로. 정리가 끝난 뒤의 한 줄 요약은 고정 글을 돌려준다 (finish.ts fixOneLine이 읽는다)
vi.mock("../../src/server/live-store", async (orig) => {
  const real = await orig<typeof import("../../src/server/live-store")>();
  const fake = {
    createMeeting: async (m: { meetingId: string }) => ({ id: `se_${m.meetingId}` }),
    saveLiveRecord: async () => {},
    process: async () => undefined,
    getTopics: async () => ({ topics: ["자리"], participants: [], one_line: "정리 시각은 아직 못 정했다." }),
    setTopics: async () => {},
    endEmpty: async () => {},
  };
  return { ...real, liveStore: () => fake };
});

import { resetCooldown, setStreamForTest } from "../../src/lib/ai/router";
import { ENTRY } from "../../src/lib/live/entry";
import { ROLE_KINDS } from "../../src/lib/live/roles";
import { TRAIL } from "../../src/lib/live/trail";
import * as A from "./analyze";
import { CAPTURE } from "./capture";
import { render, runPost, runState, setupTeam, snapPath, SNAP_DIR, viewOf, type CallView, type Setup, type State } from "./harness";
import * as K from "./known";
import { STATE_NAMES, states } from "./states";

// 지휘만 켠다: 스냅숏을 지금 것으로 다시 쓴다 (README.md "다시 쓰기")
const UPDATE = process.env.UPDATE_PROMPT_SURFACE === "1";

// 지금 쓰는 호출 자리 전부. 여기 없는 자리가 생기거나 있던 자리가 사라지면 깨진다 (README.md 호출 자리 표)
const EXPECTED_SITES = [
  "agree", "answer.full", "answer.lead", "answer.rest", "checklist", "classify", "decide", "feedback", "lookup", "one_line",
  "outside.answerQuestion", "outside.interpretFix", "outside.interpretTell", "plan", "plan.lookup",
  "post.extractCommits", "post.extractTopics", "post.generateBriefing", "post.verifyCommits",
  "research.card", "research.find", "second", "solo", "speak", "state", "structure", "suggest", "summary", "template",
  "text_ask", "text_ask.web", "upload.extract", "upload.extract_notion", "verify", "watch.final", "watch.late", "watch.partial", "web.search",
];

let setup: Setup;
let list: State[];
beforeAll(async () => {
  setup = await setupTeam();
  list = states(setup);
});
afterAll(() => {
  for (const [k, v] of Object.entries(ENV.saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  globalThis.fetch = NET.realFetch;
});

// 한 번 돈 결과를 이름마다 둔다 (뒤 시험들이 다시 돌지 않게). post는 회의 뒤 정리와 회의 밖 호출
const done = new Map<string, { calls: CallView[]; acts: string[]; sent: string[]; text: string }>();
async function runOnce(name: string) {
  if (name === "post") {
    const calls = viewOf(await runPost(setup));
    return { calls, acts: [], sent: [...CAPTURE.sent], text: render({ name: "post", about: "회의 뒤 정리(agent.ts)와 회의 밖 호출, 자료 올리기(ingest/extract.ts). 녹취와 올린 자료에 지시처럼 생긴 줄 포함" }, calls) };
  }
  const st = list.find((x) => x.name === name)!;
  const calls = viewOf(await runState(st, setup));
  return { calls, acts: [...CAPTURE.acts], sent: [...CAPTURE.sent], text: render(st, calls) };
}
async function got(name: string) {
  if (!done.has(name)) done.set(name, await runOnce(name));
  return done.get(name)!;
}
const ALL_NAMES = [...STATE_NAMES, "post"];
async function allCalls(): Promise<CallView[]> {
  const out: CallView[] = [];
  for (const n of ALL_NAMES) out.push(...(await got(n)).calls);
  return out;
}

describe("프롬프트 표면 스냅숏", () => {
  it("회의 상태 목록이 이름 목록과 같다", () => {
    expect(list.map((s) => s.name)).toEqual(STATE_NAMES);
  });

  it.each(ALL_NAMES)("%s: 두 번 돌려도 같고, 커밋한 스냅숏과 글자 그대로 같다", async (name) => {
    const first = await got(name);
    const second = await runOnce(name);
    expect(second.text).toBe(first.text);
    const file = snapPath(name);
    if (UPDATE) {
      fs.mkdirSync(SNAP_DIR, { recursive: true });
      fs.writeFileSync(file, first.text);
    }
    expect(fs.existsSync(file), `${file} 없음. 지휘가 UPDATE_PROMPT_SURFACE=1로 만든다`).toBe(true);
    expect(first.text).toBe(fs.readFileSync(file, "utf8"));
  }, 120_000);

  it("기록(TRAIL)과 입구 그림자(ENTRY shadow)를 켜도 full-all-on 스냅숏이 글자 그대로 같다", async () => {
    const was = { trail: TRAIL.on, entry: ENTRY.mode };
    TRAIL.on = true;
    ENTRY.mode = "shadow";
    try {
      const on = await runOnce("full-all-on");
      expect(on.text).toBe((await got("full-all-on")).text);
    } finally {
      TRAIL.on = was.trail;
      ENTRY.mode = was.entry;
    }
  }, 120_000);

  // strict 호출은 출력 모양을 JSON 스키마로 회사에 보낸다. 스냅숏의 schema 블록이 회사 연결부가 실제로 받은 것과 글자 그대로 같아야 한다
  it("strict 호출의 schema 블록은 회사 연결부가 실제로 받은 JSON 스키마와 같다", async () => {
    let n = 0;
    for (const name of ALL_NAMES) {
      const r = await got(name);
      const strict = [...new Set(r.calls.filter((c) => c.strict && c.schema).map((c) => c.schema!))].sort();
      n += strict.length;
      expect(strict, name).toEqual([...new Set(r.sent)].sort());
    }
    expect(n).toBeGreaterThan(0);
  }, 300_000);

  it("호출 자리가 정해 둔 목록과 같다", async () => {
    expect(Object.keys(A.siteCounts(await allCalls()))).toEqual(EXPECTED_SITES);
  }, 300_000);
});

// 싼 모델 하네스 스위치 (MEETY_LEAN, docs/pipeline/design/lean-models.md 단계 0). 켜면 켠 자리의 줄(route, 쓸 수 있던 모델)만 바뀌고
// 지시문, user 글, 출력 모양, 호출 차례와 수는 그대로여야 한다. 하네스 줄은 OpenRouter 모델이라 두 판 모두 가짜 OpenRouter 키를 넣고 견준다 (밖으로는 안 나간다)
describe("싼 모델 하네스 스위치 (MEETY_LEAN)", () => {
  it("full-all-on을 켜고 돌리면 켠 세 자리의 줄만 달라진다", async () => {
    const st = list.find((x) => x.name === "full-all-on")!;
    const was = { or: process.env.OPENROUTER_API_KEY, lean: process.env.MEETY_LEAN };
    const LEAN = ["plan", "answer_rest", "conflict_speak"];
    let off: CallView[] = [];
    let on: CallView[] = [];
    process.env.OPENROUTER_API_KEY = "test";
    try {
      delete process.env.MEETY_LEAN;
      off = viewOf(await runState(st, setup));
      process.env.MEETY_LEAN = LEAN.join(",");
      on = viewOf(await runState(st, setup));
    } finally {
      for (const [k, v] of [["OPENROUTER_API_KEY", was.or], ["MEETY_LEAN", was.lean]] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      resetCooldown();
    }
    const { LEAN_ROUTES, usableChain } = await import("../../src/lib/ai/routes");
    const leanCalls = on.filter((c) => LEAN.includes(c.route));
    process.env.OPENROUTER_API_KEY = "test";
    try {
      for (const c of leanCalls) expect(c.chain, c.site).toEqual(usableChain(LEAN_ROUTES[c.route as keyof typeof LEAN_ROUTES]).map((x) => x.id));
    } finally {
      if (was.or === undefined) delete process.env.OPENROUTER_API_KEY;
      else process.env.OPENROUTER_API_KEY = was.or;
    }
    expect([...new Set(leanCalls.map((c) => `${c.site}:${c.route}`))].sort()).toEqual(["answer.rest:answer_rest", "plan:plan", "speak:conflict_speak"]);
    const strip = (c: CallView) => ({ ...c, chain: [], route: LEAN.includes(c.route) ? c.role : c.route });
    expect(on.map(strip)).toEqual(off.map(strip));
  }, 240_000);
});

describe("프롬프트 표면 규칙 (target.md 7절)", () => {
  it("system[0] 지시 본문에 회의에서 온 글이 없다", async () => {
    expect(A.system0Leaks(await allCalls(), A.needles(list))).toEqual([]);
  }, 300_000);

  it("회의에서 온 글을 실은 system[1..] 칸은 모두 울타리 안이다", async () => {
    expect(A.unfencedSystem(await allCalls(), A.needles(list))).toEqual([]);
  }, 300_000);

  it("지시처럼 생긴 줄은 system[0]에도, 울타리 없는 system 칸에도 없다. 들어간 곳은 알려진 목록과 같다", async () => {
    const places = A.injectionPlaces(await allCalls());
    expect(places.filter((p) => p.endsWith("| system0") || p.endsWith("| system-raw"))).toEqual([]);
    expect(places).toEqual(K.KNOWN_INJECTIONS);
  }, 300_000);

  it("찾아 온 기억을 user에 울타리 없이 넣는 호출 자리가 알려진 목록과 같다", async () => {
    expect(A.memoryInUser(await allCalls(), A.needles(list))).toEqual(K.KNOWN_MEMORY_IN_USER);
  }, 300_000);

  it("보이면 안 되는 이름(역할 이름, 까닭 코드, 상태 이름)이 지시문과 user에 든 곳이 알려진 목록과 같다", async () => {
    expect(A.grouped(A.tokenHits(await allCalls()))).toEqual(K.KNOWN_TOKENS);
  }, 300_000);

  it("울타리 출처 라벨, user의 안쪽 번호, 지시문의 개발자 이름이 알려진 목록과 같다", async () => {
    const calls = await allCalls();
    expect(A.fenceLabels(calls)).toEqual(K.KNOWN_FENCE_LABELS);
    expect(A.uuidSites(calls)).toEqual(K.KNOWN_UUID_IN_USER);
    expect(A.sitesWith(calls, "기헌", "system0")).toEqual(K.KNOWN_DEV_NAME);
  }, 300_000);

  it("여럿이 하는 회의에서 1:1 지시문으로 부른 횟수가 알려진 목록과 같다", async () => {
    const out: Record<string, number> = {};
    for (const st of list) {
      if (st.participants.length < 2) continue;
      const n = (await got(st.name)).calls.filter((c) => c.site === "solo").length;
      if (n) out[st.name] = n;
    }
    expect(out).toEqual(K.KNOWN_SOLO_IN_GROUP);
  }, 300_000);
});

describe("역할 일곱 (켜고 끔)", () => {
  it("full-all-on에서 일곱 역할이 모두 실제로 무언가를 낸다", async () => {
    const acts = (await got("full-all-on")).acts;
    for (const r of ROLE_KINDS) expect(acts.some((a) => a.endsWith(`:${r}`)), r).toBe(true);
  }, 120_000);

  it("역할 표지(그 역할만의 호출과 문장)가 모두 어딘가에 살아 있다 (표지가 낡지 않았다)", async () => {
    const calls = await allCalls();
    const sites = new Set(calls.map((c) => c.site));
    for (const [r, mk] of Object.entries(A.ROLE_MARKERS)) {
      for (const s of mk.sites) expect(sites.has(s), `${r} 호출 ${s}`).toBe(true);
      const traces = A.roleTraces((await got("full-all-on")).calls, r).join("\n");
      for (const t of mk.text) expect(traces.includes(t), `${r} 문장 ${t}`).toBe(true);
    }
  }, 300_000);

  it.each(ROLE_KINDS)("%s를 끈 회의: 그 역할이 낸 것과 남은 호출과 문장이 알려진 목록과 같다", async (r) => {
    const res = await got(`full-off-${r}`);
    expect([...new Set(res.acts.filter((a) => a.endsWith(`:${r}`)))].sort()).toEqual(K.KNOWN_ACTS_OFF[r]);
    expect(A.grouped(A.roleTraces(res.calls, r))).toEqual(K.KNOWN_ROLE_OFF[r]);
  }, 120_000);
});

describe("역할을 끈 회의의 지시 본문 차이 (표지 밖 역할 문장)", () => {
  it.each(ROLE_KINDS)("%s를 끄면 지시 본문에서 빠지는 줄은 모두 그 역할의 표지로 설명되고, 더해지는 줄은 없다", async (r) => {
    const d = A.roleOffInstrDiff((await got("full-all-on")).calls, (await got(`full-off-${r}`)).calls, r);
    expect(d.unexplained).toEqual([]);
  }, 120_000);

  // 이 검사가 실제로 표지 밖 문장을 알아채는지 손으로 만든 호출로 본다
  const view = (site: string, system0: string): CallView => ({ n: 1, site, kind: site, role: "watch", route: "watch", chain: [], system: [system0], user: "", strict: false, stream: false, allowTruncated: false });
  const ON = ["## 1. conflict 구획", "- 어긋남 줄 하나", "", "## 5. roles", "- feedback: 피드백 칸", "  이어지는 줄", "- suggest: 제안 칸", "공통 줄"].join("\n");
  it("표지가 든 덩이나 머리 아래 줄이 빠지면 설명된다", () => {
    const offFb = ON.replace("- feedback: 피드백 칸\n  이어지는 줄\n", "");
    expect(A.roleOffInstrDiff([view("watch.final", ON)], [view("watch.final", offFb)], "feedback")).toMatchObject({ removed: ["watch.final |   이어지는 줄", "watch.final | - feedback: 피드백 칸"], unexplained: [] });
    const offCf = ON.replace("## 1. conflict 구획\n- 어긋남 줄 하나\n", "");
    expect(A.roleOffInstrDiff([view("watch.final", ON)], [view("watch.final", offCf)], "conflict").unexplained).toEqual([]);
  });
  it("표지 밖 줄이 빠지거나(다른 역할의 줄 포함) 줄이 더해지면 설명 안 됨으로 잡힌다", () => {
    const off = ON.replace("공통 줄", "");
    expect(A.roleOffInstrDiff([view("watch.final", ON)], [view("watch.final", off)], "feedback").unexplained).toEqual(["watch.final | 빠짐 | 공통 줄"]);
    const wrong = ON.replace("- suggest: 제안 칸\n", "");
    expect(A.roleOffInstrDiff([view("watch.final", ON)], [view("watch.final", wrong)], "feedback").unexplained).toEqual(["watch.final | 빠짐 | - suggest: 제안 칸"]);
    expect(A.roleOffInstrDiff([view("watch.final", ON)], [view("watch.final", `${ON}\n피드백은 꺼져 있다`)], "feedback").unexplained).toEqual(["watch.final | 더해짐 | 피드백은 꺼져 있다"]);
  });
  // 검토(12/8): 호출 자리는 system[0]이 지시문 상수와 글자 그대로 같아야 정해진다 (harness kindOf). 역할을 끄면 지시문을 줄이는 고침
  // (이 검사가 지키려는 바로 그 변경)이 오면 끈 회의의 그 호출은 자리 "other"가 되어, "끈 회의에만 있는 자리"로 건너뛰어 늘 0개로 지났다.
  it("역할을 끄면 지시문이 바뀌어 호출 자리를 못 가른(other) 호출도 가장 닮은 켠 자리와 견준다", () => {
    const off = ON.replace("공통 줄", "");
    const other = (s: string) => ({ ...view("other", s), kind: "other" });
    expect(A.roleOffInstrDiff([view("watch.final", ON)], [other(off)], "feedback").unexplained).toEqual(["watch.final | 빠짐 | 공통 줄"]);
    const offFb = ON.replace("- feedback: 피드백 칸\n  이어지는 줄\n", "");
    expect(A.roleOffInstrDiff([view("watch.final", ON)], [other(offFb)], "feedback").unexplained).toEqual([]);
    // 닮은 켠 자리가 없는 모르는 지시문은 설명 안 됨
    expect(A.roleOffInstrDiff([view("watch.final", ON)], [other("전혀 다른 지시\n둘째 줄")], "feedback").unexplained).toEqual(["other | 켠 회의에 닮은 자리가 없는 지시문 | 전혀 다른 지시"]);
  });
});

describe("환경 변수 (개발자 셸이 스냅숏을 바꾸지 못하게)", () => {
  // src/lib와 저장소 깃발(src/server/store.ts, live-store.ts)이 읽는 환경 변수 이름을 글에서 모은다.
  // 이름을 글자로 쓰지 않는 자리(라우트 MEETY_ROUTE_*, 연결부 주소 MEETY_BASE_URL_*, 회사 키)는 DYNAMIC에 적었다. agent.ts의 env("X")는 MEETY_X와 GALPI_X 둘로 센다
  const SRC = path.resolve(__dirname, "..", "..", "src");
  const files = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(d, e.name)) : /\.tsx?$/.test(e.name) ? [path.join(d, e.name)] : []));
  const DYNAMIC = ["MEETY_ROUTE_WATCH", "MEETY_ROUTE_PROFILE", "MEETY_BASE_URL_OPENROUTER", "MEETY_BASE_URL_LOCAL", "OPENROUTER_API_KEY", "GROQ_API_KEY", "CEREBRAS_API_KEY", "GEMINI_API_KEY", "OPENAI_API_KEY", "OPENAI_BASE_URL", "OPENGATEWAY_API_KEY", "MEETY_BASE_URL_OPENGATEWAY", "MEETY_LOCAL_LLM", "ANTHROPIC_BASE_URL"];
  it("읽는 이름은 모두 비우거나(PIN), 켜도 같아야 하거나(FREE), 정해진 값(SET)이다", () => {
    const names = new Set<string>(DYNAMIC);
    for (const f of [...files(path.join(SRC, "lib")), path.join(SRC, "server", "store.ts"), path.join(SRC, "server", "live-store.ts")]) {
      const t = fs.readFileSync(f, "utf8");
      for (const m of t.matchAll(/process\.env\.([A-Z][A-Z0-9_]+)|process\.env\[["']([A-Z][A-Z0-9_]+)["']\]|\benv\.([A-Z][A-Z0-9_]+)/g)) names.add(m[1] ?? m[2] ?? m[3]);
      if (f.endsWith(path.join("lib", "agent.ts"))) for (const m of t.matchAll(/\benv\("([A-Z][A-Z0-9_]+)"\)/g)) for (const p of ["MEETY_", "GALPI_"]) names.add(p + m[1]);
    }
    expect(names.size).toBeGreaterThan(40);
    expect([...names].filter((k) => !ENV.PIN.test(k) && !ENV.FREE.includes(k) && !ENV.SET.includes(k)).sort()).toEqual([]);
  });
  it("저장소 깃발(MEETY_STORE)과 시간대가 시험 안에서 고정돼 있다", () => {
    expect(process.env.MEETY_STORE).toBeUndefined();
    expect(process.env.DATABASE_URL).toBeUndefined();
    expect(process.env.TZ).toBe("Asia/Seoul");
    expect(process.env.ANTHROPIC_API_KEY).toBe("test");
  });
});

describe("밖으로 안 나감 (닫힌 쪽으로 실패)", () => {
  it("스냅숏을 찍는 동안 회사 연결부나 fetch로 나가려 한 적이 없다", async () => {
    await allCalls();
    expect(NET.tried).toEqual([]);
  }, 300_000);
  it("가짜 흐름이 빠지면 회사 연결부는 네트워크로 가지 않고 던진다 (llm.ts call 길 그대로)", async () => {
    setStreamForTest(null);
    try {
      const { call } = await import("../../src/lib/live/llm");
      await expect(call("watch", { system: ["시험"], user: "시험", maxTokens: 10 })).rejects.toThrow(/막았다/);
      expect(NET.tried.some((t) => t.startsWith("anthropic:"))).toBe(true);
      // 다른 회사 연결부도, fetch도 같은 막음이다
      const { openaiCompatStream } = await import("../../src/lib/ai/openai-compat");
      const drain = async () => {
        for await (const ch of openaiCompatStream({ id: "or:시험" } as never, {} as never, new AbortController().signal)) void ch;
      };
      await expect(drain()).rejects.toThrow(/openai-compat.*막았다/);
      await expect(fetch("https://example.org/")).rejects.toThrow(/막았다/);
    } finally {
      resetCooldown();
      NET.tried.length = 0;
    }
  }, 60_000);
});
