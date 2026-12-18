// 판단 호출 수 다시 세기 (11/10 9차): 실제 측정 판의 마디 흐름(final 시각·글 + 앱 로그의 partial 순서)을 두뇌에 다시 흘리고
// 모델은 가짜로 돌려 watch·decide가 마디마다 몇 번 불리는지 센다. 돈은 decide 답을 처음 한 번 받을 때만 든다(캐시에 남김).
//   npx tsx scripts/calls-replay.ts --e2e <mentoring-…json> --seq <partial 순서 txt> --db <스페이스 DB 복사본> --space sp_… \
//     [--decide-cache <json>] [--live-decide] [--speed 3] [--watch-ms 1000] [--out <md>]
// --seq: 앱 로그에서 그 회의의 /api/live/<id>/<무엇> 줄만 뽑은 낱말 목록 (partial·utterance 순서로 마디마다 partial 수를 안다)
// partial 글은 기록에 없어서 final 글의 앞부분으로 만든다: 말 시작부터 글자가 고르게 나오고, 안정 글자는 0.8초 늦게 따라온다고 본다.
// partial은 라우트처럼 onPreAnswer와 onPartial을 둘 다 부른다(사람이 말하는 중인지 = lastPartial).
// 진짜 partial은 받아쓰기가 고쳐 쓰는 일이 있어 앞부분이 이보다 덜 맞는다 — 다시 쓰기(partialAsFinal) 수는 조금 후하게 나온다
import "./env";
import fs from "node:fs";
import path from "node:path";
import type { z } from "zod";

const args = process.argv.slice(2);
const opt = (name: string, def = "") => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};
const flag = (name: string) => args.includes(`--${name}`);

type Final = { at: number; id: number; t0: number; t1: number; text: string; turn?: number };
type Ev = { at: number; run: () => void };

async function main() {
  const dbSrc = opt("db");
  const dbCopy = path.join(path.dirname(path.resolve(dbSrc)), `calls-replay-${process.pid}.db`); // 복사본 옆에 한 번 더 복사 (원본 DB는 안 건드림)
  for (const ext of ["", "-wal", "-shm"]) if (fs.existsSync(dbSrc + ext)) fs.copyFileSync(dbSrc + ext, dbCopy + ext);
  process.env.GALPI_DB_PATH = dbCopy;
  process.env.LIVE_AUTO_PROCESS = "0";
  const { setLlm, direct, roughTokens: roughTokensOf } = await import("../src/lib/live/llm");
  const mt = await import("../src/lib/live/meeting");
  const { WATCH_SYSTEM, STATE_SYSTEM, PLAN_SYSTEM, TEMPLATE_SYSTEM, ANSWER_SYSTEM } = await import("../src/lib/live/prompts");
  const { DECIDE_SYSTEM } = await import("../src/lib/ai/decide");
  const speed = Number(opt("speed", "3"));
  const watchMs = Number(opt("watch-ms", "1000"));
  const T = mt.TIMING as unknown as Record<string, number>;
  for (const k of ["judgeCapMs", "decideMs", "lateWatchMs"]) T[k] = T[k] / speed;

  // ── decide 답 캐시 (이번 발화·바로 앞 글 → 낱말) ──
  const cachePath = opt("decide-cache");
  const cache: Record<string, { word: string; ms: number }> = cachePath && fs.existsSync(cachePath) ? JSON.parse(fs.readFileSync(cachePath, "utf8")) : {};
  let liveCost = 0;
  let misses = 0;
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms / speed));
  const calls: { kind: string; uttId: number; at: number }[] = [];
  const t0 = Date.now();
  const stat = (role: string, cost = 0) => ({ role, model: "fake", ms: 1, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost });
  const uttOf = (user: string) => Number(user.match(/## 이번 발화[^\n]*\n\[?#?(\d+)/)?.[1] ?? -1);
  const planOut: { at: number; text: string; sys: number }[] = [];
  const watchTok = { input: 0, cacheRead: 0 };
  const watchHits: string[] = [];
  const rules = opt("conflict").split(",").filter(Boolean).map((x) => ({ word: x.split("=")[0], id: x.split("=")[1] }));
  const none = JSON.stringify({ conflict: { found: false, node_ids: [], fact_ids: [], said: "", against: "" }, agreement: { found: false, title: "", from: null, to: "", utt_ids: [] }, call: { addressed: false, want: "none", question: "" }, resolved: [] });
  setLlm((async (role: string, input: { system: string[]; user: string; schema?: z.ZodType; onText?: (s: string) => void }) => {
    const s0 = input.system[0];
    if (s0 === DECIDE_SYSTEM) {
      let hit = cache[input.user];
      if (!hit && flag("live-decide") && liveCost < 0.01) {
        const r = await direct("watch", { ...(input as object), system: input.system, user: input.user, route: "decide", maxTokens: 8, allowTruncated: true, timeoutMs: 2000, maxRetries: 0 } as never);
        liveCost += r.stat.cost;
        hit = cache[input.user] = { word: r.text.trim(), ms: r.stat.firstTokenMs ?? r.stat.ms };
      }
      if (!hit) misses++;
      calls.push({ kind: "decide", uttId: -1, at: Date.now() - t0 });
      await sleep(hit?.ms ?? 400);
      const word = hit?.word ?? "watch";
      return { text: word, out: word, stat: stat(role, 0.00003) };
    }
    // --real-watch: watch만 실제 모델 (캐시 비율·자료 근거 어긋남을 본다)
    if (s0 === WATCH_SYSTEM && flag("real-watch")) {
      calls.push({ kind: input.user.includes("아직 말하는 중") ? "watch_partial" : "watch_final", uttId: uttOf(input.user), at: Date.now() - t0 });
      const r = await direct("watch", input as never);
      liveCost += r.stat.cost;
      watchTok.input += r.stat.input;
      watchTok.cacheRead += r.stat.cacheRead;
      const o = r.out as { conflict?: { found: boolean; fact_ids: string[]; node_ids: string[]; said: string }; agreement?: { found: boolean; title: string } };
      if (o?.conflict?.found || o?.agreement?.found) watchHits.push(`${((Date.now() - t0) / 1000).toFixed(0)}초 #${uttOf(input.user)} ${o.conflict?.found ? `어긋남 ${[...o.conflict.node_ids, ...o.conflict.fact_ids].join(",")} "${o.conflict.said.slice(0, 40)}"` : ""}${o.agreement?.found ? ` 합의 "${o.agreement.title}"` : ""}`);
      input.onText?.(r.text);
      return r;
    }
    if (s0 === WATCH_SYSTEM) {
      const partial = input.user.includes("아직 말하는 중");
      const late = !partial && !input.user.includes("## 낸 카드");
      calls.push({ kind: partial ? "watch_partial" : late ? "watch_late" : "watch_final", uttId: uttOf(input.user), at: Date.now() - t0 });
      await sleep(watchMs);
      // --conflict "디스코드로=n31,붙여넣기만=n50": 이번 발화에 그 말이 있으면 그 근거와 어긋난다고 본다 (시나리오 A 어긋남 시각 재기)
      const said = input.user.split(/## 이번 발화[^\n]*\n/)[1] ?? "";
      const hit = rules.find((r) => said.includes(r.word));
      const text = hit ? JSON.stringify({ ...JSON.parse(none), conflict: { found: true, node_ids: [hit.id], fact_ids: [], said: hit.word, against: hit.id } }) : none;
      input.onText?.(text);
      return { text, out: JSON.parse(text), stat: stat(role, 0.0009) };
    }
    calls.push({ kind: s0 === STATE_SYSTEM ? "state" : s0 === PLAN_SYSTEM ? "plan" : s0 === TEMPLATE_SYSTEM ? "template" : role, uttId: -1, at: Date.now() - t0 });
    await sleep(500);
    if (s0 === STATE_SYSTEM) {
      const t = JSON.stringify({ topic: "", decided: [], open: [], todos: [] });
      return { text: t, out: input.schema ? input.schema.parse(JSON.parse(t)) : t, stat: stat(role) };
    }
    // --plan-say "IDEA|제안 한 줄": 먼저 꺼내기 판단이 늘 이 말을 꺼내자고 한다 (언제 어떤 꼴로 나서는지만 본다)
    // --real-plan: 먼저 꺼내기 판단만 실제 모델로 (자료를 보고 무엇을 고르는지 본다)
    // 먼저 꺼내기가 LOOKUP을 고르면 찾아보기(ANSWER_SYSTEM)도 실제 모델로
    if (s0 === ANSWER_SYSTEM && (flag("real-plan") || flag("real-answer"))) {
      const r = await direct("speak", input as never);
      liveCost += r.stat.cost;
      planOut.push({ at: Date.now() - t0, text: `(찾아보기) ${r.text.replace(/\n+/g, " / ").slice(0, 200)}`, sys: input.system.length });
      return r;
    }
    if (s0 === PLAN_SYSTEM && flag("real-plan")) {
      const r = await direct("speak", input as never);
      liveCost += r.stat.cost;
      planOut.push({ at: Date.now() - t0, text: r.text.replace(/\n+/g, " / ").slice(0, 200), sys: input.system.length });
      return r;
    }
    if (s0 === PLAN_SYSTEM && opt("plan-say")) {
      // 꺼낼 말은 최근 발화 마지막 줄로 만든다 (같은 말이면 "이미 꺼낸 것"으로 막힌다)
      const last = (input.user.split("## 최근 발화\n")[1] ?? "").split("\n\n")[0].trim().split("\n").at(-1) ?? "";
      const t = `${opt("plan-say")}\n${last.replace(/^#\d+ [^:]*: /, "").slice(0, 40)}, 이걸 정해 봐요.\n근거:`;
      return { text: t, out: t, stat: stat(role) };
    }
    if (input.schema) throw new Error("가짜 모델이 모르는 형식");
    return { text: "NONE", out: "NONE", stat: stat(role) };
  }) as never);

  // ── 흐름 만들기 ──
  type Post = { at: number; kind: string; data: { path?: string; body?: Record<string, unknown> } };
  const e2e = JSON.parse(fs.readFileSync(opt("e2e"), "utf8")) as { finals?: Final[]; log?: Post[] };
  const scenarioA = !e2e.finals;
  const m = scenarioA
    ? mt.startMeeting({ spaceId: opt("space"), title: "회의 4 — 대회 준비 (E2E)", participants: ["기헌", "준영", "태은", "지호"], intensity: "high", mode: "decision", participation: 5, host: "기헌", agenda: [{ title: "시연 영상 구성", expected: ["장면 순서 확정"] }, { title: "디스코드 연동 범위", expected: ["이번에 만들 범위 결정"] }, { title: "리허설", expected: ["날짜", "담당자"] }], ...(opt("docs") === "all" ? { docIds: (await import("../src/lib/live/docs")).docsForSpace(opt("space")).map((d) => d.id) } : {}) } as never)
    : mt.startMeeting({ spaceId: opt("space"), title: "멘토링", participants: ["재훈", "기헌", "태은", "지호"], intensity: "mid", mode: "decision", agenda: [{ title: "멘토링", expected: [] }], ...(opt("docs") === "all" ? { docIds: (await import("../src/lib/live/docs")).docsForSpace(opt("space")).map((d) => d.id) } : {}) } as never);
  const evs: Ev[] = [];
  const finalAt = new Map<number, number>(); // 말 id → final을 넘긴 때 (흐름 시각)
  let finals: Final[] = [];
  let nPartial: number[] = [];
  if (scenarioA) {
    // 화면이 두뇌로 넘긴 것(post)을 그 시각 그대로 다시 넘긴다 (partial 글·안정 글자 수도 기록 그대로)
    for (const x of e2e.log!.filter((x) => x.kind === "post")) {
      const b = x.data.body ?? {};
      const p = x.data.path;
      if (p === "speech") evs.push({ at: x.at, run: () => mt.onSpeechStart(m) });
      else if (p === "partial") evs.push({ at: x.at, run: () => (mt.onPreAnswer(m, b.id as number, b.text as string, (b.stable as number) ?? 0), void mt.onPartial(m, b.id as number, b.text as string, (b.stable as number) ?? 0).catch(() => {})) });
      else if (p === "gap") evs.push({ at: x.at, run: () => mt.onGap(m, b.after_id as number, b.ms as number) });
      else if (p === "utterance") {
        finals.push({ at: x.at, id: b.id as number, t0: b.t0 as number, t1: b.t1 as number, text: b.text as string });
        finalAt.set(b.id as number, x.at);
        evs.push({ at: x.at, run: () => mt.onUtterance(m, b as never) });
      }
    }
    nPartial = finals.map((f) => e2e.log!.filter((x) => x.kind === "post" && x.data.path === "partial" && x.data.body?.id === f.id).length);
  } else {
  finals = e2e.finals!.filter((f) => f.text.trim());
  const seq = flag("no-partials") ? e2e.finals!.filter((f) => f.text.trim()).map(() => "utterance") : fs.readFileSync(opt("seq"), "utf8").split(/\s+/).filter(Boolean);
  let n = 0;
  for (const x of seq) {
    if (x === "partial") n++;
    else if (x === "utterance") {
      nPartial.push(n);
      n = 0;
    }
  }
  if (nPartial.length !== finals.length) throw new Error(`마디 수가 다름: 로그 ${nPartial.length}, final ${finals.length}`);
  const LAG = 800; // 안정 글자가 따라오는 늦음
  finals.forEach((f, k) => {
    finalAt.set(f.id, f.at);
    const dur = Math.max(300, (f.t1 - f.t0) * 1000);
    const end = f.at - 300; // 말 끝 (말끝 판정 몇백 ms 뒤 final)
    const start = end - dur;
    const chars = [...f.text];
    const shown = (t: number) => chars.slice(0, Math.max(0, Math.min(chars.length, Math.round(((t - start) / dur) * chars.length)))).join("");
    evs.push({ at: start, run: () => mt.onSpeechStart(m) });
    const np = nPartial[k];
    if (np) {
      // 안정 10자가 되는 때부터 1.5초마다, 다 못 들어가면 final 앞까지 고르게
      const first = Math.min(end, start + LAG + (10 / chars.length) * dur);
      const step = np > 1 ? Math.min(1500, Math.max(50, (end - first) / (np - 1))) : 0;
      for (let j = 0; j < np; j++) {
        const at = Math.min(f.at - 20, first + j * step);
        evs.push({ at, run: () => (mt.onPreAnswer(m, f.id, shown(at), [...shown(at - LAG)].length), void mt.onPartial(m, f.id, shown(at), [...shown(at - LAG)].length).catch(() => {})) });
      }
    }
    evs.push({ at: f.at, run: () => mt.onUtterance(m, { id: f.id, t0: f.t0, t1: f.t1, text: f.text, ...(f.turn !== undefined ? { turn: f.turn } : {}) } as never) });
    const next = finals[k + 1];
    const silence = next ? next.at - (next.t1 - next.t0) * 1000 - 300 - f.at : 3000;
    if (silence >= 1500) evs.push({ at: f.at + 1500, run: () => mt.onGap(m, f.id, 1500) });
  });
  }
  // 어긋남을 처음 알아챈 때 (draft·queued·prepare·hand_raise·speak 중 먼저 온 것), final 기준
  const seen: { uttId: number; type: string; at: number }[] = [];
  const base0 = { at: 0 };
  const sugg: { type: string; at: number; text: string }[] = [];
  mt.subscribe(m, (e) => {
    const k = (e as { kind?: string }).kind;
    if (e.type === "think") sugg.push({ type: "think", at: (Date.now() - base0.at) * speed, text: String((e as { text?: string }).text ?? "") });
    if (k && k !== "conflict" && k !== "answer" && k !== "ack" && ["speak", "hand_raise", "queued", "private"].includes(e.type)) sugg.push({ type: `${e.type}:${k}`, at: (Date.now() - base0.at) * speed, text: String((e as { preview?: string }).preview ?? (e as { sentences?: string[] }).sentences?.join(" ") ?? "") });
    if (e.type === "show") sugg.push({ type: `show:${(e as { canvas: { kind: string; title?: string } }).canvas.kind}`, at: (Date.now() - base0.at) * speed, text: String((e as { canvas: { title?: string; lines?: string[] } }).canvas.lines?.join(" ") ?? (e as { canvas: { title?: string } }).canvas.title ?? "") });
    if (k !== "conflict" || !["draft", "queued", "prepare", "hand_raise", "speak"].includes(e.type)) return;
    if (e.type === "draft" && (e as { state?: string }).state !== "thinking") return;
    const c = m.cands.find((x) => x.actionId === (e as { actionId?: string }).actionId);
    const uttId = (e as { uttId?: number }).uttId ?? c?.uttId ?? (/^draft-\d+$/.test(String((e as { actionId?: string }).actionId)) ? Number(String((e as { actionId?: string }).actionId).slice(6)) : (m.utts.at(-1)?.id ?? -1));
    seen.push({ uttId, type: e.type, at: (Date.now() - base0.at) * speed });
  });
  evs.sort((a, b) => a.at - b.at);
  const base = Date.now();
  base0.at = base;
  for (const e of evs) {
    const wait = base + e.at / speed - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    e.run();
  }
  await new Promise((r) => setTimeout(r, 3000 / speed));
  while (m.busy > 0) await new Promise((r) => setTimeout(r, 20));
  const decideLog = m.decideLog;
  const watchLog = m.watchLog;
  const partialLog = m.partialLog;
  await mt.endMeeting(m).catch(() => {});
  if (cachePath) fs.writeFileSync(cachePath, JSON.stringify(cache, null, 1));

  // ── 세기 ──
  const count = (k: string) => calls.filter((c) => c.kind === k).length;
  const W = count("watch_partial") + count("watch_final") + count("watch_late");
  const D = count("decide");
  const U = finals.length;
  const dec = (p: boolean) => {
    const out: Record<string, number> = {};
    for (const x of decideLog.filter((x) => !!x.partial === p)) out[`${x.decision}/${x.by}`] = (out[`${x.decision}/${x.by}`] ?? 0) + 1;
    return Object.entries(out).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(", ");
  };
  const reasons: Record<string, number> = {};
  for (const x of partialLog) reasons[x.reason] = (reasons[x.reason] ?? 0) + 1;
  const skips: Record<string, number> = {};
  for (const x of watchLog) skips[x.second ?? (x.via ? `via ${x.via}` : "watch")] = (skips[x.second ?? (x.via ? `via ${x.via}` : "watch")] ?? 0) + 1;
  const flags = Object.entries(process.env).filter(([k]) => k.startsWith("MEETY_") || k.startsWith("LIVE_PARTIAL")).map(([k, v]) => `${k}=${v}`).join(" ") || "(기본)";
  const lines = [
    `# 판단 호출 다시 세기 — ${path.basename(opt("e2e"))}`,
    "",
    `- 설정: ${flags} · 빠르기 ${speed}배 · 가짜 watch ${watchMs}ms · decide 캐시 ${Object.keys(cache).length}개 (이번에 없던 것 ${misses}개는 watch로 침, 진짜로 받은 값 $${liveCost.toFixed(4)})`,
    `- 마디 ${U}, partial ${nPartial.reduce((a, b) => a + b, 0)}`,
    `- **watch ${W} + decide ${D} = ${W + D} → 마디당 ${((W + D) / U).toFixed(2)}** (watch ${(W / U).toFixed(2)}, decide ${(D / U).toFixed(2)})`,
    `- watch 나눔: partial 미리 판단 ${count("watch_partial")} / final ${count("watch_final")} / 늦은 다시 보기(judgeLate) ${count("watch_late")}`,
    `- decide 나눔: partial ${decideLog.filter((x) => x.partial).length} (${dec(true)}) / final ${decideLog.filter((x) => !x.partial).length} (${dec(false)})  ※ by rule은 모델을 안 부름`,
    `- final 판단 기록: ${Object.entries(skips).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(", ")}`,
    `- partial 기록: ${Object.entries(reasons).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(", ")}`,
    `- 그 밖: ${["state", "plan", "template", "summarize", "speak", "verify"].map((k) => `${k} ${count(k)}`).join(", ")}`,
  ];
  if (rules.length) {
    lines.push("", "| 말 | 처음 알아챔 (final 기준 ms) | 이어진 것 |", "| --- | --- | --- |");
    for (const f of finals.filter((f) => rules.some((r) => f.text.includes(r.word)))) {
      const mine = seen.filter((x) => x.uttId === f.id).sort((a, b) => a.at - b.at);
      lines.push(`| ${f.id} ${f.text.slice(0, 24)} | ${mine.length ? Math.round(mine[0].at - finalAt.get(f.id)!) : "없음"} | ${mine.map((x) => `${x.type} ${Math.round(x.at - finalAt.get(f.id)!)}`).join(", ")} |`);
    }
  }
  if (opt("plan-say") || flag("real-watch")) {
    // 사람이 말하는 중(말 시작 ~ final)에 나왔는지: 말 시작은 final 시각 − 말 길이 − 0.3초로 어림
    const talking = (at: number) => finals.some((f) => at > f.at - (f.t1 - f.t0) * 1000 - 300 && at < f.at);
    const plans = calls.filter((c) => c.kind === "plan").length;
    lines.push("", `먼저 꺼내기: 판단 ${plans}번 · 꺼냄 ${sugg.length}번 (${["speak", "hand_raise", "queued", "private", "show", "think"].map((t) => `${t} ${sugg.filter((x) => x.type.split(":")[0] === t).length}`).join(", ")}) · 그중 사람이 말하는 중 ${sugg.filter((x) => talking(x.at)).length}번`);
    for (const x of sugg) lines.push(`- ${(x.at / 1000).toFixed(1)}초 ${x.type}${talking(x.at) ? " (말하는 중)" : ""}: ${x.text.slice(0, 40)}`);
    const notes: Record<string, number> = {};
    for (const p of m.planLog) notes[`${p.trigger.replace(/\d+마디 지남/, "N마디 지남").replace(/\d초 조용함/, "N초 조용함")} → ${p.note ?? p.tag}`] = (notes[`${p.trigger.replace(/\d+마디 지남/, "N마디 지남").replace(/\d초 조용함/, "N초 조용함")} → ${p.note ?? p.tag}`] ?? 0) + 1;
    for (const [k, v] of Object.entries(notes)) lines.push(`  - ${k}: ${v}`);
  }
  if (flag("real-watch")) {
    lines.push("", `## watch 실제 모델: 입력(stat.input) ${watchTok.input} 토큰, 캐시 읽기 ${watchTok.cacheRead} — 캐시 몫 ${((watchTok.cacheRead / Math.max(1, watchTok.input)) * 100).toFixed(0)}%(input 대비) / ${((watchTok.cacheRead / Math.max(1, watchTok.input + watchTok.cacheRead)) * 100).toFixed(0)}%(input+캐시 대비), 쓴 돈 $${liveCost.toFixed(4)} · 고정 칸 약 ${roughTokensOf(m.ctx.text)} 토큰 · 자료 ${m.ctx.facts.size}개 (검색 방식 ${m.ctx.searchFacts ? "예" : "아니오"})`);
    for (const h of watchHits) lines.push(`- ${h}`);
    for (const r of m.roleLog) lines.push(`- 역할 후보 #${r.uttId} ${r.kind} [${(r.ids ?? []).join(",")}] "${r.text.slice(0, 40)}" → ${r.note}`);
    const ev = [...new Set(seen.map((x) => `${x.uttId}:${x.type}`))];
    lines.push(`- 어긋남 이벤트: ${ev.join(", ") || "없음"}`);
  }
  {
    const gated = m.planLog.filter((p) => p.tag === "GATE").length;
    const asked = calls.filter((c) => c.kind === "plan").length;
    lines.push("", `## 먼저 꺼내기 판단 ${asked}번 (싼 결정 ${(mt.TIMING as unknown as { planGate: string }).planGate}: 새 거리 없음 ${gated}번)`);
    for (const p of m.planLog) lines.push(`- #${p.uttId} (${((finalAt.get(p.uttId) ?? 0) / 1000).toFixed(0)}초) ${p.trigger.slice(0, 30)} → ${p.tag}${p.note ? ` · ${p.note}` : ""}${p.text ? ` · ${p.text.slice(0, 40)}` : ""}`);
  }
  if (planOut.length) {
    lines.push("", `## 먼저 꺼내기 판단 (실제 모델, 자료 ${m.ctx.facts.size}개, 검색 방식 ${m.ctx.searchFacts ? "예" : "아니오"})`);
    for (const p of planOut) lines.push(`- ${(p.at / 1000).toFixed(0)}초 (system ${p.sys}칸): ${p.text}`);
  }
  if (flag("per-utt")) for (const f of finals) lines.push(`- #${f.id} p${nPartial[finals.indexOf(f)]} ${calls.filter((c) => c.uttId === f.id).map((c) => c.kind.replace("watch_", "w:")).join(" ")} ${decideLog.filter((x) => x.uttId === f.id).map((x) => `d:${x.decision}${x.partial ? "(p)" : ""}`).join(" ")} | ${f.text.slice(0, 30)}`);
  console.log(lines.join("\n"));
  if (opt("out")) fs.writeFileSync(opt("out"), lines.join("\n") + "\n");
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
