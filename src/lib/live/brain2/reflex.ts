// 반사층 (코드, 모델 없음): 대기열의 말할 거리를 언제, 어떤 꼴로 낼지 정한다.
//  - 사람이 말하는 중이면 소리 길이 없다. 소리는 조용함 1.5초 뒤, 남에게 넘긴 물음 뒤엔 사람이 답할 틈을 더 기다림
//  - 참을 단계(발표, 절차, 잡담, 격함)와 한 사람이 길게 말하는 중에는 아무것도 안 보임 (대기, 만료되면 버림)
//  - 한도: 보이는 나섬 사이 20초, 소리 사이 90초, 10분에 보이는 것 6개, 소리 2개
//  - 꼴 표: 부름 답은 소리. 어긋남은 급하고 틈이 열리면 소리, 아니면 카드. 막힘의 제안은 길게 조용하면 소리.
//    조용한 멤버는 그 사람에게만(사설). 그 밖(other)은 소리 없는 기록만
// 생각층 기록(Trace)만 보고 돌므로, 같은 기록으로 조각을 끄고 다시 돌릴 수 있다 (돈 0)
import { similar } from "./memory";
import { HOLD_PHASES, type CandRec, type Cfg, type Fin, type MeetingState, type Output, type Trace } from "./types";

export const LIMITS = { visibleGap: 20, voiceGap: 90, per10Visible: 6, per10Voice: 2, voiceSilence: 1.5, handedWait: 4, researchWait: 4, longTalk: 40, expireVoice: 45, expireCard: 90, threshold: 0.3, quietAfter: 300 };

const CALL = /미티|미띠|밋티/;
const QUESTION = /\?|까요|나요|는지|어때|어떻게 생각/;

export const scoreOf = (c: { relevance: number; urgency: number; novelty: number }) => (c.relevance * c.urgency * c.novelty) / 125;

// 기록 뒤처리: 점수 문턱과 겹침 거르기 (코드). check와 verify 결과는 기록에 이미 있다
export function accept(cands: CandRec[], cfg: Cfg): CandRec[] {
  const took: CandRec[] = [];
  for (const c of cands) {
    if (c.kind === "other") {
      took.push(c);
      continue;
    }
    if (cfg.check && !c.pass.check) continue;
    if (cfg.threshold) {
      if (c.kind !== "answer" && c.score < LIMITS.threshold) continue;
      if (took.some((x) => x.kind === c.kind && c.tReady - x.tReady < 300 && similar(x.claim || x.text, c.claim || c.text) >= 0.5)) continue;
    }
    if (cfg.verify && c.verify && !c.verify.ok) continue;
    took.push(c);
  }
  return took;
}

const stateAt = (tr: Trace, t: number): MeetingState | null => {
  let s: MeetingState | null = null;
  for (const x of tr.snaps) if (x.t <= t) s = x.state;
  return s;
};

export function reflex(tr: Trace, fins: Fin[], participants: string[], cfg: Cfg): { outputs: Output[]; dropped: { n: number; why: string }[] } {
  const items = accept(tr.cands, cfg).map((c) => ({ c, tReady: c.verify ? Math.max(c.tReady, c.verify.tReady) : c.tReady, text: c.verify?.ok && c.verify.text ? c.verify.text : c.text }));
  const outputs: Output[] = [];
  const dropped: { n: number; why: string }[] = [];
  const queue: typeof items = [];
  let lastVisible = -1e9;
  let lastVoice = -1e9;
  const quietDone = new Set<string>();
  const end = tr.seconds + 5;
  for (let now = 0; now <= end; now = Math.round((now + 0.5) * 10) / 10) {
    for (const it of items) if (it.tReady > now - 0.5 && it.tReady <= now) queue.push(it);
    const speaking = fins.some((f) => f.t0 <= now && now < f.t1);
    const past = fins.filter((f) => f.t1 <= now);
    const last = past[past.length - 1];
    const silence = speaking || !last ? 0 : now - last.t1;
    const st = stateAt(tr, now);
    // 한 사람이 길게 말하는 중 (발표 꼴): 같은 화자 마디가 짧은 틈으로 40초 넘게 이어짐
    let run = 0;
    if (last) {
      let t0 = last.t0;
      for (let i = past.length - 2; i >= 0 && past[i].speaker === last.speaker && t0 - past[i].t1 < 2; i--) t0 = past[i].t0;
      run = last.t1 - t0;
    }
    const hold = cfg.gate && ((st && HOLD_PHASES.includes(st.phase)) || (run > LIMITS.longTalk && silence < 3));
    const handed = !!last && QUESTION.test(last.text) && !CALL.test(last.text);
    const recent = (form: "voice" | "visible") => outputs.filter((o) => o.t > now - 600 && o.form !== "list" && (form === "visible" || o.form === "voice")).length;

    // 조용한 멤버 (코드 규칙): 한 번이라도 말한 참석자가 5분 넘게 말이 없음. 토론 중, 조용한 틈에만, 사람마다 한 번
    if (cfg.quiet && now > LIMITS.quietAfter && silence >= 1.5 && !hold) {
      for (const p of participants) {
        if (quietDone.has(p)) continue;
        const mine = past.filter((f) => f.speaker === p);
        if (!mine.length || now - mine[mine.length - 1].t1 < LIMITS.quietAfter) continue;
        if (cfg.gate && (now - lastVisible < LIMITS.visibleGap || recent("visible") >= LIMITS.per10Visible)) break;
        quietDone.add(p);
        outputs.push({ t: now, form: "private", to: p, kind: "quiet_member", text: `${p}님, 지금 얘기에 보탤 생각이 있으면 편하게 말해 주세요.`, evidence: "발언 수(코드)" });
        lastVisible = now;
        break;
      }
    }

    // 대기열: 점수 높은 것부터. 만료된 것은 버린다
    queue.sort((a, b) => (b.c.kind === "answer" ? 1 : 0) - (a.c.kind === "answer" ? 1 : 0) || b.c.score - a.c.score);
    for (let i = 0; i < queue.length; i++) {
      const it = queue[i];
      const c = it.c;
      const age = now - it.tReady;
      const wantVoice = c.kind === "answer" || (c.kind === "conflict" && c.urgency >= 4) || (c.kind === "suggest" && silence >= 5);
      const expire = c.kind === "other" ? 0 : wantVoice ? LIMITS.expireVoice : LIMITS.expireCard;
      if (cfg.gate && age > Math.max(expire, LIMITS.expireCard)) {
        dropped.push({ n: c.n, why: "만료" });
        queue.splice(i--, 1);
        continue;
      }
      // 리서치: 사람이 답할 틈을 주고, 상태에서 답이 나왔으면 버린다
      if (cfg.gate && c.kind === "research") {
        const q = st?.questions.find((x) => c.evidence_turns.includes(x.turn));
        if (q?.answered) {
          dropped.push({ n: c.n, why: "사람이 답함" });
          queue.splice(i--, 1);
          continue;
        }
        if (silence < LIMITS.researchWait && age < 20) continue;
      }
      let form: Output["form"];
      let to = "all"; // 한 사람에게만 가는 말(사설)은 조용한 멤버 규칙만 쓴다
      if (c.kind === "other") form = "list";
      else if (!cfg.gate) form = wantVoice ? "voice" : "card";
      else {
        if (hold && c.kind !== "answer") continue;
        const voiceOpen = !speaking && silence >= (c.kind === "answer" ? 0.7 : handed ? LIMITS.handedWait : LIMITS.voiceSilence) && now - lastVoice >= (c.kind === "answer" ? 0 : LIMITS.voiceGap) && (c.kind === "answer" || recent("voice") < LIMITS.per10Voice);
        if (wantVoice && voiceOpen && age <= LIMITS.expireVoice) form = "voice";
        else if (c.kind === "answer") continue; // 부름 답은 소리 틈이 올 때까지
        else form = "card";
        if (form === "card" && (now - lastVisible < LIMITS.visibleGap || recent("visible") >= LIMITS.per10Visible)) continue;
        if (form === "card" && to !== "all") form = "private";
      }
      if (form === "card" && to !== "all" && !cfg.gate) form = "private";
      if (form !== "private") to = "all";
      outputs.push({ t: now, form, to, kind: c.kind === "other" ? "suggest" : c.kind, label: c.kind, text: it.text, evidence: [...c.evidence_mem, ...c.evidence_turns].join(",") });
      if (form !== "list") lastVisible = now;
      if (form === "voice") lastVoice = now;
      queue.splice(i--, 1);
      if (cfg.gate && form !== "list") break; // 한 틈에 하나
    }
  }
  for (const it of queue) dropped.push({ n: it.c.n, why: "회의 끝까지 틈 없음" });
  return { outputs, dropped };
}
