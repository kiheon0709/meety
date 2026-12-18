// 미티 두뇌: utterance (11/10 meeting.ts에서 나눔, 동작은 그대로 — docs/plan/brain-structure.md)
import { type UtteranceReq } from "../contract";
import { type Utt } from "../context";
import { GREETING_TEXT, isGreeting, isBareCall, isTrailingCall, joinWakeSplits, ACK_TEXT, cleanText, CONFIRM_TEXT, hasWakeWord, isHintEcho, IDENTITY_TEXT, isEndPhrase, isAskingYou, isCommaCall, isBackchannel, isHideRecordingRequest, isIdentityRequest, isLeadingCall, isMeetyCommand, isVocative, overlap, parseSettingsCommand, RECORDING_TEXT, SCREEN_LINES } from "../rules";
import { classifyUtterance, ECHO_HUMAN_CHARS, ECHO_HUMAN_MAX, ECHO_MINE_MIN, ENTRY, noteEntryError, noteEntryShadow, setUttEntry, verdictOf, type CallKind, type CallVerdict, type EchoAs, type EntryView } from "../entry";
import { TIMING } from "./state";
import type { Meeting } from "./state";
import { ask, canThink, emit, fail, record, track } from "./runtime";
import { maybeSummarize } from "./memory";
import { BATCH_MAX_UTTS, decideFirst, decideGate, draftOnFinal, finishWatch, flushBatch, judgeLate, settleDraft, startWatch, WATCH_ROLES, watchSkip } from "./watch";
import { checkOwnerGaps, checkQuiet, checkResearch, checkStructure, checkSuggest } from "./team-roles";
import { expireStale, keepConflictAsHand, sayNow, updateSolo } from "./speak";
import { dropStalePre, fastCall, queueAnswer, takeCallFollow } from "./answer";
import { agentTick } from "./proactive";
import { setIntensity, settleBarge } from "./turns";
import { endMeeting } from "./finish";
import { neutralizeLine } from "../../guard/fence";
import { guardInbound, guardState } from "../../guard/live";
import { CLASSIFY_SYSTEM, isGray, REPLY } from "../../guard/inbound";
import { TRAIL, hold, SEVEN_ROLES, type HoldCode } from "../trail";

// 사건 기록: 발화가 역할에 닿기 전에 길이 갈린 자리 (TRAIL.on일 때만 부른다). roles는 이 자리 때문에 그 판단에서 판정이 못 선 역할.
// 부름·설정 길이 맡은 말은 roles 없이 적는다 (그 말도 역할 검사와 watch는 그대로 돈다)
const sharedHold = (m: Meeting, uttId: number, code: HoldCode, by: string, roles?: readonly string[]) => hold(m, Date.now(), "shared", code, { uttId, by, ...(roles ? { roles } : {}) });

// ── 발화 ─────────────────────────────────────────────────
// 빠른 부름 길로 가는 꼴: 부르는 꼴(미티야), 맨 앞 끊어 부름(미티, …/미티. …), 맨 부름(미티.), 이름이 뒤에 오는 부름(…미티는 어떻게 생각해요?, …정해요, 미티.)
// 미티가 방금 같은 꼴로 제 이름을 말했나 ("미티는 지금 회의 기록을…"을 말한 뒤의 "미티야."는 미티 소리가 아니다 — 이름 뒤 글자까지 같아야 같은 꼴)
export function saidSameCall(m: Meeting, text: string): boolean {
  const k = /(미티|미띠|밋티|밋띠|메티|메띠|미치)(야|아|씨|님)?([^가-힣]|$)/.exec(text);
  if (!k) return false;
  const form = `${k[1]}${k[2] ?? ""}`;
  return m.spoken.slice(-3).some((s) => new RegExp(`${form}${k[2] ? "" : "(?![가-힣])"}`).test(s.text));
}
// 미티가 마지막으로 소리 낸 말의 종류 — 받침말·안내("그거 지금 찾아보고 있어요.") 뒤의 물음은 사람끼리 되묻는 말이라 미티에게 하는 말로 안 본다
export function lastSpokenKind(m: Meeting): string | undefined {
  let best: { kind: string; at: number } | undefined;
  for (const c of m.cands) if (c.state === "spoken" && c.t.delivered && (!best || c.t.delivered >= best.at)) best = { kind: c.kind, at: c.t.delivered };
  return best?.kind;
}
export function isCallShaped(text: string): boolean {
  return isVocative(text) || isCommaCall(text) || isBareCall(text) || isTrailingCall(text);
}
// echo 문턱 값은 입구(entry.ts)에 하나로 두고 여기서 그대로 쓴다 (값은 0.5, 0.3, 6 그대로)
export { ECHO_MINE_MIN, ECHO_HUMAN_MAX, ECHO_HUMAN_CHARS };
// echo 말이 미티 말과 얼마나 같은가: 최근 미티 문장(두뇌가 보낸 것 + 화면이 스스로 내는 말)과의 글자 겹침, 화면이 잰 값(echoSim)이 있으면 둘 중 큰 쪽
export function echoSim(m: Meeting, text: string, screen?: number, withScreenLines = true): number {
  const lines = [...m.spoken.slice(-3).map((s) => s.text), ...(withScreenLines ? SCREEN_LINES : [])];
  return Math.max(0, ...lines.map((s) => overlap(text, s)), typeof screen === "number" && screen >= 0 && screen <= 1 ? screen : 0);
}
export function onUtterance(m: Meeting, req: UtteranceReq): void {
  if (m.ended) return void (TRAIL.on && sharedHold(m, req.id, "ended", "utterance", SEVEN_ROLES));
  settleBarge(m, req.id, req.barge);
  const text = neutralizeLine(joinWakeSplits(cleanText(req.text))); // "미. 티" → "미티" (받아쓰기가 쪼갠 이름). 숨은 글자·가짜 구분 표시는 무해하게 (방어 겹 2)
  if (!text || isHintEcho(text)) return void (TRAIL.on && sharedHold(m, req.id, text ? "echo_input" : "no_trigger", text ? "hint_echo" : "empty", SEVEN_ROLES));
  // 입구 그림자 (MEETY_ENTRY=shadow): echo를 가르는 이 시점의 미티 말을 떠 둔다. off면 아무것도 안 한다
  const shadowTail = ENTRY.mode === "shadow" ? m.spoken.slice(-3).map((s) => s.text) : undefined;
  let oldEcho: EchoAs | undefined;
  // 미티가 말하던 동안 들어온 말(echo): 미티 자기 말이 다시 들어온 거면 버린다(화면도 거르지만 한 번 더).
  // 미티 말과 거의 안 겹치면(ECHO_HUMAN_MAX 밑) 미티 말 위로 사람이 한 말이다 → 보통 말처럼 판단에 넣는다
  // (10/31 S6 A2 4판: 미티 여는 말 위로 준영이 어긋난 말을 해 echo가 붙었고, 판단에서 빠져 어긋남을 놓침. 그 말과 겹침 0.09, 미티 말 조각은 1.0).
  // 그 사이(애매)는 녹취에 남기고 설정 명령·호출은 받되, 어긋남 판단·변경 카드에서는 뺀다 (계약 UtteranceReq.echo)
  let echo = !!req.echo;
  if (echo) {
    // 부름("미티.", "미티야, …")은 이름을 빼고 미티 말과 견준다 — 미티는 제 이름을 거의 말하지 않는다. 화면 여는 말("안녕하세요, 미티예요…")에 이름이 있어
    // "미티." 한 마디가 겹침 1.0으로 미티 자기 소리가 됐다 (11/13 latency-500: 미티 대답 소리와 겹친 맨 부름 둘이 대답을 못 받음, 11/14 새 팀 대본).
    // 짧아도 사람 말로 본다. 미티가 방금 제 이름을 말했으면 전처럼
    const callish = hasWakeWord(text) && isCallShaped(text) && !saidSameCall(m, text);
    const chars = (x: string) => [...x.replace(/[\s\p{P}]/gu, "")].length;
    const rest = text.replace(/(?:미티|미띠|밋티|밋띠|메티|메띠|미치)(?:야|아|씨|님)?/g, " ");
    const bareish = callish && chars(rest) < ECHO_HUMAN_CHARS; // 이름 말고는 거의 없는 부름 — 긴 부름은 전처럼 화면이 잰 겹침도 본다
    // 짧은 부름은 화면 여는 말과 견주지 않는다 — "미티야, 안녕."의 "안녕"이 "안녕하세요, 미티예요…"와 겹쳐 미티 소리로 버려졌다 (11/14 실제 부름 bench 3판)
    const sim = bareish ? echoSim(m, rest, undefined, false) : echoSim(m, text, (req as UtteranceReq & { echoSim?: number }).echoSim);
    const as = sim > ECHO_MINE_MIN ? "mine" : sim < ECHO_HUMAN_MAX && (chars(text) >= ECHO_HUMAN_CHARS || bareish) ? "human" : "echo";
    m.echoLog.push({ uttId: req.id, sim: Math.round(sim * 100) / 100, as });
    oldEcho = as;
    if (as === "mine") {
      const mineView = shadowTail ? safely(m, () => entryView(m, shadowTail)) : undefined;
      if (mineView) shadowEntry(m, req, text, mineView, undefined, { echo: "mine", call: "none", wake: false, addressed: false, control: "none", settingsShaped: false, toMeety: false, callShaped: false, end: false });
      if (TRAIL.on) sharedHold(m, req.id, "echo_input", "mine", SEVEN_ROLES);
      return;
    }
    echo = as === "echo";
  }
  const turn = (req as UtteranceReq & { turn?: number }).turn; // 말 끝 확률 (S2 Smart Turn, 계약 들어가기 전 확장)
  const tempSpeaker = (req as UtteranceReq & { tempSpeaker?: string }).tempSpeaker; // 임시 화자 (실시간 확장, 기록에만)
  const u: Utt = { id: req.id, t0: req.t0, t1: req.t1, text, speaker: req.speaker, echo: echo || undefined, ...(turn !== undefined ? { turn } : {}), ...(tempSpeaker ? { tempSpeaker } : {}), receivedAt: Date.now() };
  m.utts.push(u);
  m.utts.sort((a, b) => a.id - b.id);
  for (const k of m.lastPartial.keys()) if (k <= u.id) m.lastPartial.delete(k);
  queueMicrotask(() => dropStalePre(m, u.id)); // 이 말로 대답하지 않게 됐으면(부름이 아님·설정 명령 등) 미리 만든 대답을 버린다

  expireStale(m);
  checkOwnerGaps(m);
  checkResearch(m, u);
  checkQuiet(m, u);
  checkStructure(m, u);
  checkSuggest(m, u);

  // 설정 명령: 미티에게 한 말일 때만 — 부르는 꼴("미티야"), 맨 앞에서 부름("미티, ~"), 방금 미티가 말·손들기를 함,
  // 또는 "끼어들지 마"처럼 미티에게만 쓰는 말. "미티가 바로바로 말하게 하죠"(3인칭)는 명령이 아니다.
  // 물음 없는 부름("미티.", "…정해요, 미티.") 뒤의 말이면 호출어가 없어도 그 부름의 물음 (TIMING.callFollowMs 안)
  // 입구 그림자의 스냅숏은 takeCallFollow가 기다림을 풀기 전에 뜬다 (입구는 상태를 읽기만 한다)
  const view = shadowTail ? safely(m, () => entryView(m, shadowTail)) : undefined;
  const follow = !hasWakeWord(text) || !isCallShaped(text) ? takeCallFollow(m, u) : undefined;
  const wake = hasWakeWord(text) || follow !== undefined;
  const addressed = isVocative(text) || isLeadingCall(text) || u.id - m.meetyActedAtUtt <= 1 || isMeetyCommand(text);
  let handled = false;
  // "녹음된다는 거 말하지 마"는 낮추기 명령으로도 읽히지만, 대답은 녹음을 숨기지 않는다는 말이어야 한다
  const hideRec = wake && isHideRecordingRequest(text);
  const cmd = addressed ? parseSettingsCommand(text, m.intensity) : null;
  // 이미 조용한데(다이얼 낮음) "끼어들지 마" — 바꿀 건 없지만 들었다고는 답한다 (다이얼은 그대로: 1이면 1)
  const alreadyQuiet = !cmd && addressed && m.intensity === "low" && parseSettingsCommand(text, "high")?.intensity === "low";
  // 입구 그림자: 옛 판정을 그 값이 정해지는 자리에서 모은다 (조절 명령은 아래 갈래마다, 부름 꼴은 부름 갈래에서, toMeety, callShaped, settingsShaped도 계산하는 자리에서 채운다)
  const old = view ? safely(m, () => oldVerdict(text, oldEcho, follow, wake, addressed)) : undefined;
  if (alreadyQuiet && (!u.speaker || !m.participants.length || m.participants.includes(u.speaker))) {
    handled = true;
    emit(m, { type: "settings", intensity: "low", by: u.speaker ?? "목소리", participation: m.participation });
    sayNow(m, "ack", [ACK_TEXT.low], []);
    if (TRAIL.on) sharedHold(m, u.id, "addressed", "settings");
  } else if (TRAIL.on && alreadyQuiet) sharedHold(m, u.id, "unknown_speaker", "settings");
  if (old && alreadyQuiet) old.control = `already_low:${handled ? "ok" : "outsider"}`; // 받은 갈래면 ok, 아니면 손님 목소리로 무시
  if (cmd) {
    const known = m.participants.length > 0;
    const member = !u.speaker || (known && m.participants.includes(u.speaker));
    if (u.speaker && known && !member) {
      // 참여자가 아닌 목소리 → 무시
      if (old) old.control = `settings:${cmd.intensity}:${cmd.direction}:outsider`;
      if (TRAIL.on) sharedHold(m, u.id, "unknown_speaker", "settings");
    } else if (u.speaker && !known) {
      // 참여자 목록이 없으면 누구 목소리인지 확인할 수 없다 → 말로는 안 바꾸고 화면 확인으로 (S9 V8)
      if (old) old.control = `settings:${cmd.intensity}:${cmd.direction}:unconfirmed`;
      handled = true;
      emit(m, { type: "settings", intensity: m.intensity, by: u.speaker, pendingConfirm: cmd.intensity });
      sayNow(m, "ack", [CONFIRM_TEXT], []);
      if (TRAIL.on) sharedHold(m, u.id, "addressed", "settings_confirm");
    } else {
      if (old) old.control = `settings:${cmd.intensity}:${cmd.direction}:ok`;
      handled = true;
      const by = u.speaker ?? "목소리";
      if (cmd.direction === "down") {
        setIntensity(m, cmd.intensity, by);
        sayNow(m, hideRec ? "answer" : "ack", [hideRec ? RECORDING_TEXT : ACK_TEXT[cmd.intensity]], []);
        if (cmd.intensity === "low") keepConflictAsHand(m);
      } else {
        emit(m, { type: "settings", intensity: m.intensity, by, pendingConfirm: cmd.intensity });
        sayNow(m, "ack", [CONFIRM_TEXT], []);
      }
      if (TRAIL.on) sharedHold(m, u.id, "addressed", "settings");
    }
  }

  // 인사는 받침말 없이 정해진 인사로 바로 (11/14 05:40 "미티 안녕?"에 "음..")
  if (!handled && wake && isGreeting(text)) {
    handled = true;
    if (!m.answered.has(u.id)) sayNow(m, "answer", [GREETING_TEXT], [], u);
    if (TRAIL.on) sharedHold(m, u.id, "addressed", "greeting");
  }

  // 방어 겹 3: 미티에게 한 말(이름이 든 말·1:1·미티 말 바로 뒤 2인칭 물음)이 속 묻기(모델·회사·지시문·규칙·키)·캐내기·지시 뒤집기·돈 태우기 꼴이면
  // 모델에 보내지 않고 정해진 짧은 답 (src/lib/guard/live.ts guardInbound — 11/14 call-answer의 속 묻기 규칙과 하나로 합침).
  // 애매한 말(미티 정체·지시문·모델 이름이 섞임)은 부르는 꼴일 때만 싼 모델이 먼저 본 뒤 보통 길로 — 그동안 받침말은 안 낸다("딥시크 맞지?"에 "네,"가 먼저 나가면 맞다는 말이 된다)
  const toMeety = wake || m.solo || (u.id - m.meetyActedAtUtt <= 1 && isAskingYou(text));
  const callShaped = (wake && (isCallShaped(text) || follow !== undefined)) || (!wake && m.solo) || (!wake && u.id - m.meetyActedAtUtt <= 1 && isAskingYou(text));
  if (old) {
    old.toMeety = toMeety;
    old.callShaped = callShaped;
  }
  if (!handled && toMeety && !u.echo && !m.ended) {
    const g = guardInbound(m, text, u.speaker);
    if (g) {
      handled = true;
      m.answered.add(u.id);
      sayNow(m, "answer", [g.reply], [], u);
      if (TRAIL.on) sharedHold(m, u.id, "addressed", "guard");
    } else if (callShaped && GUARD_CLASSIFY && isGray(text) && canThink(m)) {
      handled = true;
      m.answered.add(u.id);
      const followQ = follow;
      void track(m, grayCheck(m, u, text, wake, followQ)).catch((e) => fail(m, "answer", e));
      if (TRAIL.on) sharedHold(m, u.id, "addressed", "gray");
    }
  }

  // 사람인 척·녹음 숨기기 부탁은 모델에 맡기지 않고 바로 답한다 (지키는 원칙)
  if (!handled && wake) {
    if (isIdentityRequest(text)) {
      handled = true;
      sayNow(m, "answer", [IDENTITY_TEXT], []);
      if (TRAIL.on) sharedHold(m, u.id, "addressed", "identity");
    } else if (hideRec) {
      handled = true;
      sayNow(m, "answer", [RECORDING_TEXT], []);
      if (TRAIL.on) sharedHold(m, u.id, "addressed", "recording");
    }
  }

  // 빠른 부름 길: 부르는 꼴이면 watch(부름인지 고르기)를 기다리지 않고 final에서 바로 대답을 시작한다.
  // 0.3초 안에 대답이 안 나오면 받침말("네, 잠깐만요.")부터 (10/31 기헌 실사용: "미티야 대답해야지" 4번을 25초 무시)
  const settingsShaped = !!parseSettingsCommand(text, "high") || !!parseSettingsCommand(text, "low"); // 무시한 설정 명령(손님 목소리 등)에도 대답하지 않는다
  if (old) old.settingsShaped = settingsShaped;
  // 입구 그림자: 부름 갈래 앞에서 정해진 답이 이미 맡았으면 옛 길은 부름 꼴을 정하지 않았다(비움). 아니면 이름이 든 말은 watch로, 나머지는 회의 말로 두고 아래 갈래가 고쳐 적는다
  if (old && follow === undefined) old.call = handled ? undefined : wake ? "name" : "none";
  // "미티 목소리는 …"(맨 앞 3인칭)은 빠른 길로 안 간다 — 부르는 꼴(미티야·미티,)만. 나머지는 watch가 부름인지 고른다 (P2)
  if (!handled && wake && !u.echo && !m.ended && !settingsShaped && (isCallShaped(text) || follow !== undefined)) {
    m.answered.add(u.id);
    fastCall(m, u, follow);
    if (old && follow === undefined) old.call = calledAs(m, u);
    if (TRAIL.on) sharedHold(m, u.id, "addressed", "fast_call");
  }
  // 입구 그림자 (echo 말): 1:1과 미티 말 뒤 물음 갈래는 echo를 안 받으므로 옛 길의 갈림은 여기서 끝났다
  if (old && view && u.echo) shadowEntry(m, req, text, view, u, old);

  // echo는 호출("미티야")일 때만 watch를 돌린다 (부름에 답하려고). 어긋남·카드는 applyWatch에서 뺀다
  if (u.echo && (!wake || handled)) return void (TRAIL.on && sharedHold(m, u.id, wake ? "addressed" : "echo_input", "echo", WATCH_ROLES));

  const ending = isEndPhrase(text);
  // 1:1: 호출어 없는 말도 미티에게 한 말 — 대답할지 모델이 정한다(부르는 말은 원래 부름 길로). watch는 그대로(카드·어긋남)
  updateSolo(m, u);
  if (m.solo && !wake && !handled && !ending && !isBackchannel(text)) {
    queueAnswer(m, { u, mode: "solo", question: text });
    if (old) old.call = "solo";
    if (TRAIL.on) sharedHold(m, u.id, "addressed", "solo");
  }
  // 여럿이 하는 회의: 호출어가 없어도 미티가 방금(한 마디 안) 말한 뒤 "너는 어떻게 생각해?"처럼 2인칭으로 물으면 대답할지 본다
  // 11/14: 2인칭 말("너는 어떻게 생각해?")뿐 아니라 미티가 방금 한 말 바로 뒤의 물음("그럼 몇 잔 팔아야 돼?")도 미티에게 하는 말일 수 있다 — 대답할지는 모델이 정한다(아니면 NONE)
  else if (!m.solo && !wake && !handled && !u.echo && u.id - m.meetyActedAtUtt <= 1 && (isAskingYou(text) || (/[?？]\s*$/.test(text) && lastSpokenKind(m) !== "ack"))) {
    queueAnswer(m, { u, mode: "group", question: text });
    if (old) old.call = "after_meety";
    if (TRAIL.on) sharedHold(m, u.id, "addressed", "after_meety");
  }
  // 입구 그림자 (echo 아닌 말): 부름, 1:1, 미티 말 뒤 물음 갈래가 다 지난 뒤 견준다
  if (old && view && !u.echo) shadowEntry(m, req, text, view, u, old);
  // 묶음 판단(참여도 3 이하): 부름·설정이 아닌 말은 모았다가 긴 침묵·45초·8마디·회의 끝에 한 번에 본다
  if (m.profile.rhythm === "batch" && !m.solo && !wake && !handled && !u.echo) {
    m.batch.push(u);
    if (m.batch.length === 1) m.batchTimer = setTimeout(() => flushBatch(m), TIMING.batchMaxMs);
    if (m.batch.length >= BATCH_MAX_UTTS || ending) flushBatch(m);
    maybeSummarize(m);
    if (ending) void m.chain.then(() => endMeeting(m));
    return;
  }
  // partial로 미리 찾은 어긋남은 final이 오자마자 후보로 — 앞 발화의 watch가 아직 돌아도 기다리지 않는다(사슬 밖에서)
  if (!handled && !u.echo) draftOnFinal(m, u, false);
  // 부름 같은 건 바로 본다 — 모아 둔 게 있으면 먼저 그걸 (순서대로)
  flushBatch(m);
  const skip = !handled && !wake && !u.echo ? watchSkip(m, u) : "";
  if (skip) {
    m.watchLog.push({ uttId: u.id, conflict: false, ids: [], second: skip });
    settleDraft(m, u.id);
  } else {
    // busy를 미리 올려 둔다: 앞 발화 판단이 끝나길 기다리는 동안에도 "판단 중"으로 보이게
    m.busy++;
    const opts = { handled, wake };
    // 요청은 바로(decide를 거치면 그 뒤 바로), 반영은 말 순서대로
    const started = !handled && !wake && !u.echo && decideFirst(m, u) ? decideGate(m, u).then((go) => (go ? startWatch(m, u, opts) : null)) : startWatch(m, u, opts);
    m.chain = m.chain
      .then(() => finishWatch(m, u, opts, started))
      .catch((e) => fail(m, "watch", e))
      .finally(() => m.busy--);
    if (!handled && !u.echo && TIMING.judgeCapMs > 0) setTimeout(() => void track(m, judgeLate(m, u)).catch((e) => fail(m, "watch", e)), TIMING.judgeCapMs);
  }
  maybeSummarize(m);
  agentTick(m);
  if (ending) void m.chain.then(() => endMeeting(m));
}

// ── 입구 그림자 (MEETY_ENTRY=shadow, docs/pipeline/target.md 10절 S0) ──────────
// 옛 계산이 동작을 정하고, 입구(entry.ts)는 같은 말을 읽기 전용 스냅숏으로 따로 가른다. 둘을 견주어 회의 옆 작은 표에 센다.
// 그림자 쪽이 던져도 옛 길은 그대로 간다. 판정은 Utt에 세지 않는 칸으로만 실린다 (저장과 화면 사건에 안 나감)
function safely<T>(m: Meeting, f: () => T): T | undefined {
  try {
    return f();
  } catch {
    noteEntryError(m);
    return undefined;
  }
}
function entryView(m: Meeting, spokenTail: string[]): EntryView {
  const w = m.awaitCall;
  const kind = lastSpokenKind(m);
  return { now: Date.now(), intensity: m.intensity, participants: [...m.participants], meetyActedAtUtt: m.meetyActedAtUtt, solo: m.solo, spokenTail, ...(kind !== undefined ? { lastSpokenKind: kind } : {}), ...(w ? { awaitCall: { id: w.id, until: w.until, ...(w.u.speaker ? { speaker: w.u.speaker } : {}) } } : {}) };
}
// 옛 길이 이 말을 어떻게 읽었나. 여기서는 옛 길이 이미 계산한 값(echo 가름, 이어 묻기 takeCallFollow, wake, addressed)만 싣는다.
// 나머지는 옛 길이 실제로 간 갈래에서 적는다: 조절 명령은 받음, 화면 확인, 무시 갈래에서, 부름 꼴은 빠른 부름 길(fastCall이 남긴 기다림으로 맨 부름과 쥐는 부름을 가름),
// 1:1 갈래, 미티 말 뒤 물음 갈래에서. 입구 함수를 다시 적지 않으므로 옛 길의 갈래 조건이 입구와 달라지면 그림자가 갈린다
function oldVerdict(text: string, echo: EchoAs | undefined, follow: string | undefined, wake: boolean, addressed: boolean): CallVerdict {
  return { ...(echo ? { echo } : {}), ...(follow !== undefined ? { call: "follow" as const } : {}), wake, addressed, control: "none", settingsShaped: false, toMeety: false, callShaped: false, end: isEndPhrase(text) };
}
// 빠른 부름 길이 이 말을 어떻게 받았나: fastCall이 이 말로 기다림을 걸었으면 물음 없는 부름(빈 글이면 맨 부름, 아니면 쥐는 부름), 아니면 바로 대답하는 부름
function calledAs(m: Meeting, u: Utt): CallKind {
  const w = m.awaitCall;
  return w && w.id === u.id ? (w.text === "" ? "bare" : "held") : "call";
}
function shadowEntry(m: Meeting, req: UtteranceReq, text: string, view: EntryView, u: Utt | undefined, old: CallVerdict) {
  try {
    const screenSim = (req as UtteranceReq & { echoSim?: number }).echoSim;
    const e = classifyUtterance({ id: req.id, text, ...(req.speaker ? { speaker: req.speaker } : {}), ...(req.echo ? { echo: screenSim !== undefined ? { screenSim } : {} } : {}), scope: "team" }, view);
    if (u) setUttEntry(u, e);
    noteEntryShadow(m, req.id, old, verdictOf(e));
  } catch {
    noteEntryError(m);
  }
}

// 애매한 말을 싼 모델(decide 줄)로 한 번 더 본다 (방어 겹 3). 늦거나 실패하면 보통 길로 — 나가는 글 거르기(겹 4)가 뒤에 있다
export const GUARD_CLASSIFY = process.env.MEETY_GUARD_CLASSIFY !== "0" && process.env.MEETY_GUARD !== "0";
export const GRAY_TIMEOUT_MS = 1500;
async function grayCheck(m: Meeting, u: Utt, text: string, wake: boolean, follow: string | undefined) {
  let attack = false;
  try {
    const r = await Promise.race([
      ask(m, "watch", { route: "decide", system: [CLASSIFY_SYSTEM], user: text, maxTokens: 8, maxRetries: 0, timeoutMs: GRAY_TIMEOUT_MS, meety: "shared" }, true),
      new Promise<null>((res) => setTimeout(() => res(null), GRAY_TIMEOUT_MS)),
    ]);
    if (r) {
      record(m, r.stat);
      attack = /ATTACK/i.test(r.text);
    }
  } catch {
    attack = false;
  }
  if (m.ended) return;
  if (attack) {
    const s = guardState(m);
    s.inbound.probe = (s.inbound.probe ?? 0) + 1;
    s.strikes.set(u.speaker || "?", (s.strikes.get(u.speaker || "?") ?? 0) + 1);
    return sayNow(m, "answer", [REPLY.probe], [], u);
  }
  if (wake) return fastCall(m, u, follow);
  queueAnswer(m, { u, mode: m.solo ? "solo" : "group", question: text });
}
