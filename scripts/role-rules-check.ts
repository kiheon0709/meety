// 역할 규칙이 실제 말투에서 얼마나 켜지나 (11/10 10차, 돈 안 듦): 모델 없이 규칙 감지기만 돌린다.
//   npx tsx scripts/role-rules-check.ts [--clips ../measure-896121/tests/fixtures/mentoring-clips]
// 1) 멘토링 71분 받아쓰기(tests/live/fixtures/mentoring-stt-full.json, 화자 없음)에서 규칙마다 켜진 줄
// 2) 역할 대본(tests/live/scenarios)의 "꺼낼 때" 줄에서 그 역할 규칙이 켜지나
// 3) 측정 세션이 표시한 멘토링 구간 자리(나서야 함·나서도 됨)에 규칙이 켜지나
import fs from "node:fs";
import path from "node:path";
import { isAcceptance, isBackchannel, isDisagreement, isIdeaSeeking, isKnowledgeGap, isStall, looksLikeAnswer, overlap } from "../src/lib/live/rules";

const args = process.argv.slice(2);
const opt = (k: string, d = "") => (args.indexOf(`--${k}`) >= 0 ? args[args.indexOf(`--${k}`) + 1] : d);
type Line = { t0?: number; speaker?: string; text: string };

// 규칙 감지기 (team-roles.ts와 같은 조건, 시간·쿨다운은 뺌)
const research = (ls: Line[], i: number) => isKnowledgeGap(ls[i].text) && !(ls[i + 1] && looksLikeAnswer(ls[i + 1].text));
const suggest = (ls: Line[], i: number) => isIdeaSeeking(ls[i].text) && (!ls[i + 1] || isStall(ls[i + 1].text));
const structure = (ls: Line[], i: number) => {
  const recent = ls.slice(0, i + 1).filter((x) => !isBackchannel(x.text)).slice(-8);
  const dis = recent.filter((x) => isDisagreement(x.text));
  if (dis.length < 3 || new Set(recent.map((x) => x.speaker ?? "?")).size < 2) return false;
  return Math.max(0, ...dis.slice(1).map((x, k) => overlap(x.text, dis[k].text))) >= 0.15;
};
// 화자를 모르면 조용한 멤버·갈등 구조는 못 켜진다 (규칙이 화자를 본다)
const disagreeNoSpeaker = (ls: Line[], i: number) => {
  const recent = ls.slice(0, i + 1).filter((x) => !isBackchannel(x.text)).slice(-8);
  const dis = recent.filter((x) => isDisagreement(x.text));
  return dis.length >= 3 && Math.max(0, ...dis.slice(1).map((x, k) => overlap(x.text, dis[k].text))) >= 0.15;
};
const RULES = { research, suggest, structure } as const;

const out: string[] = ["# 역할 규칙이 실제 말투에서 켜지나 (모델 없이)", ""];

// 1) 멘토링 71분
const stt = (JSON.parse(fs.readFileSync("tests/live/fixtures/mentoring-stt-full.json", "utf8")) as { finals: { t0: number; text: string }[] }).finals.map((f) => ({ t0: f.t0, text: f.text }));
out.push(`## 1. 멘토링 71분 받아쓰기 (${stt.length}마디, 화자 없음)`, "");
const mm = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
for (const [name, fn] of [...Object.entries(RULES), ["갈등 꼴(화자 무시)", disagreeNoSpeaker]] as [string, (l: Line[], i: number) => boolean][]) {
  const hits = stt.map((_, i) => i).filter((i) => fn(stt, i));
  out.push(`- ${name}: ${hits.length}번${hits.length ? "" : ""}`);
  for (const i of hits.slice(0, 8)) out.push(`  - ${mm(stt[i].t0)} ${stt[i].text.slice(0, 70)}`);
}
out.push(`- 지식 공백 꼴만(뒤에 답이 와도): ${stt.filter((x) => isKnowledgeGap(x.text)).length}번 · 아이디어 찾는 꼴만: ${stt.filter((x) => isIdeaSeeking(x.text)).length}번 · 동의 꼴: ${stt.filter((x) => isAcceptance(x.text)).length}번`);
out.push("");

// 2) 역할 대본 꺼낼 때 줄
out.push("## 2. 역할 대본 꺼낼 때 줄", "", "| 대본 | 기대 | 그 줄 (또는 앞줄) | 규칙 |", "| --- | --- | --- | --- |");
const SC = "tests/live/scenarios";
for (const f of fs.readdirSync(SC).filter((f) => /^(OG|RC|FB|SC|QM|SG|AG)\d/.test(f)).sort()) {
  const raw = fs.readFileSync(path.join(SC, f), "utf8");
  const body = raw.split("```")[1] ?? "";
  const rows = body.split("\n").map((l) => l.trim()).filter(Boolean);
  const lines: Line[] = [];
  for (const r of rows) {
    const exp = r.match(/^\[미티 기대\]\s*(\S+)\s+(\S+)/);
    if (!exp) {
      const mt = r.match(/^([^:\[]+):\s*(.+)$/);
      if (mt) lines.push({ speaker: mt[1].trim(), text: mt[2] });
      continue;
    }
    const kind = exp[2];
    const i = lines.length - 1;
    const fn = (RULES as Partial<Record<string, (l: Line[], i: number) => boolean>>)[kind];
    const verdict = fn ? (fn(lines, i) || (kind === "suggest" && lines.slice(Math.max(0, i - 2), i + 1).some((x) => isIdeaSeeking(x.text))) ? "켜짐" : "**안 켜짐**") : kind === "quiet_member" ? "말 수 규칙(화자 필요)" : kind === "owner_gap" || kind === "feedback" ? "합의 카드(watch) 뒤 규칙" : kind === "change_card" ? "watch" : kind;
    out.push(`| ${f.replace(".md", "")} | ${exp[1]} ${kind} | ${lines[i]?.text.slice(0, 40) ?? ""} | ${verdict} |`);
  }
}
out.push("");

// 3) 측정 세션 구간 자리
const clips = opt("clips");
if (clips && fs.existsSync(clips)) {
  out.push("## 3. 멘토링 구간 자리 (측정 세션 표시, 나서야 함·나서도 됨)", "", "| 구간 | 자리 | 역할 | 규칙이 그 시각에 켜짐 | 길 |", "| --- | --- | --- | --- | --- |");
  for (const f of fs.readdirSync(clips).filter((f) => f.endsWith(".json"))) {
    const c = JSON.parse(fs.readFileSync(path.join(clips, f), "utf8")) as { name: string; start?: number; slots: { id: string; type: string; role: string; t0: number; t1: number }[] };
    const st = c.start ?? 0;
    for (const s of c.slots.filter((x) => x.type !== "hold")) {
      const win = stt.map((x, i) => ({ x, i })).filter(({ x }) => x.t0 - st >= s.t0 - 5 && x.t0 - st <= s.t1 + 5);
      const fn = (RULES as Partial<Record<string, (l: Line[], i: number) => boolean>>)[s.role];
      const hit = fn ? win.some(({ i }) => fn(stt, i)) : false;
      const way = s.role === "conflict" ? "watch(모델)" : s.role === "owner_gap" || s.role === "feedback" ? "합의 카드 뒤 규칙(카드 없으면 안 켜짐)" : s.role === "quiet_member" ? "말 수 규칙(화자 필요, 측정 판엔 화자 없음)" : fn ? "규칙" : s.role;
      out.push(`| ${c.name} | ${s.id} ${s.type} | ${s.role} | ${fn ? (hit ? "켜짐" : "**안 켜짐**") : "-"} | ${way} |`);
    }
  }
}
console.log(out.join("\n"));
if (opt("out")) fs.writeFileSync(opt("out"), out.join("\n") + "\n");
