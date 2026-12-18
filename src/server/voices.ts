// 목소리 지문 저장소. 음성 서버는 상태를 갖지 않고, 실시간 작업자(4번)가 여기서 읽고 쓴다.
// 동의 없이는 저장하지 않는다: saveVoicePrint는 consentAt이 있어야 하고 표의 consent_at도 not null이다.
import { and, eq } from "drizzle-orm";
import type { VoiceStatus } from "./api-contract";
import { getDb, schema } from "./db";
import { HttpError } from "./http";

export interface VoicePrintInput {
  teamId: string;
  memberId: string;
  name: string;
  model: string;
  embedding: Buffer; // Float32 배열 바이트 등. 꼴은 음성 서버가 정한다
  seconds?: number | null;
  consentAt: Date; // 화면에서 동의를 받은 시각
}

export async function saveVoicePrint(v: VoicePrintInput): Promise<void> {
  if (!(v.consentAt instanceof Date) || Number.isNaN(v.consentAt.getTime())) throw new HttpError("validation", "목소리 지문은 동의를 받아야 저장할 수 있어요");
  if (!v.embedding?.length) throw new HttpError("validation", "지문이 비어 있어요");
  const db = getDb();
  // 멤버가 그 팀 것인지 (다른 팀 멤버 자리에 지문을 못 넣게)
  const [m] = await db
    .select({ id: schema.members.id })
    .from(schema.members)
    .where(and(eq(schema.members.id, v.memberId), eq(schema.members.teamId, v.teamId)));
  if (!m) throw new HttpError("not_found", "멤버를 찾지 못했어요");
  const row = { teamId: v.teamId, memberId: v.memberId, name: v.name, model: v.model, embedding: v.embedding, seconds: v.seconds ?? null, consentAt: v.consentAt, createdAt: new Date() };
  await db
    .insert(schema.voicePrints)
    .values(row)
    .onConflictDoUpdate({ target: [schema.voicePrints.teamId, schema.voicePrints.memberId], set: { name: row.name, model: row.model, embedding: row.embedding, seconds: row.seconds, consentAt: row.consentAt, createdAt: row.createdAt } });
}

// 회의 시작 때 작업자가 음성 서버에 실어 보낼 그 팀 지문
export async function loadVoicePrints(teamId: string): Promise<{ memberId: string; name: string; model: string; embedding: Buffer }[]> {
  return getDb()
    .select({ memberId: schema.voicePrints.memberId, name: schema.voicePrints.name, model: schema.voicePrints.model, embedding: schema.voicePrints.embedding })
    .from(schema.voicePrints)
    .where(eq(schema.voicePrints.teamId, teamId));
}

export async function deleteVoicePrint(teamId: string, memberId: string): Promise<boolean> {
  const r = await getDb()
    .delete(schema.voicePrints)
    .where(and(eq(schema.voicePrints.teamId, teamId), eq(schema.voicePrints.memberId, memberId)))
    .returning({ m: schema.voicePrints.memberId });
  return r.length > 0;
}

export const NO_VOICE: VoiceStatus = { enrolled: false, enrolledAt: null, seconds: null, consentAt: null, model: null };

export async function voiceStatuses(teamId: string): Promise<Map<string, VoiceStatus>> {
  const rows = await getDb()
    .select({ memberId: schema.voicePrints.memberId, createdAt: schema.voicePrints.createdAt, seconds: schema.voicePrints.seconds, consentAt: schema.voicePrints.consentAt, model: schema.voicePrints.model })
    .from(schema.voicePrints)
    .where(eq(schema.voicePrints.teamId, teamId));
  return new Map(rows.map((r) => [r.memberId, { enrolled: true, enrolledAt: r.createdAt.toISOString(), seconds: r.seconds, consentAt: r.consentAt.toISOString(), model: r.model }]));
}

// 음성 서버에 지문을 잊으라고 알린다 (진행 중 회의가 메모리에 쥔 것). 지문은 Postgres에만 오래 남고,
// 음성 서버는 회의 시작 때 받아 그 연결 동안만 쥔다. 약속: POST {음성 서버}/internal/forget, 머리 x-voice-token,
// 몸통 {teamId, memberId, name}. 음성 서버 쪽(4번)이 아직 이 길이 없으면 404를 받고 로그만 남긴다.
export async function forgetVoice(p: { teamId: string; memberId: string; name: string }): Promise<"sent" | "off" | "missing"> {
  const { voiceHttpBase } = await import("./health");
  const base = voiceHttpBase();
  if (!base) return "off";
  const r = await fetch(`${base}/internal/forget`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-voice-token": process.env.VOICE_INTERNAL_TOKEN ?? "" },
    body: JSON.stringify(p),
    signal: AbortSignal.timeout(3000),
  });
  if (r.status === 404) return "missing";
  if (!r.ok) throw new Error(`음성 서버가 ${r.status}로 답함`);
  return "sent";
}

// 팀이 고른 미티 목소리 (설정 → 미티). 없으면 undefined (음성 서버 기본 SONIOX_TTS_VOICE)
export async function teamTtsVoice(teamId: string): Promise<string | undefined> {
  const [t] = await getDb().select({ v: schema.teams.ttsVoice }).from(schema.teams).where(eq(schema.teams.id, teamId));
  return t?.v ?? undefined;
}
