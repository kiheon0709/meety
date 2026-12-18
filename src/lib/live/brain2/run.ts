// 회의 하나를 시간 순서로 흘려 생각층을 돌린다 (오프라인). 결과는 기록(Trace)이고, 반사층(reflex.ts)이 그 기록으로 출력을 낸다.
// 시계: 0.5초씩. 모델 지연은 실제로 걸린 시간만큼 회의 시각에 더한다 (생각 중에 들어온 말은 다음 생각 때 본다)
// 생각층을 깨우는 사건 표 (코드):
//  - 발언이 닫혔고 지난 생각에서 thinkEvery초가 지남
//  - 발언이 닫혔고 wakeSilence초 넘게 조용함
//  - 닫힌 발언에 미티 부름이 있음 (바로)
//  - 회의 끝
import { check } from "./check";
import { groupTurns, Memory, memLine, skeletonOf } from "./memory";
import { scoreOf } from "./reflex";
import { EMPTY_STATE, fixedBlock, parseThink, parseVerify, THINK_SYSTEM, userBlock, VERIFY_SYSTEM, turnLine } from "./think";
import type { CandRec, Cfg, Fin, MeetingState, MemItem, Trace, Turn } from "./types";

export type LlmOut = { text: string; cost: number; ms: number; model: string; input: number; output: number };
export type Llm = (what: "think" | "verify", system: string[], user: string) => Promise<LlmOut>;

const CALL = /미티|미띠|밋티/;
const VERIFY_KINDS = new Set(["conflict", "feedback"]);
const VERIFY_PER10 = 3; // 큰 모델 확인은 10분에 3번까지 (돈 한도)

export type MeetingIn = { id: string; title: string; kind: string; participants: string[]; real: boolean; seconds: number; fins: Fin[]; mem: MemItem[] };

export async function think(m: MeetingIn, llm: Llm, cfg: Cfg, budget?: () => boolean): Promise<Trace> {
  const fins = [...m.fins].sort((a, b) => a.t0 - b.t0);
  const mem = new Memory(m.mem);
  const fixed = fixedBlock({ title: m.title, kind: m.kind, participants: m.participants, real: m.real, skeleton: skeletonOf(m.mem), allMem: cfg.retrieval ? undefined : m.mem });
  const tr: Trace = { id: m.id, seconds: m.seconds, turns: [], calls: [], cands: [], snaps: [], badOutput: 0 };
  let state: MeetingState = EMPTY_STATE;
  let busyUntil = 0;
  let lastAsk = -1e9;
  let seen = 0; // 생각층에 넘긴 닫힌 발언 수
  let lastCallFin = -1; // 이미 본 부름 마디의 끝 시각
  const asked: string[] = [];
  const end = Math.max(m.seconds, fins.length ? fins[fins.length - 1].t1 : 0) + 2;
  for (let now = 0; now <= end; now = Math.round((now + 0.5) * 10) / 10) {
    if (now < busyUntil) continue;
    const atEnd = now + 0.5 > end;
    // 부름: 부름이 든 마디가 막 끝났으면 발언이 안 닫혔어도 지금 본다
    const callFin = cfg.callNow && fins.some((f) => f.t1 <= now && f.t1 > lastCallFin && CALL.test(f.text));
    const { closed } = groupTurns(fins, atEnd ? end + 10 : now, cfg.groupGap, cfg.maxTurn, callFin);
    if (closed.length <= seen) continue;
    const fresh = closed.slice(seen);
    const last = fins.filter((f) => f.t1 <= now).pop();
    const speaking = fins.some((f) => f.t0 <= now && now < f.t1);
    const silence = speaking || !last ? 0 : now - last.t1;
    const called = callFin || fresh.some((t) => CALL.test(t.text));
    if (callFin) lastCallFin = now;
    if (!(atEnd || called || now - lastAsk >= cfg.thinkEvery || silence >= cfg.wakeSilence)) continue;
    if (budget && !budget()) break;
    // 생각 한 번
    const recent = closed.filter((t) => t.t1 >= now - 150).slice(-16);
    const recentAll = recent.length >= 4 ? recent : closed.slice(-4);
    const query = [state.agenda, ...closed.slice(-4).map((t) => t.text)].join(" ");
    const found = cfg.retrieval ? mem.search(query, cfg.k) : undefined;
    const user = userBlock({ state, found, recent: recentAll, newFrom: fresh[0].id, asked: asked.slice(-8), now, silence });
    let r: LlmOut;
    try {
      r = await llm("think", [THINK_SYSTEM, fixed], user);
    } catch (e) {
      tr.calls.push({ what: "think", t: now, ms: 0, cost: 0, model: "?", input: 0, output: 0, ok: false });
      tr.badOutput++;
      seen = closed.length;
      lastAsk = now;
      console.warn(`[brain2] ${m.id} 생각 실패 ${now}s: ${(e as Error).message.slice(0, 120)}`);
      continue;
    }
    const tReady = now + r.ms / 1000;
    const parsed = parseThink(r.text, new Set(closed.map((t) => t.id)), state);
    tr.calls.push({ what: "think", t: now, ms: r.ms, cost: r.cost, model: r.model, input: r.input, output: r.output, ok: !!parsed });
    seen = closed.length;
    lastAsk = now;
    busyUntil = tReady;
    if (!parsed) {
      tr.badOutput++;
      continue;
    }
    state = parsed.state;
    tr.snaps.push({ t: tReady, state });
    for (const c of parsed.cands) {
      asked.push(`[${c.kind}] ${c.claim || c.text}`);
      const why = check(c, closed, mem);
      const rec: CandRec = { ...c, n: tr.cands.length + 1, tAsk: now, tReady, score: scoreOf(c), pass: { threshold: scoreOf(c) >= 0.3, dup: false, check: !why.length, checkWhy: why } };
      // 큰 모델 확인: 검사와 문턱을 넘은 어긋남, 피드백만 (10분에 VERIFY_PER10번까지)
      const verifiedRecently = tr.calls.filter((x) => x.what === "verify" && x.t > now - 600).length;
      if (cfg.verify && VERIFY_KINDS.has(c.kind) && rec.pass.check && rec.pass.threshold && verifiedRecently < VERIFY_PER10 && (!budget || budget())) {
        const ev = [
          `## 후보 말\n- 이름표: ${c.kind}\n- 주장: ${c.claim}\n- 말: ${c.text}`,
          `## 근거 기억 원문\n${c.evidence_mem.map((id) => mem.get(id)).filter((x) => !!x).map(memLine).join("\n") || "- 없음"}`,
          `## 근거 발언과 최근 발언 원문\n${closed.filter((t) => c.evidence_turns.includes(t.id) || t.t1 >= now - 60).slice(-10).map(turnLine).join("\n")}`,
        ].join("\n\n");
        try {
          const v = await llm("verify", [VERIFY_SYSTEM], ev);
          const pv = parseVerify(v.text);
          tr.calls.push({ what: "verify", t: now, ms: v.ms, cost: v.cost, model: v.model, input: v.input, output: v.output, ok: !!pv });
          // 확인자가 고쳐 쓴 말도 같은 검사를 거친다 (숫자를 바꿔 넣으면 고친 말을 버리고 처음 말을 씀)
          const text = pv?.text && !check({ ...c, text: pv.text }, closed, mem).length ? pv.text : undefined;
          rec.verify = { ok: !!pv?.ok, why: pv?.why ?? "읽기 실패", text, tReady: tReady + v.ms / 1000 };
        } catch (e) {
          rec.verify = { ok: false, why: `확인 실패: ${(e as Error).message.slice(0, 80)}`, tReady };
        }
      }
      tr.cands.push(rec);
    }
  }
  tr.turns = groupTurns(fins, end + 10, cfg.groupGap, cfg.maxTurn).closed;
  return tr;
}

export type { Turn };
