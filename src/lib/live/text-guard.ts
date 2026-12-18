// 글 길(Discord @Meety 물음, Discord에 올리는 두뇌 이벤트가 아닌 글)의 방어 이음매. 여기 한 곳에만 모은다.
// 들어올 때: 방어 겹 3(src/lib/guard/live.ts guardInbound — 부름 수 상한, 속 묻기·캐내기·지시 뒤집기·돈 태우기, 되풀이 잠금)
// 나갈 때: 방어 겹 4(guardText — 지시문 조각·미티 모델 이름·키·내부 주소). 설계: docs/architecture/guard-2026-11-14.md
import { guardInbound, guardText, RATE, RATE_TEXT } from "../guard/live";

// 한 사람이 이 시간 안에 이만큼 넘게 부르면 잠깐 쉰다 (글 길에만 건다 — 소리 길은 세지 않는다)
export const TEXT_RATE = RATE;
export const RATE_REPLY = RATE_TEXT;

// 미티에게 온 글 하나. 걸리면 정해진 답, 아니면 null(보통 길로)
export function textInbound(m: { id: string; spaceId: string }, text: string, speaker?: string): { reply: string; kind: string } | null {
  const v = guardInbound(m, text, speaker, { rate: true });
  return v ? { reply: v.reply, kind: v.kind } : null;
}

// 두뇌 이벤트가 아닌 글을 내보내기 직전 (글 물음 대답, 회의 정리 글)
export function textOutbound(text: string, where: { meetingId?: string; teamId?: string; via: string }): string {
  return guardText(text, where);
}
