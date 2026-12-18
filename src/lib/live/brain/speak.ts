// 미티 두뇌: speak (11/10 meeting.ts에서 나눔, 동작은 그대로 — docs/plan/brain-structure.md)
import { type ActionKind, type Evidence, type RoleKind } from "../contract";
import { channelOf, PRIORITY, VOICE_COST, type Channel } from "../roles";
import { type Utt } from "../context";
import { isModelTopic, isBackchannel, OPENERS, CONFLICT_ASKS, withOpener, splitSentences, stripOpener } from "../rules";
import { STALE_AFTER, TIMING, voiceOut } from "./state";
import type { Candidate, Meeting, OutEvent, Timing } from "./state";
import { emit } from "./runtime";
import { latestId } from "./memory";
import { newCandidate } from "./conflict";
import { emitBudget } from "./turns";
import { guardEvent } from "../../guard/live";
import { chatOverflow } from "../venue";
import { TRAIL, fire, hold, isTrailRole, type HoldCode } from "../trail";
import { FLOOR, floorShadow } from "../floor-shadow";
import { GROUND, carryGround, groundShadow } from "../ground-shadow";

// ── 말하기 ─────────────────────────────────────────────────
// ── 마지막 관문: 소리·화면 글에 기록 id가 안 남게 (11/2 S6 리허설: 먼저 꺼낸 말에 "[n6]에서 …"가 그대로 소리로) ──
// 맥락에 있는 실제 id(결정 n12·자료 사실)와 id 꼴([n6]·(f3)·#52·UUID)을 뺀다. 뒤에 조사가 붙어 있으면("[n6]에서") 빼면 말이 깨지니
// 결정이면 "지난 회의", 자료면 "자료"로 바꾼다. 모델이 어디서 쓰든(대답·먼저 꺼내기·리서치·어긋남) 여기서 다 걸린다.
export const ID_SHAPE = String.raw`(?:[nf]\d+|#\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})`;
export const reEsc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export function scrubIds(m: Pick<Meeting, "ctx">, text: string): string {
  if (!text) return text;
  const known = [...m.ctx.nodes.keys(), ...m.ctx.facts.keys()].filter((id) => id.length >= 2).sort((a, b) => b.length - a.length);
  const ID = known.length ? `(?:${known.map(reEsc).join("|")}|${ID_SHAPE})` : ID_SHAPE;
  const word = (id: string) => (m.ctx.facts.has(id) || /^f\d/.test(id) ? "자료" : "지난 회의");
  // 앞 낱말에 바로 붙은 괄호("문서(f3)에는")는 덧붙인 표시라 그냥 빼고, 띄어 쓴 자리에 조사가 이어지면("은 [n6]에서") 말을 바꿔 넣는다
  const group = new RegExp(String.raw`(\s*)[\[(（]\s*(${ID})(?:\s*[,·]\s*${ID})*\s*[\])）](?=([가-힣])?)`, "g");
  let s = text.replace(group, (_all, sp: string, first: string, next: string | undefined, at: number) => (next && (sp || at === 0) ? `${sp}${word(first)}` : ""));
  // 괄호 없이 쓴 실제 id ("n6에서") — 맥락에 있는 것만 (일반 글의 f1 같은 걸 잘못 지우지 않게)
  if (known.length) s = s.replace(new RegExp(String.raw`(^|[^A-Za-z0-9_-])(${known.map(reEsc).join("|")})(?![A-Za-z0-9_-])(?=([가-힣])?)`, "g"), (_all, pre: string, id: string, next?: string) => (next ? `${pre}${word(id)}` : pre));
  return s.replace(/\s{2,}/g, " ").replace(/\s+([,.?!])/g, "$1").trim();
}
// 방어 겹 4: id를 뺀 뒤 나가는 글 거르기(지시문 조각·모델 이름·키·내부 주소 — src/lib/guard/live.ts). 소리·화면·Discord가 다 여기를 지난다
export function scrubEvent(m: Meeting, ev: OutEvent): OutEvent {
  return guardEvent(m, scrubIdsEvent(m, ev));
}
function scrubIdsEvent(m: Meeting, ev: OutEvent): OutEvent {
  const f = (x: string) => scrubIds(m, x);
  // 문장 나누기가 먼저라 id를 빼면 "."만 남는 조각이 생긴다 → 앞 문장에 붙인다
  const fs = (xs: string[]) =>
    xs.map(f).reduce<string[]>((out, x) => {
      if (/[가-힣A-Za-z0-9]/.test(x)) out.push(x);
      else if (x && out.length) out[out.length - 1] += x.trim();
      return out;
    }, []);
  switch (ev.type) {
    case "speak":
      return { ...ev, text: f(ev.text), sentences: fs(ev.sentences) };
    case "prepare":
      return { ...ev, sentences: fs(ev.sentences) };
    case "queued":
    case "hand_raise":
      return { ...ev, preview: f(ev.preview) };
    case "private":
      return { ...ev, text: f(ev.text) };
    case "change_card":
      return { ...ev, title: f(ev.title), to: f(ev.to), ...(ev.from ? { from: f(ev.from) } : {}) };
    case "show":
      return ev.canvas.kind === "text" ? { ...ev, canvas: { ...ev.canvas, lines: ev.canvas.lines.map(f) } } : ev;
    default:
      return ev;
  }
}

// 부름·설정 대답은 기다리지 않고 바로 말한다.
// about: 무엇에 대한 대답인지 (부름에 대한 답은 그 질문 발화)
// 대답 글에 섞인 근거 id("(n26)", "#52")는 소리로 읽히면 안 된다 (Haiku 대답 실험에서 나옴)
export const SPOKEN_ID = /\s*[(（]\s*(?:[nf]\d+|#\d+|[0-9a-f]{8}-[0-9a-f-]{27,})(?:\s*[,·]\s*(?:[nf]\d+|#\d+|[0-9a-f]{8}-[0-9a-f-]{27,}))*\s*[)）]/g;
export function stripSpokenIds(text: string): string {
  return text.replace(SPOKEN_ID, "");
}

// 출력 형식 이야기가 말로 새어 나온 문장 ("근거 줄은 비울게요." — 11/14 새 팀 bench 대답 끝)
// 초안 뒤 이어 쓰기에서 "첫마디에서 이미 말씀드렸어요."처럼 지시문을 되짚는 말도 (11/14 새 팀 bench)
export const META_SENTENCE = /근거\s*(?:줄|란|칸)|근거는\s*비|NONE\b|첫\s*마디|이미\s*말씀\s*드렸/;
export function sayNow(m: Meeting, kind: ActionKind, sentences: string[], evidence: Evidence[], about?: Utt, actionId?: string) {
  if (kind === "answer") sentences = sentences.map(stripSpokenIds).filter((x) => x && !META_SENTENCE.test(x));
  // 자기 얘기에 모델·회사 이름이 섞이면 정해진 말로 바꾸는 건 나가는 글 거르기가 한다 (scrubEvent → src/lib/guard/live.ts guardEvent, 11/14 기헌: 모델 이름을 밝히지 않는다)
  // 팀이 모델을 의논하는데 "어떤 모델을 쓰는지는 말씀드리기 어려워요"를 붙이면 뗀다 (속을 묻는 게 아님)
  if (kind === "answer" && about && isModelTopic(about.text)) sentences = sentences.filter((x) => !/모델을\s*쓰는지는?\s*말씀드리기\s*어려|^저는\s*미티예요[,.]?$/.test(x));
  if (!sentences.length) return;
  const last = about ?? m.utts[m.utts.length - 1];
  const c = newCandidate(m, last ?? { id: 0, t0: 0, t1: 0, text: "", receivedAt: Date.now() }, kind, { sentences, evidence, verified: true, ...(actionId ? { actionId } : {}) });
  c.state = "ready";
  c.t.ready = Date.now();
  if (GROUND.mode === "shadow") carryGround.plan(m, c); // 근거 검사 그림자: 1:1 찾아보기(LOOKUP)가 맡긴 찾기 결과와 근거 id (리서치 후보만, 세지 않는 칸)
  if (FLOOR.mode === "shadow") floorShadow.sayNow(m, c);
  deliver(m, c, "ready");
}

export function deliver(m: Meeting, c: Candidate, via: Timing["via"]) {
  // 말로 짚을 땐 여는 말을 차례로 앞에 붙이고 되묻는 말 하나로 맺는다 — 최대 2문장
  if (c.kind === "conflict") {
    c.sentences = conflictSpeech(m, c.sentences, c.respoken);
    m.conflictsSpoken++;
  }
  const cost = VOICE_COST[c.kind];
  const shadowed = m.shadow.has(c.kind as RoleKind);
  // 스스로 꺼내는 말은 예산의 문장 수까지 (부름 대답·설정 대답은 그대로)
  if (cost !== undefined && m.budget) c.sentences = c.sentences.slice(0, m.budget.maxSentences);
  // Discord 자리: 길게 말할 것(목록, 주소, 숫자 여러 개)은 소리로 한 문장, 전부는 카드로 → 봇이 글 채팅에 올린다 (venue.ts)
  const chat = m.venue?.kind === "discord" ? chatOverflow(c.kind, c.sentences) : null;
  if (chat) {
    emit(m, { type: "show", actionId: c.actionId, canvas: { kind: "text", title: "미티가 한 말", lines: chat.all }, ttlMs: 90_000 });
    c.sentences = chat.say;
  }
  c.t.delivered = Date.now();
  if (cost !== undefined && !shadowed) {
    m.voiceLedger.push({ at: c.t.delivered, cost, kind: c.kind });
    if (m.budget) emitBudget(m);
  }
  const text = c.sentences.join(" ");
  c.state = "spoken";
  c.t.via = via;
  m.meetyActedAtUtt = latestId(m);
  m.spoken.push({ actionId: c.actionId, text, at: Date.now() });
  // 먼저 꺼낸 제안(suggest)은 쿨다운을 안 건다 — 바로 뒤 어긋남이 손들기로 밀리던 것(P2). 제안끼리는 먼저 꺼내기 간격이 막는다
  if (cost !== undefined && !shadowed && c.kind !== "suggest") {
    c.prevConflictAt = m.lastConflictAt;
    m.lastConflictAt = Date.now();
  }
  if (c.kind === "conflict") for (const x of [...c.nodeIds, ...c.factIds]) m.flagged.add(x);
  // 스스로 꺼내는 말은 "왜" 카드를 먼저 보여 줄 시간(예고)을 준다. 손든 걸 수락했거나 부른 거면 바로
  const leadMs = cost !== undefined && via !== "respond" && !quiet(m) ? TIMING.leadMs[m.intensity === "low" ? "mid" : m.intensity] : undefined;
  // urgent(계약 1302725): 다이얼 5 이상의 확정 어긋남 — 화면이 짧은 틈에 바로 시작하고 "끼어들지 마"보다 먼저 받은 건 안 버린다 (시나리오 A)
  c.urgent = c.kind === "conflict" && m.participation >= URGENT_DIAL;
  if (FLOOR.mode === "shadow") floorShadow.emitted(m, c, "sound"); // 표 세기 (막지 않는다)
  if (GROUND.mode === "shadow") groundShadow.out(m, c, "deliver"); // 근거 검사 그림자 (세기만 한다)
  voiceOut(m, { type: "speak", actionId: c.actionId, kind: c.kind, text, sentences: c.sentences, evidence: c.evidence, ...(leadMs ? { leadMs } : {}), ...(c.urgent ? { urgent: true as const } : {}) });
  // 사건 기록: 역할의 소리 나섬 (부름 대답·설정 대답은 역할 판정이 아니라 안 적는다)
  if (TRAIL.on && isTrailRole(c.kind)) fire(m, Date.now(), c.kind, "voice", { actionId: c.actionId, uttId: c.uttId, via, ...(shadowed ? { shadow: true } : {}) });
}

// "끼어들지 마"가 오면 화면은 아직 소리를 안 낸 지적을 버린다(client.ts) — 단 urgent는 안 버린다(계약 1302725).
// 그래서 urgent 없이(다이얼 5 밑) 방금(15초 안) 보낸 어긋남만 손들기로 다시 남긴다 — urgent까지 다시 들면 카드가 겹친다
export const KEEP_AS_HAND_MS = 15_000;
export const URGENT_DIAL = 5;
export function keepConflictAsHand(m: Meeting) {
  for (const c of m.cands.filter((x) => x.kind === "conflict" && x.state === "spoken" && !x.urgent && x.t.delivered && Date.now() - x.t.delivered < KEEP_AS_HAND_MS && !x.respoken)) {
    const u = m.utts.find((x) => x.id === c.uttId) ?? m.utts[m.utts.length - 1];
    if (!u) continue;
    const h = newCandidate(m, u, "conflict", { sentences: c.sentences.map(stripOpener).filter(Boolean), evidence: c.evidence, nodeIds: c.nodeIds, factIds: c.factIds, verified: true, why: c.why });
    if (FLOOR.mode === "shadow") floorShadow.keepConflictAsHand(m, h);
    raise(m, h, "muted");
  }
}

// 어긋남 지적의 말 꼴 (10/31 S6: 2문장 8.9초~4문장 16초로 들쭉날쭉 → 고정): "여는 말, 언제 무엇으로 정했는지." + 되묻는 한 문장.
// 이번 차례(m.conflictsSpoken)로 여는 말·되묻는 말을 고르니, 미리 굽기(prepare)와 말하기(speak)의 글자가 같다.
// 다시 말하기(respoken)는 남은 문장 그대로(최대 2문장)에 여는 말만 붙인다
export function conflictSpeech(m: Meeting, sentences: string[], respoken = false): string[] {
  const lines = sentences.flatMap(splitSentences).map(stripOpener).filter(Boolean);
  if (!lines.length) return [];
  const k = m.conflictsSpoken;
  const body = respoken ? lines.slice(0, 2) : [lines[0], CONFLICT_ASKS[k % CONFLICT_ASKS.length]];
  return [withOpener(OPENERS[k % OPENERS.length], body[0]), ...body.slice(1)];
}

// why: 소리로 갈 것을 손으로 내린 까닭 (사건 기록에만 쓴다. 채널이 원래 손이면 없음)
export function raise(m: Meeting, c: Candidate, why?: HoldCode) {
  c.state = "raised";
  c.t.delivered = Date.now();
  m.meetyActedAtUtt = latestId(m);
  for (const x of [...c.nodeIds, ...c.factIds]) m.flagged.add(x);
  if (FLOOR.mode === "shadow") floorShadow.emitted(m, c, "hand"); // 표 세기 (막지 않는다)
  if (GROUND.mode === "shadow") groundShadow.out(m, c, "raise"); // 근거 검사 그림자 (세기만 한다)
  emit(m, { type: "hand_raise", actionId: c.actionId, kind: c.kind, preview: c.sentences.join(" "), evidence: c.evidence });
  if (TRAIL.on && isTrailRole(c.kind)) fire(m, Date.now(), c.kind, "hand", { actionId: c.actionId, uttId: c.uttId, ...(why ? { code: why } : {}) });
}

// code: 사건 기록의 까닭 코드 (주면 그 역할의 참음으로 적는다)
export function cancel(m: Meeting, c: Candidate, reason: "barge_in" | "stale" | "dismissed", note?: string, code?: HoldCode) {
  c.state = "cancelled";
  c.note = note ?? reason;
  emit(m, { type: "cancel", actionId: c.actionId, reason, note: c.note });
  if (TRAIL.on && code && isTrailRole(c.kind)) hold(m, Date.now(), c.kind, code, { actionId: c.actionId, uttId: c.uttId });
}

// 할 말을 만든 뒤 맞장구가 아닌 말이 STALE_AFTER마디 넘게 지나면 주제가 넘어간 것
// 사건 기록의 까닭 코드: 준비 호출이 아직 안 끝난(preparing) 어긋남은 생각이 대화에 뒤처진 것이라 stale_think,
// 준비를 마치고 틈을 기다리던 말과 역할 빈칸(preparing이 담당 없는 한 마디를 기다리는 상태다)은 발언 수로 낡은 stale_turns.
// 안건이 바뀐 것(stale_agenda)은 여기서 알 수 없어 쓰지 않는다
export function expireStale(m: Meeting) {
  for (const c of m.cands) {
    if ((c.state !== "ready" && c.state !== "preparing") || VOICE_COST[c.kind] === undefined) continue;
    const stale = m.utts.filter((u) => u.id > c.uttId && !isBackchannel(u.text)).length > (c.staleAfter ?? STALE_AFTER);
    if (FLOOR.mode === "shadow") floorShadow.expireStale(m, c, stale ? "drop" : "keep");
    if (stale) cancel(m, c, "stale", "주제가 넘어감", TRAIL.on ? (c.state === "preparing" && c.kind === "conflict" ? "stale_think" : "stale_turns") : undefined);
  }
}

// 소리 슬롯은 하나: 준비된 스스로 꺼내는 말 가운데 우선순위가 가장 높은 것, 같으면 먼저 만든 것.
// 다이얼이 높으면(평평) 우선순위 대신 먼저 준비된 것부터
export function frontReady(m: Meeting): Candidate | undefined {
  const ready = m.cands.filter((c) => c.state === "ready" && VOICE_COST[c.kind] !== undefined);
  if (m.profile.flatPriority) return ready.sort((a, b) => (a.t.ready ?? 0) - (b.t.ready ?? 0))[0];
  return ready.sort((a, b) => PRIORITY[b.kind as RoleKind] - PRIORITY[a.kind as RoleKind])[0];
}

// 이 역할을 지금 어느 채널로 내나 (다이얼 + 역할 덮어쓰기)
export function chan(m: Meeting, kind: ActionKind): Channel {
  const c = channelOf(m.profile, m.roles, kind);
  return m.solo && !m.quietAsked && c === "hand" ? "voice" : c; // 1:1엔 손들 화면을 볼 다른 사람이 없다 — 소리로 (끼어들지 말라고 했으면 그대로)
}
// 강도 하(손만 듦) — 1:1에선 다이얼이 낮아도 소리로 말한다
export function quiet(m: Meeting): boolean {
  return m.intensity === "low" && (!m.solo || m.quietAsked);
}

// 1:1 판단: 참석자가 한 명. 참석자 목록이 없을 때만 받아쓰기 화자로 — 모든 말에 이름이 붙었고 한 사람뿐인 채로 SOLO_MIN_UTTS마디
// (참석자가 여럿이면 화자로 1:1이라 하지 않는다: 회의 첫머리엔 한 사람만 말하기 쉽고, 등록 안 한 사람 말엔 이름이 없다)
export const SOLO_MIN_UTTS = 3;
// 11/14 베타(기헌 혼자 3분 회의): 목소리 등록 없이 쓰면 말이 "화자 1"(임시 화자)이나 이름 없이 와서 이름으로는 1:1을 못 알아봤다.
// 이름이 없으면 임시 화자로 센다. 참석자가 여럿으로 잡혀 있어도(화면 기본값은 팀원 전부) 사람 말이 SOLO_BY_VOICE마디 넘게 한 목소리뿐이면
// 혼자 쓰는 회의로 보고, 다른 목소리가 한 번이라도 나오면 그때부터 여럿이 하는 회의다
export const SOLO_BY_VOICE = 4;
export function updateSolo(m: Meeting, u: Utt) {
  if (m.mode === "presentation") return void (m.solo = false); // 발표는 청중에게 하는 말
  if (m.participants.length === 1) return void (m.solo = true);
  const who = (x: Utt) => x.speaker || x.tempSpeaker;
  if (!u.echo && who(u)) m.speakersSeen.add(who(u)!);
  const real = m.utts.filter((x) => !x.echo && x.text);
  // 여럿으로 잡힌 회의는 등록 안 한 목소리(임시 화자)만 하나일 때만 — 이름 붙은 목소리가 나오면(등록한 팀) 전처럼 여럿
  if (m.participants.length > 1) return void (m.solo = m.speakersSeen.size === 1 && real.length >= SOLO_BY_VOICE && real.every((x) => !x.speaker && x.tempSpeaker));
  m.solo = m.speakersSeen.size === 1 && real.length >= SOLO_MIN_UTTS && real.every((x) => who(x));
}
