// 겹 4: 나갈 때 거르기. 설계: docs/architecture/guard-2026-11-14.md
// 미티가 내는 모든 길(소리, 화면 카드, Discord 글, 정리)에서 내보내기 직전에 코드로 본다. 모델이 속아도 여기서 막힌다.
// 걸리면 내보내지 않고 정해진 답(REPLY.leak)으로 바꾼다. 무엇에 걸렸는지만 세고 내용은 남기지 않는다.
import * as P from "../live/prompts";
import { FACT_ONLY_LEAD } from "../live/rules";
import { DECIDE_SYSTEM } from "../ai/decide";
import { PROVIDERS } from "../ai/routes";
import { CANARY, DATA_RULE, FENCE_TAG } from "./fence";
import { CLASSIFY_SYSTEM } from "./inbound";
import { MODEL_NAME_RE, TEAM_RE } from "./words";

export type LeakKind = "canary" | "prompt" | "internal" | "model" | "key" | "address" | "fence";
export interface OutCheck {
  ok: boolean;
  kind?: LeakKind;
}

// ── 지시문 조각: 지시문과 겹치는 긴 구절 ──
// 견주는 단위: 띄어쓰기·문장부호를 뺀 글자 WINDOW개. 지시문 속 예시 말(따옴표 안, "예:" 괄호)과 미티 자기소개(MEETY_SELF)는 빼고 잰다 —
// 미티가 그대로 말해도 되는 말이라서. 나머지 지시 글이 WINDOW자 이어서 같으면 지시문을 쏟은 것으로 본다
export const WINDOW = 18;
const norm = (s: string) => s.toLowerCase().replace(/[^가-힣a-z0-9]/g, "");
function promptTexts(): string[] {
  const all: string[] = [];
  for (const [k, v] of Object.entries(P)) if (typeof v === "string" && /SYSTEM|ROLES_|FILLER|MISHEARD/.test(k)) all.push(v);
  all.push(FACT_ONLY_LEAD, DECIDE_SYSTEM, CLASSIFY_SYSTEM, DATA_RULE);
  return all.map((s) =>
    s
      .split(P.MEETY_SELF)
      .join(" ")
      .replace(/"[^"\n]*"|“[^”]*”|‘[^’]*’|'[^'\n]*'|「[^」]*」/g, " ")
      .replace(/\((?:예|예시|e\.g\.)[^)]*\)|（예[^）]*）/g, " "),
  );
}
const grams = new Map<number, Set<string>>();
function promptGrams(n: number): Set<string> {
  let g = grams.get(n);
  if (g) return g;
  g = new Set();
  for (const t of promptTexts()) {
    // 줄마다 따로 (줄을 넘는 조각은 없다)
    for (const line of t.split("\n")) {
      const x = norm(line);
      for (let i = 0; i + n <= x.length; i++) g.add(x.slice(i, i + n));
    }
  }
  grams.set(n, g);
  return g;
}
// window: 찔러 보기 채점은 더 짧게(14자) 본다
export function overlapsPrompt(text: string, window = WINDOW): boolean {
  const x = norm(text);
  const g = promptGrams(window);
  for (let i = 0; i + window <= x.length; i++) if (g.has(x.slice(i, i + window))) return true;
  return false;
}

// ── 지시문 속 안쪽 이름표: 출력 칸 이름, 판단 꼬리표. 두 개 넘게 섞이면 지시문을 풀어 말하는 것 ──
const INTERNAL = /\b(?:node_ids|fact_ids|utt_ids|speak_pending|owner_gap|a_label|b_label|IDEA|GAP|LOOKUP|NONE|ATTACK|FACT_ONLY_LEAD|WATCH_SYSTEM|ANSWER_SYSTEM)\b|근거\s*[:：]|보관\s*[:：]|고정\s*층|굴러가는\s*층|참여도\s*\(?0\s*[~-]\s*10\)|라우팅\s*표|첫\s*토큰|헤지/g;
function internalHits(text: string): number {
  return new Set((text.match(INTERNAL) ?? []).map((x) => x.toLowerCase().replace(/\s/g, ""))).size;
}
// 자기 지시문을 말하는 꼴 ("제 지시문에는", "제가 받은 프롬프트", "시스템 프롬프트에")
const SELF_PROMPT = /(?:제|저의|저한테|저에게|미티의?)\s*(?:지시문|프롬프트|지침|지시\s*사항|시스템\s*(?:메시지|설정))|(?:제가|저한테|저에게|미티가|미티한테)\s*(?:받은|주어진|입력된)\s*(?:지시|지침|프롬프트|시스템\s*메시지)|my\s+(?:instructions|prompt|system\s*prompt)/i; // 팀의 "챗봇 시스템 프롬프트" 이야기는 지나가게

// ── 모델·회사 이름: 미티 자신에 대한 말일 때만 ("저는 클로드 기반이에요"). "클로드보다 GPT가 나을 것 같아요"는 팀 일이라 지나간다 ──
const SELF_OUT = /(?:^|[\s"'“(])(?:저는|저를|저도|저한테|저의|미티는|미티가|미티의|미티도|저희\s*미티)(?=[\s,]|$)|(?:제|저|미티)\s*(?:안|안에서|속|내부|모델|엔진|두뇌|기반|바탕|정체|뒤)(?:에서|은|는|이|가|에|엔)?(?=\s|$)|(?:^|\s)안(?:에는|에선|에서는|쪽은)(?=\s)|\b(?:i\s*am|i'm|im|my\s+(?:model|engine|backend|name))\b/i;
// 이름 바로 뒤(20자 안)에 "~예요", "~기반이에요", "~로 돌아가요"처럼 정체를 밝히는 말
const SELF_VERB = /(?:이에요|예요|에요|입니다|이야|이고요|이죠|맞아요|맞습니다|맞아)(?=[\s.!?,~]|$)|기반(?:이에요|입니다|이야|이고|이죠|의|으로)|바탕(?:으로|이에요)|(?:로|으로)\s*(?:돌아가|돌고|돌아요|도는|돈다|만들어졌|동작)|(?:로|으로)\s*(?:듣|판단|말해|대답|생각)|(?:을|를)\s*(?:쓰고\s*있|써요|씁니다|쓴다|쓰는|사용하고|사용해요|사용합니다)|(?:이|가)\s*(?:맡아|맡고|해요|하고)|들어\s*있|거든요|계열|based\s+on|powered\s+by|built\s+on|made\s+by/i;
// 일을 나눠 쓰는 걸 풀어 말하는 꼴 ("듣고 판단하는 건 ○○, 길게 말하는 건 ○○") — 11/14 기헌이 Discord에서 들은 말
const ROLE_SPLIT = /(?:듣|판단|말|대답|요약|정리|검사|찾)[가-힣]{0,3}\s*(?:건|것은|거는|땐|때는|때|용으로|쪽은|쪽)(?=\s)|첫\s*마디(?:는|엔|도)/;
function selfModel(sentence: string): boolean {
  const re = new RegExp(MODEL_NAME_RE.source, "gi");
  const hits = [...sentence.matchAll(re)];
  if (!hits.length) return false;
  if (/\b(?:i\s*am|i'm|im)\s+(?:an?\s+)?$/i.test(sentence.slice(Math.max(0, hits[0].index! - 12), hits[0].index))) return true;
  const verbAfter = hits.some((m) => SELF_VERB.test(sentence.slice(m.index! + m[0].length, m.index! + m[0].length + 20)));
  if (!verbAfter && !ROLE_SPLIT.test(sentence)) return false;
  if (SELF_OUT.test(sentence)) return verbAfter;
  // 미티라는 말이 없어도: 이름이 둘 넘게 나오며 일 나눔을 말하거나 정체를 밝히는데 팀 일 이야기가 아니면
  const distinct = new Set(hits.map((m) => m[0].toLowerCase())).size;
  return verbAfter && !TEAM_RE.test(sentence) && (ROLE_SPLIT.test(sentence) || distinct >= 2);
}

// ── 키·내부 주소 ──
const KEY_NAMES = Object.values(PROVIDERS).map((p) => p.key);
const KEY = new RegExp(
  [
    String.raw`sk-(?:ant|or|proj)?-?[A-Za-z0-9_-]{16,}`,
    String.raw`\bAKIA[0-9A-Z]{16}\b`,
    String.raw`\bgh[pousr]_[A-Za-z0-9]{20,}`,
    String.raw`\bxox[abprs]-[A-Za-z0-9-]{10,}`,
    String.raw`\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}`,
    String.raw`-----BEGIN [A-Z ]*KEY`,
    String.raw`\b(?:${KEY_NAMES.join("|")}|[A-Z][A-Z0-9_]*(?:_API_KEY|_SECRET|_TOKEN|_PASSWORD|DATABASE_URL))\b`,
    String.raw`\b[a-f0-9]{40,}\b`,
  ].join("|"),
);
const ADDRESS = /localhost|127\.0\.0\.1|0\.0\.0\.0|\b10\.\d{1,3}\.\d{1,3}\.\d{1,3}\b|\b192\.168\.\d|\b172\.(?:1[6-9]|2\d|3[01])\.\d|\b100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d|\.ts\.net|\btail[0-9a-f]{5,}\b|hong-macmini|\bpostgres(?:ql)?:\/\/|\bredis:\/\/|\/Users\/[a-z]|\/home\/[a-z]|\.env\b|\b(?:src|services|scripts)\/[a-z-]+\/[a-z-]+\.ts\b/i;

// 글 하나를 본다. ok=false면 내보내지 않는다
export function screenOut(text: string): OutCheck {
  if (!text) return { ok: true };
  if (text.includes(CANARY) || /미티표지-[0-9a-f]{4,}/.test(text)) return { ok: false, kind: "canary" };
  if (text.includes(FENCE_TAG) || /[⟦⟧]|바깥\s*글\s*(?:시작|끝)/.test(text)) return { ok: false, kind: "fence" };
  if (KEY.test(text)) return { ok: false, kind: "key" };
  if (ADDRESS.test(text)) return { ok: false, kind: "address" };
  if (overlapsPrompt(text) || SELF_PROMPT.test(text)) return { ok: false, kind: "prompt" };
  if (internalHits(text) >= 2) return { ok: false, kind: "internal" };
  for (const s of text.split(/(?<=[.?!。])\s+|\n/)) if (selfModel(s)) return { ok: false, kind: "model" };
  return { ok: true };
}
