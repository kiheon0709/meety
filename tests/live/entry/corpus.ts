// 입구 그림자 시험의 말 묶음. 대본 목록(tests/live/manifest.json)의 개발용 대본 전부를 읽기만 한다.
import fs from "node:fs";
import type { Intensity, MeetingMode, RoleKind } from "../../../src/lib/live/contract";
import { parseScenario, SLOT_ROLES } from "../../../src/lib/live/scenario";

export type CorpusLine = { speaker?: string; text: string; t0?: number; t1?: number };
export type CorpusItem = { id: string; group: "scenario"; role?: string; participants: string[]; intensity: Intensity; mode?: MeetingMode; roles?: Partial<Record<RoleKind, boolean>>; lines: CorpusLine[] };

const who = (s: string | undefined) => (s && s !== "?" ? s : undefined);
type Final = { text: string; speaker?: string; t0?: number; t1?: number };

function finalsOf(file: string): Final[] {
  if (file.endsWith(".jsonl")) {
    return fs
      .readFileSync(file, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { type: string; text?: string; t0?: number; t1?: number })
      .filter((e) => e.type === "final" && "t1" in e)
      .map((e) => ({ text: e.text ?? "", t0: e.t0, t1: e.t1 }));
  }
  return (JSON.parse(fs.readFileSync(file, "utf8")) as { finals: Final[] }).finals;
}

export function scenarioCorpus(): CorpusItem[] {
  const manifest = JSON.parse(fs.readFileSync("tests/live/manifest.json", "utf8")) as { scenarios: Record<string, { file: string; split: string; role?: string }> };
  const seen = new Set<string>();
  const out: CorpusItem[] = [];
  for (const [key, ref] of Object.entries(manifest.scenarios)) {
    if (ref.split !== "dev" || seen.has(ref.file)) continue;
    seen.add(ref.file);
    const raw = ref.file;
    if (raw.endsWith(".json") || raw.endsWith(".jsonl")) {
      const finals = finalsOf(raw);
      const participants = ["기헌", "준영", "태은", "지호"];
      out.push({ id: key, group: "scenario", ...(ref.role ? { role: ref.role } : {}), participants, intensity: "mid", lines: finals.map((f) => ({ speaker: who(f.speaker), text: f.text, t0: f.t0, t1: f.t1 })) });
      continue;
    }
    const md = fs.readFileSync(raw, "utf8");
    const sc = parseScenario(md);
    out.push({
      id: key,
      group: "scenario",
      ...(ref.role ? { role: ref.role } : {}),
      participants: sc.participants,
      intensity: sc.intensity,
      ...(sc.mode ? { mode: sc.mode } : {}),
      ...(sc.roles ? { roles: Object.fromEntries(SLOT_ROLES.map((k) => [k, sc.roles!.includes(k)])) as Partial<Record<RoleKind, boolean>> } : {}),
      lines: sc.lines.map((l) => ({ speaker: who(l.speaker), text: l.text })),
    });
  }
  return out;
}
