// 날짜와 숫자 표기. 시각은 서울 기준.
const TZ = "Asia/Seoul";
const WD = ["일", "월", "화", "수", "목", "금", "토"];

function parts(iso: string) {
  const d = new Date(iso);
  const f = new Intl.DateTimeFormat("ko-KR", { timeZone: TZ, year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit", hourCycle: "h23", weekday: "short" });
  const p = Object.fromEntries(f.formatToParts(d).map((x) => [x.type, x.value]));
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day), h: Number(p.hour), min: p.minute, wd: p.weekday };
}

// 11월 12일 (목)
export function dateLabel(iso: string) {
  const p = parts(iso);
  return `${p.m}월 ${p.d}일 (${p.wd})`;
}
// 오전 10:00
export function timeLabel(iso: string) {
  const p = parts(iso);
  const am = p.h < 12;
  const h = p.h % 12 === 0 ? 12 : p.h % 12;
  return `${am ? "오전" : "오후"} ${h}:${p.min}`;
}
// 11월 12일 (목) 오전 10:00
export const dateTimeLabel = (iso: string) => `${dateLabel(iso)} ${timeLabel(iso)}`;
// 11. 12. 같은 짧은 날짜 (목록 왼쪽)
export function shortDate(iso: string) {
  const p = parts(iso);
  return { month: `${p.m}월`, day: String(p.d), wd: p.wd };
}
// YYYY-MM-DD 기한 → 11월 14일
export function dueLabel(due: string) {
  const [, m, d] = due.split("-").map(Number);
  return `${m}월 ${d}일`;
}
// 서버가 소수 분(0.816)을 줄 수 있어 분 단위로 반올림한다. 1분이 안 되면 "1분 미만"
export const minutesLabel = (raw: number) => {
  if (raw > 0 && raw < 1) return "1분 미만";
  const min = Math.round(raw);
  return min >= 60 ? `${Math.floor(min / 60)}시간${min % 60 ? ` ${min % 60}분` : ""}` : `${min}분`;
};
export const usd = (n: number) => `$${n.toFixed(2)}`;
export { WD };

// 받침이 있으면 "이에요", 없으면 "예요" (지호예요, 태은이에요). 한글이 아니면 "이에요"
export function itsMe(name: string): string {
  const c = name.trim().slice(-1).charCodeAt(0);
  const hangul = c >= 0xac00 && c <= 0xd7a3;
  return `${name}${hangul && (c - 0xac00) % 28 === 0 ? "예요" : "이에요"}`;
}

// 말한 사람 이름. 목소리를 등록하지 않아 모르면 두뇌가 "?"나 빈 값을 준다 → "누군가" (회의 중 화면과 같은 말)
export const speakerName = (s: string | null | undefined) => (!s || s.trim() === "" || s.trim() === "?" ? "누군가" : s);

// 두뇌가 쓴 글의 줄표와 가운뎃점을 화면 말투로 (화면 글 규칙). "10/10 회의 — 입구는" → "10/10 회의: 입구는"
export const plain = (t: string) => t.replace(/\s*[—–]\s*/g, ": ").replace(/\s*·\s*/g, ", ");

// 받침에 맞는 조사 ("화자 1을", "화자 2를", "준영은"). 끝이 숫자면 읽는 소리로 (1 일, 2 이, …)
const DIGIT_BATCHIM = [true, true, false, true, false, false, true, true, true, false]; // 영 일 이 삼 사 오 육 칠 팔 구
export function josa(word: string, pair: "은/는" | "을/를" | "이/가" | "으로/로"): string {
  const ch = word.at(-1) ?? "";
  const code = ch.charCodeAt(0);
  const hangul = code >= 0xac00 && code <= 0xd7a3;
  const batchim = /\d/.test(ch) ? DIGIT_BATCHIM[Number(ch)] : hangul && (code - 0xac00) % 28 !== 0;
  const [a, b] = pair.split("/");
  // "로": 받침 ㄹ(1 일, 7 칠, 8 팔)이면 "로"
  const rieul = /\d/.test(ch) ? "178".includes(ch) : hangul && (code - 0xac00) % 28 === 8;
  return word + (pair === "으로/로" ? (batchim && !rieul ? a : b) : batchim ? a : b);
}
