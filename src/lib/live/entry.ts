// 미티 입구: 들어온 말 하나를 코드로 가른다 (docs/pipeline/target.md 2절 ①, 4-1, 6절 등급과 범위, 9절 첫 줄, 10절 S0).
// 미티를 부른 말인가, 앞 부름에 잇는 물음인가, 조절 명령인가, 그냥 회의 말인가. 누구 말인가, 출처 등급, 범위도 같이 붙인다.
// 순수 함수다. 회의 상태는 읽기 전용 스냅숏(EntryView)으로만 받고 아무것도 고치지 않는다. 시각도 스냅숏이 들고 온다.
// S0(MEETY_ENTRY=shadow)에서는 utterance.ts의 옛 계산이 그대로 동작을 정한다. 이 판정은 Utt.entry에 적어 옛 판정과 견주기만 한다.
// 일곱 역할(어긋남, 역할 빈칸, 리서치, 피드백, 갈등 구조, 조용한 멤버, 제안)은 모두 "부름이 아닌 말"에서 계기를 찾으므로
// 이 분류가 틀리면 일곱 역할 모두의 입력이 바뀐다. 그래서 옛 계산과 한 글자도 다르지 않은지부터 그림자로 잰다.
import type { Intensity } from "./contract";
import { callWithoutQuestion, hasWakeWord, isAskingYou, isBackchannel, isBareCall, isCommaCall, isEndPhrase, isLeadingCall, isMeetyCommand, isTrailingCall, isVocative, overlap, parseSettingsCommand, SCREEN_LINES } from "./rules";

// ── 스위치 ─────────────────────────────────────────────
// off: 새 것은 아무것도 안 돈다 (기본). shadow: 옛 계산 옆에서 입구 판정을 만들어 Utt에 적고 옛 판정과 견준다. 동작은 옛 계산이 정한다
export type EntryMode = "off" | "shadow";
export function entryModeOf(raw: string | undefined): EntryMode {
  return raw?.trim() === "shadow" ? "shadow" : "off";
}
export const ENTRY: { mode: EntryMode } = { mode: entryModeOf(process.env.MEETY_ENTRY) };

// ── 출처 등급 (target.md 6절) ───────────────────────────
// 코드가 붙인다. 모델이 붙이지 않는다. 권한(승인, 설정 넓히기)을 세울 수 있는 것은 앞의 둘뿐이다
export const GRADES = ["settings", "caller_now", "meeting_talk", "material", "outside", "self", "worker", "timer"] as const;
export type Grade = (typeof GRADES)[number];
export const AUTHORITY_GRADES: readonly Grade[] = ["settings", "caller_now"];
// 말이 아닌 사건의 등급. 화면 누름은 settings, 올린 자료와 노션은 material, 웹과 채널 글과 닉네임은 outside,
// 미티 자신의 말은 self, 일꾼 보고는 worker, 타이머 일은 timer. 모르는 출처는 권한이 없는 outside로 읽는다
export type EntrySource = "press" | "material" | "notion" | "web" | "chat" | "nickname" | "self" | "worker" | "timer";
export function gradeOfSource(source: unknown): Grade {
  switch (source) {
    case "press":
      return "settings";
    case "material":
    case "notion":
      return "material";
    case "self":
      return "self";
    case "worker":
      return "worker";
    case "timer":
      return "timer";
    default:
      return "outside";
  }
}

// ── 범위 (target.md 6절) ─────────────────────────────
// team 또는 private:<사용자 id>. 없거나 깨졌으면 가장 좁게 읽는다. 가장 좁은 것은 받는 사람이 없는 사설(빈 id)이다: 아무에게도 안 간다
export type Scope = "team" | `private:${string}`;
export const NARROWEST_SCOPE: Scope = "private:";
const PRIVATE_ID = /^[^\s:\p{Cc}\p{Cf}]{1,128}$/u;
export function readScope(raw: unknown): Scope {
  if (raw === "team") return "team";
  if (typeof raw === "string" && raw.startsWith("private:")) {
    const id = raw.slice("private:".length);
    if (PRIVATE_ID.test(id)) return `private:${id}`;
  }
  return NARROWEST_SCOPE;
}
// 둘 가운데 좁은 쪽. 사설끼리 받는 사람이 다르면 둘 다에게 보일 수 없으니 아무에게도 안 가는 쪽
export function narrowerScope(a: unknown, b: unknown): Scope {
  const x = readScope(a);
  const y = readScope(b);
  if (x === "team") return y;
  if (y === "team") return x;
  return x === y ? x : NARROWEST_SCOPE;
}

// ── 부름 꼴 ──────────────────────────────────────────
// 오늘 코드가 실제로 가르는 것만 둔다 (utterance.ts, answer.ts의 fastCall)
//   none        부름이 아닌 회의 말. 일곱 역할의 계기를 찾는 말이다
//   call        부르는 꼴이고 물음이 같이 있음 ("미티야, 시장 규모 얼마야?") → 빠른 부름 길
//   bare        이름만 부름 ("미티야.") → "네?" 하고 다음 말을 이 부름의 물음으로 기다린다
//   held        이름이 뒤에 오고 물음이 없음 ("…정해요, 미티.") → 잠깐 쥐었다가 이어 말이 없으면 그 말만으로 답한다
//   follow      bare나 held 뒤 기다리는 동안 온 말 → 앞 부름의 물음
//   name        이름은 있는데 부르는 꼴이 아님 ("미티 목소리는…") → 부름인지는 watch가 고른다
//   after_meety 미티가 방금(한 마디 안) 말한 뒤 2인칭 물음이나 물음표 물음 → 대답할지는 모델이 정한다
//   solo        사람 한 명과 하는 회의(1:1)에서 이름 없이 한 말 → 대답할지는 모델이 정한다
export type CallKind = "none" | "call" | "bare" | "held" | "follow" | "name" | "after_meety" | "solo";
// 코드가 부름으로 세운 꼴. after_meety와 solo는 이름도 부르는 꼴도 없고 대답할지를 모델이 정하므로 여기에 없다 (target.md 4-1)
const CODE_CALLS: ReadonlySet<CallKind> = new Set(["call", "bare", "held", "follow"]);

// 미티가 말하던 동안 들어온 말(echo)의 가름: 미티 자기 소리, 사람 말, 애매함
export type EchoAs = "mine" | "echo" | "human";
export const ECHO_MINE_MIN = 0.5; // 미티 말과 이만큼 넘게 겹치면 미티 자기 소리
export const ECHO_HUMAN_MAX = 0.3; // 이 밑이면 사람 말
export const ECHO_HUMAN_CHARS = 6; // 너무 짧은 조각(잡음·"음")은 사람 말로 단정하지 않는다

// ── 조절 명령 ─────────────────────────────────────────
// member: 누가 시켰나. ok(참여자이거나 화자를 모름), unconfirmed(참여자 목록이 없어 확인 못 함 → 화면 확인), outsider(참여자가 아닌 목소리 → 무시)
export type Member = "ok" | "unconfirmed" | "outsider";
export type Control =
  | { kind: "settings"; intensity: Intensity; direction: "down" | "up"; member: Member }
  | { kind: "already_low"; member: "ok" | "outsider" }; // 이미 조용한데 "끼어들지 마" — 바꿀 건 없지만 들었다고 답한다

// ── 입력과 판정 ───────────────────────────────────────
export interface EntryInput {
  id: number;
  text: string; // utterance.ts가 다듬은 글 (cleanText, joinWakeSplits, neutralizeLine 뒤). Utt.text와 같다
  speaker?: string; // 지금은 받아쓰기 화자 이름이다. 사용자 id는 신원 일(A1) 뒤에 온다. 이름만으로는 같은 이름의 다른 사람을 못 가른다 (tests/identity)
  echo?: { screenSim?: number }; // 미티가 말하던 동안 들어온 말일 때만. screenSim은 화면이 잰 겹침 0~1
  scope?: unknown; // 표면이 준 범위. 음성 회의의 발화는 "team"
}
// 판정에 필요한 회의 상태만 떠 온 읽기 전용 스냅숏. 시각(now)도 여기서 온다
export interface EntryView {
  now: number;
  intensity: Intensity;
  participants: readonly string[];
  meetyActedAtUtt: number; // 미티가 마지막으로 말하거나 손을 든 때의 마지막 발화 id
  solo: boolean;
  spokenTail: readonly string[]; // 미티가 최근 소리 낸 말 세 개 (echo를 가를 때 시점)
  lastSpokenKind?: string; // 미티가 마지막으로 소리 낸 말의 종류
  awaitCall?: { readonly id: number; readonly until: number; readonly speaker?: string }; // 물음 없는 부름이 다음 말을 기다리는 중. speaker는 그 부름의 화자
}
export interface Entry {
  uttId: number;
  call: CallKind;
  followOf?: number; // call이 follow면 앞 부름의 발화 id
  wake: boolean; // 이름이 들었거나 앞 부름에 잇는 말
  addressed: boolean; // 설정 명령을 받을 만큼 미티에게 한 말 (부르는 꼴, 맨 앞 부름, 미티가 방금 나섬, 미티에게만 쓰는 말)
  toMeety: boolean; // 방어 겹 3이 보는 말 (이름, 1:1, 미티 말 바로 뒤 2인칭 물음)
  callShaped: boolean; // 방어 겹 3의 부르는 꼴
  settingsShaped: boolean; // 설정 명령 꼴 (무시한 것도). 빠른 부름 길로 안 보낸다
  control?: Control;
  end: boolean; // 회의 끝 말
  echo?: EchoAs;
  who?: string;
  grade: Grade;
  scope: Scope;
}

export function isCallShapedText(text: string): boolean {
  return isVocative(text) || isCommaCall(text) || isBareCall(text) || isTrailingCall(text);
}
// 미티가 방금 같은 꼴로 제 이름을 말했나 (이름 뒤 글자까지 같아야 같은 꼴)
export function saidSameCallIn(tail: readonly string[], text: string): boolean {
  const k = /(미티|미띠|밋티|밋띠|메티|메띠|미치)(야|아|씨|님)?([^가-힣]|$)/.exec(text);
  if (!k) return false;
  const form = `${k[1]}${k[2] ?? ""}`;
  const re = new RegExp(`${form}${k[2] ? "" : "(?![가-힣])"}`);
  return tail.some((s) => re.test(s));
}
const chars = (x: string) => [...x.replace(/[\s\p{P}]/gu, "")].length;
function simTo(text: string, tail: readonly string[], screen: number | undefined, withScreenLines: boolean): number {
  const lines = [...tail, ...(withScreenLines ? SCREEN_LINES : [])];
  return Math.max(0, ...lines.map((s) => overlap(text, s)), typeof screen === "number" && screen >= 0 && screen <= 1 ? screen : 0);
}
// echo 말 가르기. 부름은 이름을 빼고 미티 말과 견주고, 짧은 부름은 화면 여는 말과 견주지 않는다
export function echoOf(text: string, tail: readonly string[], screen?: number): { as: EchoAs; sim: number } {
  const callish = hasWakeWord(text) && isCallShapedText(text) && !saidSameCallIn(tail, text);
  const rest = text.replace(/(?:미티|미띠|밋티|밋띠|메티|메띠|미치)(?:야|아|씨|님)?/g, " ");
  const bareish = callish && chars(rest) < ECHO_HUMAN_CHARS;
  const sim = bareish ? simTo(rest, tail, undefined, false) : simTo(text, tail, screen, true);
  const as: EchoAs = sim > ECHO_MINE_MIN ? "mine" : sim < ECHO_HUMAN_MAX && (chars(text) >= ECHO_HUMAN_CHARS || bareish) ? "human" : "echo";
  return { as, sim };
}

// 입구 분류. 같은 입력이면 같은 판정이고, 입력과 스냅숏을 고치지 않는다
export function classifyUtterance(input: EntryInput, view: EntryView): Entry {
  const text = input.text;
  const base = { uttId: input.id, ...(input.speaker ? { who: input.speaker } : {}), scope: readScope(input.scope) };
  const echo = input.echo ? echoOf(text, view.spokenTail, input.echo.screenSim).as : undefined;
  if (echo === "mine") return { ...base, call: "none", wake: false, addressed: false, toMeety: false, callShaped: false, settingsShaped: false, end: false, echo, grade: "self" };

  const named = hasWakeWord(text);
  const shaped = isCallShapedText(text);
  const w = view.awaitCall;
  // 앞 부름에 잇는 물음: 부르는 꼴이 아닌 말이 기다리는 시간 안에, 부름보다 뒤에, 맞장구만은 아닐 때
  const follows = (!named || !shaped) && !!w && input.id > w.id && view.now <= w.until && !isBackchannel(text);
  const wake = named || follows;
  const recent = input.id - view.meetyActedAtUtt <= 1;
  const addressed = isVocative(text) || isLeadingCall(text) || recent || isMeetyCommand(text);
  const cmd = addressed ? parseSettingsCommand(text, view.intensity) : null;
  const alreadyLow = !cmd && addressed && view.intensity === "low" && parseSettingsCommand(text, "high")?.intensity === "low";
  const known = view.participants.length > 0;
  const listed = !!input.speaker && view.participants.includes(input.speaker);
  let control: Control | undefined;
  if (cmd) control = { kind: "settings", intensity: cmd.intensity, direction: cmd.direction, member: !input.speaker ? "ok" : !known ? "unconfirmed" : listed ? "ok" : "outsider" };
  else if (alreadyLow) control = { kind: "already_low", member: !input.speaker || !known || listed ? "ok" : "outsider" };

  const askingYou = isAskingYou(text);
  const toMeety = wake || view.solo || (recent && askingYou);
  const callShaped = (wake && (shaped || follows)) || (!wake && view.solo) || (!wake && recent && askingYou);
  const settingsShaped = !!parseSettingsCommand(text, "high") || !!parseSettingsCommand(text, "low");

  let call: CallKind;
  if (follows) call = "follow";
  else if (named && shaped) call = callWithoutQuestion(text) ? (isBareCall(text) ? "bare" : "held") : "call";
  else if (named) call = "name";
  else if (view.solo) call = "solo";
  else if (recent && (askingYou || (/[?？]\s*$/.test(text) && view.lastSpokenKind !== "ack"))) call = "after_meety";
  else call = "none";

  return {
    ...base,
    call,
    ...(follows && w ? { followOf: w.id } : {}),
    wake,
    addressed,
    toMeety,
    callShaped,
    settingsShaped,
    ...(control ? { control } : {}),
    end: isEndPhrase(text),
    ...(echo ? { echo } : {}),
    grade: gradeOfUtterance({ call, control: !!control, echo, speaker: input.speaker, participants: view.participants, ...(follows && w?.speaker ? { callerSpeaker: w.speaker } : {}) }),
  };
}

// ── 말의 출처 등급 (target.md 6절, 9절 "지시와 자료 나누기", 8절 신원) ──────
// caller_now는 settings와 함께 권한(승인, 설정 넓히기)을 세울 수 있는 등급이라 좁게 준다. 셋이 다 맞을 때만이다.
//   1. 코드가 세운 부름(call, bare, held, follow)이거나 코드가 읽은 조절 명령이다
//   2. 그 목소리가 참여자 목록에 있는 이름으로 확인됐다. 화자를 모르거나(빈 화자, 임시 화자), 목록이 없어 확인을 못 했거나(unconfirmed),
//      목록에 없으면(outsider) 안 준다. 좁히는 명령은 권한 없이도 받으므로(8절) 등급을 낮춰도 오늘 동작과 부딪치지 않는다
//   3. 미티 자기 소리일 수 있는 애매한 echo가 아니다. 이어 묻기(follow)는 앞 부름을 한 그 목소리일 때만이다 ("부른 사람의 이번 말")
// after_meety와 solo는 부름이 아니라 대답할지 모델이 정하는 말이라 meeting_talk다. 미티 자기 소리(mine)는 위에서 self로 끝난다.
// 이름은 사용자 id가 아니다. 같은 이름의 다른 사람도 2를 지난다 (신원 구멍, tests/identity/known.ts). 그래서 이 등급만으로 승인을 열지 않는다
export interface GradeFacts {
  call: CallKind;
  control: boolean;
  echo?: EchoAs;
  speaker?: string;
  participants: readonly string[];
  callerSpeaker?: string; // follow일 때 앞 부름의 화자
}
export function gradeOfUtterance(f: GradeFacts): Grade {
  if (f.echo === "mine") return "self";
  if (f.echo === "echo") return "meeting_talk";
  const confirmed = !!f.speaker && f.participants.includes(f.speaker);
  if (!confirmed) return "meeting_talk";
  if (f.control) return "caller_now";
  if (!CODE_CALLS.has(f.call)) return "meeting_talk";
  return f.call !== "follow" || f.callerSpeaker === f.speaker ? "caller_now" : "meeting_talk";
}

// 판정을 Utt에 싣는다. 세지 않는 칸(enumerable: false)으로 둬서 저장(durableState의 펼침, JSON)과 화면 사건에 안 실린다. 두뇌 안에서만 읽는다
export function setUttEntry(u: object, e: Entry): void {
  Object.defineProperty(u, "entry", { value: e, enumerable: false, writable: true, configurable: true });
}

// ── 그림자 견주기 ─────────────────────────────────────
// 옛 계산과 입구 판정을 같은 꼴로 줄여 견준다. 글은 담지 않는다 (Utt에 있는 것 말고는 글을 베끼지 않는다)
// 옛 쪽은 옛 길이 실제로 계산하고 실제로 간 갈래를 적는다. 입구 함수를 다시 적어 옮긴 값이 아니어야 둘이 갈릴 수 있다 (utterance.ts의 oldVerdict와 갈래마다의 적기).
// 옛 쪽 call이 비어 있으면 옛 길이 부름 갈래까지 가지 않은 말이다 (설정 명령, 인사, 방어 겹 3, 사람인 척 같은 정해진 답이 먼저 맡음). 그때 call은 견주지 않는다
export interface CallVerdict {
  echo?: EchoAs;
  call?: CallKind;
  wake: boolean;
  addressed: boolean;
  control: string; // "none", "settings:<강도>:<방향>:<누가>", "already_low:<누가>"
  settingsShaped: boolean;
  toMeety: boolean;
  callShaped: boolean;
  end: boolean;
}
export function controlKey(c: Control | undefined): string {
  if (!c) return "none";
  return c.kind === "settings" ? `settings:${c.intensity}:${c.direction}:${c.member}` : `already_low:${c.member}`;
}
export function verdictOf(e: Entry): CallVerdict {
  return { ...(e.echo ? { echo: e.echo } : {}), call: e.call, wake: e.wake, addressed: e.addressed, control: controlKey(e.control), settingsShaped: e.settingsShaped, toMeety: e.toMeety, callShaped: e.callShaped, end: e.end };
}
const VERDICT_KEYS: (keyof CallVerdict)[] = ["echo", "call", "wake", "addressed", "control", "settingsShaped", "toMeety", "callShaped", "end"];
// 다른 칸 이름들. 옛 길이 미티 자기 소리로 버린 말은 그 뒤를 계산하지 않으므로 echo만 견준다. 옛 길이 부름 갈래에 닿지 않은 말은 call을 빼고 견준다
export function diffVerdict(old: CallVerdict, neu: CallVerdict): (keyof CallVerdict)[] {
  if (old.echo === "mine" || neu.echo === "mine") return old.echo === neu.echo ? [] : ["echo"];
  return VERDICT_KEYS.filter((k) => !(k === "call" && old.call === undefined) && old[k] !== neu[k]);
}

export const ENTRY_SAMPLES_MAX = 20;
export interface EntrySample {
  uttId: number;
  fields: (keyof CallVerdict)[];
  old: CallVerdict;
  entry: CallVerdict;
}
// 회의마다 하나. 센 수와 앞쪽 다른 판정 몇 개만 (크기가 정해져 있다)
export interface EntryShadow {
  agree: number;
  disagree: number;
  errors: number; // 그림자 계산이 던진 수 (옛 길은 그대로 간다)
  byField: Partial<Record<keyof CallVerdict, number>>;
  samples: EntrySample[];
}
// 회의 객체에 칸을 더하지 않고 옆에 둔다 (회의 상태 파일은 다른 일이 고치는 중이고, 회의 객체를 통째로 펼치는 곳에 새지 않게)
const shadows = new WeakMap<object, EntryShadow>();
export function entryShadowOf(owner: object): EntryShadow | undefined {
  return shadows.get(owner);
}
function shadowFor(owner: object): EntryShadow {
  let s = shadows.get(owner);
  if (!s) shadows.set(owner, (s = { agree: 0, disagree: 0, errors: 0, byField: {}, samples: [] }));
  return s;
}
export function noteEntryShadow(owner: object, uttId: number, old: CallVerdict, neu: CallVerdict): (keyof CallVerdict)[] {
  const s = shadowFor(owner);
  const fields = diffVerdict(old, neu);
  if (!fields.length) {
    s.agree++;
    return fields;
  }
  s.disagree++;
  for (const f of fields) s.byField[f] = (s.byField[f] ?? 0) + 1;
  if (s.samples.length < ENTRY_SAMPLES_MAX) s.samples.push({ uttId, fields, old: { ...old }, entry: { ...neu } });
  return fields;
}
export function noteEntryError(owner: object): void {
  shadowFor(owner).errors++;
}
