// 미티가 낸 말마다 "사람 말 끝 → 첫 소리"를 층별로 나눈다.
// 입력은 시험 클라이언트 기록(trace: 받은 것·보낸 것과 그때 시각). 시각은 모두 회의 시작 기준 ms(클라이언트 시계, 같은 맥이라 서버와 같음).
// 폰 지연(oneWayMs)을 넣었으면 서버 쪽 시각은 받은 때 - oneWayMs, 서버에 닿은 때는 보낸 때 + oneWayMs로 되돌린다(넣은 값이라 정확).
//
// 층 (모두 사람 말 끝 = 0 기준 ms)
//   speechEnd   음성 서버가 speech_end를 냄 (VAD 침묵 + Smart Turn 판정. 서버는 판정 뒤에 speech_end를 낸다 — 둘은 한 사건)
//   final       음성 서버가 final을 냄 (Soniox 확정)
//   brainIn     두뇌가 그 말을 받음 (화면이 /utterance를 보낸 때 + oneWayMs)
//   firstToken  모델 첫 토큰 (그 말 뒤 처음 시작한 speak 호출: latency 이벤트의 ms·firstTokenMs로 되짚음)
//   brainOut    두뇌가 첫 문장을 speak로 냄
//   speakIn     화면이 speak를 받음
//   ttsIn       음성 서버가 /tts/stream 요청을 받음
//   firstSound  화면에 첫 소리 조각이 와서 재생 시작 (playPcm이 currentTime+20ms에 건다)
export type Rec = { at: number; kind: string; data?: unknown };
type Final = { type: "final"; id: number; t0: number; t1: number; text: string; speaker?: string; echo?: boolean; turn?: number };
type Speak = { type: "speak"; actionId: string; kind: string; text: string; sentences: string[] };
type Latency = { type: "latency"; role: string; ms: number; firstTokenMs?: number };

export type LayerRow = {
  actionId: string;
  kind: string; // answer | ack | conflict | suggest …
  trigger: string;
  finalId: number;
  turnP: number | null;
  humanEnd: number; // 클라이언트 시계 ms (나머지는 이 값 기준 상대 ms)
  speechEnd: number | null;
  final: number | null;
  brainIn: number | null;
  firstToken: number | null;
  brainOut: number | null;
  speakIn: number | null;
  ttsIn: number | null;
  firstSound: number | null;
  sentence: string;
};

export const LAYERS: { key: keyof LayerRow; from: keyof LayerRow | "humanEnd0"; label: string }[] = [
  { key: "speechEnd", from: "humanEnd0", label: "말 끝 → speech_end (VAD+Smart Turn)" },
  { key: "final", from: "speechEnd", label: "speech_end → final (Soniox 확정)" },
  { key: "brainIn", from: "final", label: "final → 두뇌 받음 (화면 중계)" },
  { key: "firstToken", from: "brainIn", label: "두뇌 받음 → 모델 첫 토큰" },
  { key: "brainOut", from: "firstToken", label: "첫 토큰 → 첫 문장 speak" },
  { key: "speakIn", from: "brainOut", label: "speak → 화면 받음" },
  { key: "ttsIn", from: "speakIn", label: "화면 받음 → 목소리 요청 도착" },
  { key: "firstSound", from: "ttsIn", label: "목소리 요청 → 첫 조각 재생" },
];

// humanEndOf: 그 final을 낳은 사람 말이 실제로 끝난 때(클라이언트 시계 ms). 모르면 undefined → speech_end t1으로 어림
// audioWall(t, at): 음성 서버 오디오 시계 t초 → 그 소리를 보낸 벽시계. at은 그 이벤트를 받은 때(다시 붙으면 서버 시계가 0부터라 연결을 가른다)
export function layerRows(log: Rec[], o: { oneWayMs?: number; humanEndOf?: (f: Final, at: number) => number | undefined; audioWall: (t: number, at: number) => number }): LayerRow[] {
  const d = o.oneWayMs ?? 0;
  const voice = log.filter((l) => l.kind === "voice") as { at: number; data: { type: string; id?: number; t1?: number } }[];
  const finals = voice.filter((v) => v.data.type === "final" && (v.data as Final).text.trim() && !(v.data as Final).echo) as { at: number; data: Final }[];
  // speech_end: 같은 id로 final보다 앞에 온 마지막 것 (다시 붙으면 id가 1부터 다시라 겹친다)
  const ends = voice.filter((v) => v.data.type === "speech_end");
  const speechEndOf = (f: { at: number; data: Final }) => [...ends].reverse().find((e) => e.data.id === f.data.id && e.at <= f.at);
  const agent = log.filter((l) => l.kind === "agent") as { at: number; data: { type: string } }[];
  const posts = log.filter((l) => l.kind === "post" && (l.data as { path: string }).path === "utterance") as { at: number; data: { body: { id: number; text: string } } }[];
  const lat = agent.filter((a) => a.data.type === "latency").map((a) => {
    const l = a.data as Latency;
    const end = a.at - d;
    return { role: l.role, start: end - l.ms, first: l.firstTokenMs != null ? end - l.ms + l.firstTokenMs : null, end };
  });
  const ttsReady = log.filter((l) => l.kind === "tts_ready") as { at: number; data: { text: string; ms: number } }[];
  const firsts = log.filter((l) => l.kind === "first_sound") as { at: number; data: { actionId: string } }[];
  const seen = new Set<string>(); // 한 사람 말에 같은 종류는 첫 speak만 (대답이 문장마다 나뉘어 온다)
  const rows: LayerRow[] = [];
  for (const a of agent) {
    if (a.data.type !== "speak") continue;
    const s = a.data as Speak;
    const trig = [...finals].reverse().find((f) => f.at <= a.at);
    if (!trig) continue;
    const key = `${trig.at}:${s.kind}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const se = speechEndOf(trig);
    const sEnd = se?.at;
    // 사람 말 끝: 알려 준 값, 없으면 VAD 끝 t1에서 앞뒤 여유(0.1초)와 silero가 알아채는 늦음(2프레임)을 뺀 때 — 음성 서버 지연 기록과 같은 셈
    const t1 = se?.data.t1 ?? trig.data.t1;
    const humanEnd = o.humanEndOf?.(trig.data, trig.at) ?? o.audioWall(t1 - 0.1 - (2 * 512) / 16000, trig.at);
    // 다시 붙으면 id가 1부터 다시라 글자와 시각도 본다
    const post = posts.find((p) => p.data.body.id === trig.data.id && p.data.body.text === trig.data.text && p.at >= trig.at);
    const brainIn = post ? post.at + d : null;
    const brainOut = a.at - d;
    // 그 말을 받은 뒤 시작해 첫 문장 전에 첫 토큰이 나온 speak 호출 (빠른 첫 문장이면 Haiku 호출)
    const call = brainIn == null ? undefined : lat.filter((l) => l.role === "speak" && l.start >= brainIn - 5 && l.first != null && l.first <= brainOut + 5).sort((x, y) => x.start - y.start)[0];
    const tts = ttsReady.find((t) => t.at >= a.at && t.data.text === s.sentences[0]);
    const first = firsts.find((f) => f.data.actionId === s.actionId);
    const rel = (x: number | null | undefined) => (x == null || Number.isNaN(x) ? null : Math.round(x - humanEnd));
    rows.push({
      actionId: s.actionId,
      kind: s.kind,
      trigger: trig.data.text,
      finalId: trig.data.id,
      turnP: trig.data.turn ?? null,
      humanEnd,
      speechEnd: rel(sEnd != null ? sEnd - d : null),
      final: rel(trig.at - d),
      brainIn: rel(brainIn),
      firstToken: rel(call?.first ?? null),
      brainOut: rel(brainOut),
      speakIn: rel(a.at),
      ttsIn: rel(tts ? tts.at - tts.data.ms + d : null),
      firstSound: rel(first?.at ?? null),
      sentence: s.sentences[0] ?? s.text,
    });
  }
  return rows;
}

// 백분위: 이웃 두 값 사이를 선형으로 (numpy 기본과 같음). 중앙값 = pct(xs, 0.5) — 짝수 개면 가운데 둘의 평균
export const pct = (xs: number[], p: number) => {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const x = (s.length - 1) * p;
  const k = Math.floor(x);
  return k + 1 < s.length ? s[k] + (s[k + 1] - s[k]) * (x - k) : s[k];
};
const med = (xs: number[]) => pct(xs, 0.5);

// 층별 중앙값·p90 (구간 = 그 층 - 앞 층. 앞 층 값이 없으면 그 앞에서)
export function layerSummary(rows: LayerRow[]) {
  return LAYERS.map((L) => {
    const xs: number[] = [];
    for (const r of rows) {
      const v = r[L.key] as number | null;
      if (v == null) continue;
      let prev: number | null = 0;
      if (L.from !== "humanEnd0") {
        // 앞 층이 비었으면 더 앞 층으로
        const i = LAYERS.findIndex((x) => x.key === L.key);
        prev = null;
        for (let j = i - 1; j >= 0 && prev == null; j--) prev = r[LAYERS[j].key] as number | null;
        prev ??= 0;
      }
      xs.push(v - prev);
    }
    return { label: L.label, n: xs.length, p50: med(xs), p90: pct(xs, 0.9) };
  });
}

const f0 = (n: number | null) => (n == null || Number.isNaN(n) ? "–" : String(Math.round(n)));

export function layerMarkdown(rows: LayerRow[], title: string): string {
  const groups: [string, LayerRow[]][] = [
    ["부름 대답 (answer)", rows.filter((r) => r.kind === "answer")],
    ["받침말·짧은 대답 (ack)", rows.filter((r) => r.kind === "ack")],
    ["스스로 꺼낸 말", rows.filter((r) => r.kind !== "answer" && r.kind !== "ack")],
  ];
  const out = [`## ${title}`, ""];
  for (const [name, rs] of groups) {
    if (!rs.length) continue;
    const total = rs.map((r) => r.firstSound).filter((x): x is number => x != null);
    out.push(`### ${name} — ${rs.length}번, 말 끝→첫 소리 중앙값 ${f0(med(total))}ms · p90 ${f0(pct(total, 0.9))}ms`, "");
    out.push("| 구간 | 수 | 중앙값 ms | p90 ms |", "| --- | --- | --- | --- |");
    for (const s of layerSummary(rs)) out.push(`| ${s.label} | ${s.n} | ${f0(s.p50)} | ${f0(s.p90)} |`);
    out.push("");
  }
  out.push("### 말마다 (사람 말 끝 = 0, 누적 ms)", "");
  out.push("| 종류 | 계기 | turn p | speech_end | final | 두뇌 받음 | 첫 토큰 | 첫 문장 | 화면 받음 | 목소리 요청 | **첫 소리** |", "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const r of rows)
    out.push(`| ${r.kind} | ${r.trigger.slice(0, 22).replace(/\|/g, "/")} | ${r.turnP ?? "–"} | ${f0(r.speechEnd)} | ${f0(r.final)} | ${f0(r.brainIn)} | ${f0(r.firstToken)} | ${f0(r.brainOut)} | ${f0(r.speakIn)} | ${f0(r.ttsIn)} | **${f0(r.firstSound)}** |`);
  out.push("");
  return out.join("\n");
}
