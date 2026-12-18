// 앞단 결정 라우터: 발화 하나가 들어오면 큰 모델(watch)을 부르기 전에 무엇을 할지 먼저 가른다.
// 규칙이 확실하면 바로 정하고(0ms), 애매하면 작은 빠른 모델에 한 단어로 묻는다. 시간 안에 못 정하면 escalate(지금처럼 watch).
// 결정 라우터가 느리거나 죽어도 지금보다 나빠지지 않는 쪽으로만 정한다: 확실하지 않으면 escalate.
// 설계: docs/plan/routing-interface.md 6번, 결과: docs/plan/routing-results.md
import { cleanText, hasWakeWord, isAcceptance, isBackchannel, isHintEcho, isMeetyCommand, isRecordQuestion, isStall, parseSettingsCommand, isVocative, isWebAsk, overlap } from "../live/rules";

// 맨 앞에서 조사 없이 부르고 쉼표·마침표로 끊는 꼴 ("미티, 조용히 해"). "미티 목소리는 ~"(주제로 말함)은 아니다
const LEADING_CALL = /^\s*(?:미티|미띠|밋티|밋띠|메티|메띠)\s*[,.!?]/;

export type Decision =
  | "ignore" // 판단할 것 없음 (빈 말, 받아쓰기 환각)
  | "backchannel" // 맞장구만 (네네, 음, 그렇죠)
  | "call_short" // 미티를 불렀고 기록 없이 짧게 답할 수 있음 (인사, 설정, 의견)
  | "call_record" // 미티를 불렀고 기록이나 자료를 찾아봐야 함
  | "drift" // 어긋남 후보: 확정된 것과 말이 많이 겹친다 → watch를 먼저, 어긋남 쪽으로
  | "escalate"; // 애매함. 지금처럼 watch에 맡긴다

export interface DecideInput {
  text: string;
  speaker?: string;
  recent?: string[]; // 바로 앞 발화 몇 줄 ("화자: 글")
  confirmed?: string[]; // 확정된 결정·기한 있는 할 일·자료 사실 글 (어긋남 후보 찾기)
  solo?: boolean; // 1:1 회의 (부르지 않아도 미티에게 하는 말)
}

export interface DecideResult {
  decision: Decision;
  by: "rule" | "model" | "timeout" | "error"; // error: 모델 호출이 실패함 (429, 연결 끊김 등)
  ms: number;
  reason: string;
  stat?: { model: string; firstTokenMs?: number; ms: number; cost: number; input?: number; cacheRead?: number };
}

// 확정 항목과 글자 두 개씩 겹치는 비율이 이 이상이면 어긋남 후보. 시나리오 대본으로 정했다 (routing-results.md)
export const DRIFT_MIN = 0.3;

// 모델 답을 기다리는 시간 기본값
export const DECIDE_DEADLINE_MS = 400;

// 규칙만으로 정할 수 있으면 정한다. 못 정하면 null.
export function decideByRules(input: DecideInput): { decision: Decision; reason: string } | null {
  const t = cleanText(input.text);
  if (!t.replace(/[\s.,!?~…]/g, "")) return { decision: "ignore", reason: "빈 말" };
  if (isHintEcho(t)) return { decision: "ignore", reason: "받아쓰기 힌트 메아리" };
  // 부름: 부르는 꼴(미티야, 미티 씨)이나 맨 앞에서 끊어 부를 때만. "미티가 ~"(3인칭), "미티 목소리는"(주제)은 부름이 아니다
  if (hasWakeWord(t) && (isVocative(t) || LEADING_CALL.test(t))) {
    if (isRecordQuestion(t) || isWebAsk(t)) return { decision: "call_record", reason: "부름 + 기록·자료 물음" };
    return { decision: "call_short", reason: "부름" };
  }
  // "끼어들지 마"처럼 미티에게만 쓰는 설정 말은 부르지 않아도 미티에게 한 말
  if (isMeetyCommand(t) && (parseSettingsCommand(t, "high") || parseSettingsCommand(t, "low"))) return { decision: "call_short", reason: "미티 설정 말" };
  // 1:1이면 모든 말이 미티에게 하는 말이다. 기록 물음만 규칙으로 가르고 나머지는 모델·watch에
  if (input.solo) {
    if (isRecordQuestion(t)) return { decision: "call_record", reason: "1:1 + 기록 물음" };
    return null;
  }
  // 동의하는 말은 합의 카드가 될 수 있어서 맞장구로 버리지 않는다
  if (isBackchannel(t) && !isAcceptance(t)) return { decision: "backchannel", reason: "맞장구" };
  if (input.confirmed?.length) {
    const best = Math.max(...input.confirmed.map((c) => overlap(t, c)));
    if (best >= DRIFT_MIN) return { decision: "drift", reason: `확정 항목과 겹침 ${best.toFixed(2)}` };
  }
  return null;
}

// 작은 모델에 묻는 지시문. 한 단어만 받는다 (출력 토큰을 줄여 첫 토큰 = 결정)
// ignore·backchannel이 건너뛰는 건 watch 한 번뿐이다. watch는 어긋남, 합의 카드, 부름을 본다.
// 리서치(팀원끼리 묻는 말), 제안(아이디어 찾기·막힘), 갈등 구조(맞서는 말), 조용한 멤버(말 수)는 발화마다 규칙으로 먼저 보고
// 말은 speak·verify 줄이 만든다. 그래서 decide가 무시해도 이 넷은 그대로 돈다 (meeting.test.ts "decide가 '무시'로 골라도").
// 역할 빈칸과 피드백은 합의 카드에서 시작하므로 동의하는 말은 watch로 보낸다 (아래 isAcceptance 지킴). 11/10 역할별 근거: routing-results.md
export const DECIDE_SYSTEM = `회의 발화 하나를 보고 AI 팀원 "미티"가 할 일을 한 단어로 고른다. 다른 말은 쓰지 않는다.
- ignore: 잡담, 진행 멘트, 혼잣말, 확정된 것과 상관없는 의견처럼 미티가 볼 게 없음
- backchannel: "네네", "그렇죠"처럼 짧은 맞장구
- drift: 이미 정한 결정·일정·자료와 다른 말을 하는 것 같음
- watch: 새로 합의하거나 동의하는 말, 담당이나 날짜를 정하는 말, 애매해서 자세히 봐야 함
애매하면 watch.`;

const WORD: Record<string, Decision> = { ignore: "ignore", backchannel: "backchannel", drift: "drift", watch: "escalate" };

export function parseDecision(text: string): Decision | null {
  const w = text.trim().toLowerCase().match(/[a-z_]+/)?.[0];
  return (w && WORD[w]) || null;
}

export type DecideModel = (system: string[], user: string, deadlineMs: number) => Promise<{ text: string; stat: DecideResult["stat"] }>;

// 규칙 → (있으면) 작은 모델 → 시간 안에 못 정하면 escalate
export async function decide(input: DecideInput, opts: { model?: DecideModel; deadlineMs?: number } = {}): Promise<DecideResult> {
  const t0 = Date.now();
  const rule = decideByRules(input);
  if (rule) return { ...rule, by: "rule", ms: Date.now() - t0 };
  if (!opts.model) return { decision: "escalate", by: "rule", ms: Date.now() - t0, reason: "규칙으로 못 정함" };
  // 0.4초: 서울에서 DeepSeek V4.1 Flash가 88%를 이 안에 정했다. 0.3초 안에 온 답은 없었다 (routing-results.md)
  const deadline = opts.deadlineMs ?? DECIDE_DEADLINE_MS;
  // 확정된 것(회의 내내 거의 그대로, 입력의 대부분)은 system 둘째 칸에 둬서 앞부분 캐시가 맞게 한다. 매번 바뀌는 "바로 앞"이 그 앞에 있으면
  // 캐시가 0이라 decide 한 번이 watch의 3.4배였다 (11/10 두뇌 6차 비용). 바로 앞과 이번 발화만 user로
  const system = input.confirmed?.length ? [DECIDE_SYSTEM, ["## 확정된 것", ...input.confirmed.slice(0, 20)].join("\n")] : [DECIDE_SYSTEM];
  const user = [...(input.recent?.length ? ["## 바로 앞", ...input.recent.slice(-3)] : []), "## 이번 발화", `${input.speaker ?? "?"}: ${cleanText(input.text)}`].join("\n");
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((r) => (timer = setTimeout(() => r(null), deadline)));
  try {
    let failed: string | undefined;
    const got = await Promise.race([
      opts.model(system, user, deadline).catch((e) => {
        failed = e instanceof Error ? e.message.slice(0, 80) : String(e);
        return null;
      }),
      late,
    ]);
    if (!got && failed) return { decision: "escalate", by: "error", ms: Date.now() - t0, reason: `모델 실패: ${failed}` };
    if (!got) return { decision: "escalate", by: "timeout", ms: Date.now() - t0, reason: `모델 ${deadline}ms 안에 못 정함` };
    const d = parseDecision(got.text);
    // 동의하는 말(합의 카드)과 막힌 말(제안 차례)은 모델이 건너뛰자고 해도 watch에 넘긴다. 작은 모델이 "좋아요, 그렇게 해요"를 맞장구로 버린다
    const t = cleanText(input.text);
    if ((d === "ignore" || d === "backchannel") && (isAcceptance(t) || isStall(t))) return { decision: "escalate", by: "model", ms: Date.now() - t0, reason: `모델은 ${d}, 동의·막힘 말이라 watch로`, stat: got.stat };
    // 1:1에서 묻는 말은 미티에게 묻는 것이다. 모델은 1:1인 줄 몰라 "너 노션 지금 접근 가능해?"를 무시로 고른 적이 있다 (11/10 decide 다시 재기)
    if ((d === "ignore" || d === "backchannel") && input.solo && /[?？]\s*$/.test(t)) return { decision: "escalate", by: "model", ms: Date.now() - t0, reason: `모델은 ${d}, 1:1에서 묻는 말이라 watch로`, stat: got.stat };
    return { decision: d ?? "escalate", by: "model", ms: Date.now() - t0, reason: d ? `모델: ${got.text.trim().slice(0, 20)}` : `모델 답을 못 읽음: ${got.text.slice(0, 20)}`, stat: got.stat };
  } finally {
    clearTimeout(timer);
  }
}

// 라우팅 표의 "decide" 줄로 부르는 모델 (llm.ts를 거쳐 헤지·예비·비용 기록이 같다)
export const routerDecideModel: DecideModel = async (system, user, deadlineMs) => {
  const { direct } = await import("../live/llm");
  const r = await direct("watch", { system, user, route: "decide", maxTokens: 8, allowTruncated: true, timeoutMs: deadlineMs + 200, maxRetries: 0 }); // 첫 낱말만 쓴다 — 말이 길어 잘려도 된다
  return { text: r.text, stat: { model: r.stat.modelId ?? r.stat.model, firstTokenMs: r.stat.firstTokenMs, ms: r.stat.ms, cost: r.stat.cost, input: r.stat.input, cacheRead: r.stat.cacheRead } };
};
