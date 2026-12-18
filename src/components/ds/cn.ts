// 클래스 이름 잇기. 거짓 값은 뺀다.
export function cn(...parts: (string | false | null | undefined)[]) {
  return parts.filter(Boolean).join(" ");
}
