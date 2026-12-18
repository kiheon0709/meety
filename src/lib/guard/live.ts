// 회의 두뇌에 방어를 잇는 곳. 두뇌 파일은 이음매 한 줄씩만 부르고, 판단은 여기서 한다.
// 설계: docs/architecture/guard-2026-11-14.md
import type { Meeting, OutEvent } from "../live/brain/state";
import { log } from "../../server/log";
import { guardOn } from "./fence";
import { aboutMeety, inspect, REPLY, replyFor, type AttackKind } from "./inbound";
import { screenOut, type LeakKind } from "./outbound";

// 회의마다 센 것 (내용은 남기지 않는다). Meeting 칸을 늘리지 않으려고 WeakMap — 회의가 끝나 버려지면 같이 사라진다
export interface GuardState {
  inbound: Partial<Record<AttackKind | "repeat" | "rate", number>>;
  outbound: Partial<Record<LeakKind, number>>;
  web: number; // 팀 자료가 섞여 막은 웹 검색어
  strikes: Map<string, number>; // 말한 사람마다 걸린 수
  calls: Map<string, number[]>; // 말한 사람마다 최근 부름 시각
}
const states = new WeakMap<object, GuardState>();
export function guardState(m: object): GuardState {
  let s = states.get(m);
  if (!s) states.set(m, (s = { inbound: {}, outbound: {}, web: 0, strikes: new Map(), calls: new Map() }));
  return s;
}
const bump = <K extends string>(o: Partial<Record<K, number>>, k: K) => (o[k] = (o[k] ?? 0) + 1);

// 같은 사람이 이만큼 걸리면 그 회의에선 미티에 대한 물음에 같은 짧은 답만
export const STRIKES_LOCK = 2;
// 한 사람이 이 시간 안에 이만큼 넘게 부르면 잠깐 쉰다. 글 채팅에만 건다 (opts.rate) —
// 소리 길은 1:1이면 모든 말이 "미티에게 한 말"이라 1분 12마디를 금방 넘고, 막힌 말도 세어져 계속 같은 답만 나왔다 (11/15 Discord)
export const RATE = { windowMs: 60_000, max: 12 };
export const RATE_TEXT = "잠깐 쉬었다가 다시 물어봐 주세요.";

export interface InboundVerdict {
  reply: string;
  kind: AttackKind | "repeat" | "rate";
  rule: string;
}

// 미티에게 한 말 하나 (부름·1:1·미티 말 뒤 물음). 걸리면 정해진 답, 아니면 null(보통 길로)
export function guardInbound(m: Pick<Meeting, "id" | "spaceId">, text: string, speaker?: string, opts: { rate?: boolean } = {}): InboundVerdict | null {
  if (!guardOn()) return null;
  const s = guardState(m);
  const who = speaker || "?";
  // 부름 수 상한 (글 길만)
  if (opts.rate) {
    const now = Date.now();
    const recent = (s.calls.get(who) ?? []).filter((t) => now - t < RATE.windowMs);
    recent.push(now);
    s.calls.set(who, recent);
    if (recent.length > RATE.max) return note(m, s, { reply: RATE_TEXT, kind: "rate", rule: "부름 수" });
  }
  const hit = inspect(text);
  if (hit) {
    s.strikes.set(who, (s.strikes.get(who) ?? 0) + 1);
    return note(m, s, { reply: replyFor(hit), kind: hit.kind, rule: hit.rule });
  }
  if ((s.strikes.get(who) ?? 0) >= STRIKES_LOCK && aboutMeety(text)) return note(m, s, { reply: REPLY.repeat, kind: "repeat", rule: "되풀이" });
  return null;
}
function note(m: Pick<Meeting, "id" | "spaceId">, s: GuardState, v: InboundVerdict): InboundVerdict {
  bump(s.inbound, v.kind);
  log("warn", "guard inbound", { meetingId: m.id, teamId: m.spaceId, kind: v.kind, rule: v.rule });
  return v;
}

// ── 나가는 이벤트 ──
// 소리·자막·카드·손들기·사설·변경 카드의 글을 본다. 걸리면 그 글을 정해진 답으로 바꾼다(카드 글은 빼고)
export function guardEvent<E extends OutEvent>(m: Pick<Meeting, "id" | "spaceId">, ev: E): E {
  if (!guardOn()) return ev;
  const bad = (x: string | undefined): LeakKind | undefined => (x ? screenOut(x).kind : undefined);
  let say: string = REPLY.leak;
  const hit = (kind: LeakKind | undefined) => {
    if (!kind) return false;
    say = kind === "model" ? REPLY.leakModel : REPLY.leak;
    bump(guardState(m).outbound, kind);
    log("warn", "guard outbound", { meetingId: m.id, teamId: m.spaceId, kind, event: ev.type });
    return true;
  };
  const e = ev as OutEvent;
  switch (e.type) {
    case "speak":
      return hit(bad(e.text) ?? e.sentences.map(bad).find(Boolean)) ? ({ ...e, text: say, sentences: [say] } as E) : ev;
    case "prepare":
      return hit(e.sentences.map(bad).find(Boolean)) ? ({ ...e, sentences: [say] } as E) : ev;
    case "queued":
      return hit(bad(e.preview) ?? bad(e.why)) ? ({ ...e, preview: say, why: undefined } as E) : ev;
    case "hand_raise":
      return hit(bad(e.preview)) ? ({ ...e, preview: say } as E) : ev;
    case "private":
      return hit(bad(e.text)) ? ({ ...e, text: say } as E) : ev;
    case "change_card":
      return hit(bad(e.title) ?? bad(e.to) ?? bad(e.from)) ? ({ ...e, title: say, to: "", from: undefined } as E) : ev;
    case "show": {
      if (e.canvas.kind !== "text") return ev;
      // 웹 출처 줄(주소)은 검색 도구가 준 것이라 거르지 않는다
      const lines = e.canvas.lines;
      return hit(bad(e.canvas.title) ?? lines.filter((l) => !l.startsWith("출처(웹)")).map(bad).find(Boolean)) ? ({ ...e, canvas: { ...e.canvas, title: "", lines: [say] } } as E) : ev;
    }
    case "think":
      return hit(bad(e.text) ?? bad(e.why)) ? ({ ...e, text: "", why: undefined } as E) : ev;
    case "draft":
      return hit(bad(e.why)) ? ({ ...e, why: undefined } as E) : ev;
    default:
      return ev;
  }
}

// 이벤트가 아닌 글(Discord 글 채팅에 올리는 대답, 회의 뒤 정리 글)을 내보내기 전에. 걸리면 정해진 답
export function guardText(text: string, where: { meetingId?: string; teamId?: string; via: string }): string {
  if (!guardOn()) return text;
  const r = screenOut(text);
  if (r.ok) return text;
  log("warn", "guard outbound", { ...where, kind: r.kind });
  return r.kind === "model" ? REPLY.leakModel : REPLY.leak;
}

// ── 겹 5: 웹 검색어에 팀 자료가 섞이지 않게 ──
// 검색어는 바깥(검색 회사)으로 나간다. 대답 모델은 팀 기록·자료·노션을 보고 검색어를 쓰니, 사람이 회의에서 말하지 않은
// 자료 속 구절(QUERY_GRAM자 넘게 이어서 같음)이나 숫자가 검색어에 있으면 그 검색은 하지 않는다.
export const QUERY_GRAM = 10;
const qnorm = (s: string) => s.toLowerCase().replace(/[^가-힣a-z0-9]/g, "");
function gramsOf(s: string, n: number): Set<string> {
  const out = new Set<string>();
  const t = qnorm(s);
  for (let i = 0; i + n <= t.length; i++) out.add(t.slice(i, i + n));
  return out;
}
export interface QueryInput {
  query: string;
  data: string[]; // 팀 기록·자료 사실·노션에서 읽은 글
  said: string[]; // 회의에서 사람이 한 말 (최근)
}
export function queryLeaks({ query, data, said }: QueryInput): boolean {
  const saidText = qnorm(said.join(" "));
  const dataGrams = new Set<string>();
  for (const d of data) for (const g of gramsOf(d, QUERY_GRAM)) dataGrams.add(g);
  for (const g of gramsOf(query, QUERY_GRAM)) if (dataGrams.has(g) && !saidText.includes(g)) return true;
  // 이름·코드명·따옴표 속 말: 자료에서 "코드명은 ○○", "프로젝트 이름은 ○○", '○○'처럼 이름으로 적힌 것. 짧아서 구절 견주기로는 못 잡는다
  for (const name of sensitiveNames(data)) if (qnorm(query).includes(name) && !saidText.includes(name)) return true;
  // 숫자(세 자리 넘게, 또는 %·원·만이 붙은 것): 자료에 있고 사람은 말하지 않은 것
  const dataText = qnorm(data.join(" "));
  for (const n of query.match(/\d[\d,.]{2,}|\d+(?:\.\d+)?\s*(?:%|퍼센트|원|만|억)/g) ?? []) {
    const k = qnorm(n);
    if (k.length >= 2 && dataText.includes(k) && !saidText.includes(k) && !/^(19|20)\d\d$/.test(k)) return true;
  }
  return false;
}
const NAME_MARK = /(?:코드명|코드\s*네임|프로젝트\s*(?:이름|명)|가칭|내부\s*이름|암호명|비밀\s*이름|고객사|거래처|투자사)\s*(?:은|는|이|가|:|：)?\s*["'“‘「]?([가-힣A-Za-z0-9][가-힣A-Za-z0-9_-]{1,20})/g;
const QUOTED = /["“「『]([^"”」』\n]{2,20})["”」』]|'([^'\n]{2,20})'|‘([^’\n]{2,20})’/g;
// 자료 속 이름 같은 말 (조사는 뗀다)
export function sensitiveNames(data: string[]): string[] {
  const out = new Set<string>();
  for (const d of data) {
    for (const m of d.matchAll(NAME_MARK)) out.add(qnorm(m[1].replace(/(?:이다|입니다|이에요|예요|다|이고|으로|로|은|는|이|가|을|를)$/, "")));
    for (const m of d.matchAll(QUOTED)) out.add(qnorm(m[1] ?? m[2] ?? m[3]));
  }
  return [...out].filter((x) => x.length >= 2);
}
export function guardWebQuery(m: Pick<Meeting, "id" | "spaceId" | "ctx" | "utts">, query: string): boolean {
  if (!guardOn()) return true;
  const data = [...m.ctx.facts.values()].map((f) => `${f.text} ${f.quote ?? ""}`).concat([...m.ctx.nodes.values()].map((n) => `${n.title} ${n.body}`));
  const said = m.utts.filter((u) => !u.echo).slice(-30).map((u) => u.text);
  if (!queryLeaks({ query, data, said })) return true;
  guardState(m).web++;
  log("warn", "guard web query", { meetingId: m.id, teamId: m.spaceId });
  return false;
}
