// bench.ts 기록(marks)을 말(speak)마다 홉으로 나누기. bench.ts와 bench-summary.ts가 같이 쓴다
export type Mark = { at: number; kind: string; data?: unknown };

// 사람 말이 실제로 멎은 때 = 음성 서버 t1 − 164ms. t1은 silero 말 끝에 앞뒤 여유 0.1초가 붙고, silero가 조용함을 알아채는 데
// 2프레임(64ms)이 든다. 음성 서버 지연 기록(server.py lat_final)과 실제 부름 시험셋(real_wake_cut.py humanEnd)이 같은 셈을 쓴다.
// 11/10까지 bench는 t1을 말 끝으로 써서 E가 이만큼 작게 나왔다 (docs/plan/latency-500-2026-11-13.md)
export const HUMAN_END_LAG_MS = 164;
// 사람 말 끝(t1)에서 다음 말 시작(t0)까지 이보다 짧으면 같은 사람이 말을 이은 쉼으로 본다 (끼어듦 세기)
export const CUT_GAP_S = 2.0;
// speech_end → final이 이보다 늦으면 Soniox가 멎은 말로 본다 (보통 130ms 안팎, 멎으면 수 초)
export const STALL_MS = 1500;

// 말(speak)마다 홉을 나눈다. 소리가 실제로 난 말만 (줄에서 밀려 자막·손든 카드로 간 말은 뺀다)
//   A 말끝→지휘 final: 폰이 말 끝 소리를 보낸 때(녹음 시작 + t1)부터 지휘가 final을 받기까지
//   SE 말끝→지휘 speech_end: 말 끝 판단 (A 안에 든다)
//   B final→지휘 speak: 두뇌 (옛 경로는 폰→두뇌 POST와 SSE 왕복 포함)
//   C 기다림: speak부터 첫 문장 목소리 요청까지 (사람 말이 멎기를, 앞 말이 끝나기를)
//   D 목소리 요청→폰 첫 소리: 음성 서버 첫 조각이 폰에 닿기까지 (지휘의 "사람 말이 멎고 조용하면" 기다림도 여기 든다: 소리는 먼저 부탁해 둔다)
//   E 말끝→폰 첫 소리
//   Eh 사람 말 끝(t1 − 164ms)→폰 첫 소리. 11/13부터 이 값을 목표(500ms)에 견준다
export function analyze(ms: Mark[]) {
  const at = (k: string) => ms.filter((x) => x.kind === k);
  const audioStartAt = at("audio_start")[0]?.at ?? 0;
  return at("cond_speak").flatMap((sp) => {
    const d = sp.data as { actionId: string; kind: string; text: string; first?: string };
    const fs1 = at("cond_first_sound").find((x) => (x.data as { actionId: string }).actionId === d.actionId);
    if (!fs1) return [];
    const phoneFirst = [...at("phone_first_audio")].reverse().find((x) => x.at <= fs1.at);
    const req = at("cond_tts_ready").find((x) => x.at >= sp.at && (x.data as { text: string }).text === (d.first ?? d.text));
    const reqAt = req ? req.at - (req.data as { ms: number }).ms : undefined;
    // 이 말이 대꾸한 사람 말: speak 앞의 마지막 speech_end (받침말 미리는 final보다 먼저 나서 "앞의 마지막 final"로 잡으면 앞 말에 붙는다).
    // 11/10 기록처럼 speech_end가 없으면 앞의 마지막 final
    const se = [...at("cond_speech_end")].reverse().find((x) => x.at <= sp.at);
    const seId = se ? (se.data as { id: number }).id : undefined;
    const fin = seId !== undefined ? at("cond_final").find((f) => (f.data as { id: number }).id === seId) : [...at("cond_final")].reverse().find((f) => f.at <= sp.at);
    const fd = (fin?.data ?? se?.data) as { id: number; t1: number } | undefined;
    const endSent = fd ? audioStartAt + fd.t1 * 1000 : undefined;
    const r = (x: number | undefined) => (x === undefined ? null : Math.round(x));
    const E = endSent !== undefined && phoneFirst ? phoneFirst.at - endSent : undefined;
    return [
      {
        actionId: d.actionId,
        kind: d.kind,
        text: d.text.slice(0, 40),
        finalId: fd?.id ?? null,
        A: r(endSent !== undefined && fin ? fin.at - endSent : undefined),
        SE: r(endSent !== undefined && se ? se.at - endSent : undefined),
        B: r(fin ? sp.at - fin.at : undefined), // 받침말 미리는 음수 (final보다 먼저)
        early: !!fin && sp.at < fin.at,
        // 바깥 서비스 탓 (firstHeard의 stall과 같은 셈) 또는 모델 실패로 낸 사과 말
        stall: !fin || (se ? fin.at - se.at >= STALL_MS : false) || !(at("phone_final").find((x) => (x.data as { id: number }).id === fd?.id)?.data as { text?: string } | undefined)?.text,
        noAnswer: /대답을 못 만들었/.test(d.text),
        C: r(reqAt !== undefined ? reqAt - sp.at : undefined),
        D: r(reqAt !== undefined && phoneFirst ? phoneFirst.at - reqAt : undefined),
        E: r(E),
        Eh: r(E === undefined ? undefined : E + HUMAN_END_LAG_MS),
      },
    ];
  });
}

// 사람 말(final)마다 미티의 첫 소리: 그 말에 대한 받침말·대답(speak)과 생각 소리(backchannel) 중 폰에 먼저 닿은 것.
// "사람 말이 끝난 때부터 폰에서 미티 첫 소리가 나기까지"를 사람이 듣는 대로 잰다. 대답이 없는 말은 뺀다
export function firstHeard(ms: Mark[]) {
  const at = (k: string) => ms.filter((x) => x.kind === k);
  const audioStartAt = at("audio_start")[0]?.at ?? 0;
  // 사람 말마다: 그 speech_end부터 다음 speech_end 앞까지 (받침말 미리가 final보다 먼저 나도 잡히게). speech_end가 없는 옛 기록은 final로
  const ends = at("cond_speech_end").length ? at("cond_speech_end") : at("cond_final");
  const finals = ends.filter((f) => (f.data as { t1?: number }).t1 !== undefined);
  const rows = analyze(ms);
  const phone = at("phone_first_audio");
  return finals.flatMap((f, i) => {
    const fd = f.data as { id: number; t1: number };
    const next = finals[i + 1]?.at ?? Infinity;
    const endSent = audioStartAt + fd.t1 * 1000;
    const cands: { kind: string; at: number }[] = [];
    for (const r of rows.filter((x) => x.finalId === fd.id && x.E !== null)) cands.push({ kind: r.kind, at: endSent + (r.E as number) });
    for (const b of at("cond_backchannel").filter((x) => x.at >= f.at && x.at < next)) {
      const p = phone.find((x) => x.at >= b.at);
      if (p) cands.push({ kind: "think", at: p.at });
    }
    if (!cands.length) return [];
    const first = cands.sort((a, b) => a.at - b.at)[0];
    // 말 사이 끼어듦: 미티 첫 소리가 난 뒤에 사람이 CUT_GAP_S 안에 다음 말을 이었다 (사람 말이 안 끝난 쉼에 말을 건 것).
    // 녹음을 다시 흘리는 시험이라 사람은 미티 소리에 반응하지 않는다 — 녹음 속 다음 말 시작(t0)으로 본다
    const nxt = finals[i + 1]?.data as { t0?: number } | undefined;
    const nextT0 = nxt?.t0 ?? (at("cond_speech_end").find((x) => (x.data as { id: number }).id === fd.id + 1)?.data as { t0?: number } | undefined)?.t0;
    const heardAudio = (first.at - audioStartAt) / 1000;
    const cut = nextT0 !== undefined && nextT0 - fd.t1 < CUT_GAP_S && heardAudio < nextT0 + 0.3;
    // 바깥 서비스 탓인 말: Soniox 확정이 STALL_MS 넘게 늦었거나 빈 final (리눅스 음성 서버는 whisper 예비가 없어 글 없이 간다)
    const fin = at("cond_final").find((x) => (x.data as { id: number }).id === fd.id);
    const text = (at("phone_final").find((x) => (x.data as { id: number }).id === fd.id)?.data as { text?: string } | undefined)?.text;
    const stall = (fin ? fin.at - f.at >= STALL_MS : true) || !text;
    return [{ finalId: fd.id, kind: first.kind, E: Math.round(first.at - endSent), Eh: Math.round(first.at - endSent + HUMAN_END_LAG_MS), cut, stall }];
  });
}

// 사람 말마다 대답 내용(answer)의 첫 소리 (11/14 주 숫자). 받침말만 빨리 나오고 내용이 늦으면 사람은 느리다고 느낀다.
// 두뇌 몫을 나눈다 (진짜 모델일 때 bench가 lead_req/lead_first를 찍는다):
//   toReq  final → 대답 첫 구 호출 시작 (두뇌가 맥락을 모으는 시간, 줄 서기)
//   model  호출 시작 → 첫 구 글 (모델)
//   toSpeak 첫 구 글 → speak
//   tts    목소리 요청 → 폰 첫 조각 (D)
//   gap    받침말 첫 소리 뒤 대답 첫 소리까지 (그 사이 받침말 소리가 끝나면 조용하다)
export function answerFirst(ms: Mark[]) {
  const at = (k: string) => ms.filter((x) => x.kind === k);
  const rows = analyze(ms);
  const fins = new Map(at("cond_final").map((f) => [(f.data as { id: number }).id, f.at]));
  const reqs = at("lead_req");
  const firsts = at("lead_first");
  const speaks = at("cond_speak");
  const out: { finalId: number; Eh: number; D: number | null; toReq?: number; model?: number; toSpeak?: number; gap?: number; stall: boolean }[] = [];
  const seen = new Set<number>();
  for (const r of rows) {
    if (r.kind !== "answer" || r.finalId === null || r.Eh === null || seen.has(r.finalId)) continue;
    seen.add(r.finalId);
    const fAt = fins.get(r.finalId);
    const sp = speaks.find((x) => (x.data as { actionId: string }).actionId === r.actionId);
    const req = fAt !== undefined ? reqs.find((x) => x.at >= fAt - 400 && (!sp || x.at <= sp.at)) : undefined; // 미리 시작은 final 조금 앞일 수 있다
    const first = req ? firsts.find((x) => x.at >= req.at && (x.data as { q: string }).q === (req.data as { q: string }).q) : undefined;
    const ack = rows.find((x) => x.kind === "ack" && x.finalId === r.finalId && x.Eh !== null);
    out.push({
      finalId: r.finalId,
      Eh: r.Eh,
      D: r.D,
      toReq: req && fAt !== undefined ? req.at - fAt : undefined,
      model: req && first ? first.at - req.at : undefined,
      toSpeak: first && sp ? sp.at - first.at : undefined,
      gap: ack ? r.Eh - (ack.Eh as number) : undefined,
      stall: r.stall,
    });
  }
  return out;
}
