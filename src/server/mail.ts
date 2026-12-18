// 메일 보내기 어댑터 하나. 비밀번호 재설정, 초대 메일이 쓴다.
//   MEETY_MAIL_PROVIDER=resend + RESEND_API_KEY + MEETY_MAIL_FROM  → Resend API로 보낸다
//   없으면 log(가짜): 보내지 않고 받는 사람을 가린 한 줄 로그만 남긴다. 개발이면 메모리 우편함(mailOutbox)에도 쌓는다(시험용)
// 다른 회사(SES 등)를 붙일 때는 Sender 하나를 더하고 provider 이름만 늘린다.
import { log } from "./log";

export interface MailMessage {
  to: string;
  subject: string;
  text: string; // 보통 글. 링크는 글에 그대로
  kind: "password_reset" | "invite";
}

type Sender = (m: MailMessage) => Promise<void>;

export function mailProvider(): "resend" | "log" {
  return process.env.MEETY_MAIL_PROVIDER === "resend" && process.env.RESEND_API_KEY && process.env.MEETY_MAIL_FROM ? "resend" : "log";
}

const resend: Sender = async (m) => {
  // 밖으로 나가는 곳 (tests/security/static.test.ts 목록과 attacks.ts A7_FLOWS에 적혀 있다)
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: `Bearer ${process.env.RESEND_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({ from: process.env.MEETY_MAIL_FROM, to: [m.to], subject: m.subject, text: m.text }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!r.ok) throw new Error(`메일 서버가 ${r.status}로 답함`);
};

// 개발과 시험에서만 쌓는다 (운영의 가짜 판은 로그만)
declare global {
  var __meetyOutbox: MailMessage[] | undefined;
}
export function mailOutbox(): MailMessage[] {
  return (globalThis.__meetyOutbox ??= []);
}

const fake: Sender = async (m) => {
  log("info", "메일 (보내지 않음: 메일 공급자 없음)", { kind: m.kind, to: m.to, subject: m.subject });
  if (process.env.NODE_ENV !== "production") mailOutbox().push(m);
};

// 시험에서 진짜 공급자 대신 끼운다
let override: Sender | null = null;
export function setMailSenderForTest(s: Sender | null) {
  override = s;
}

export async function sendMail(m: MailMessage): Promise<void> {
  const send = override ?? (mailProvider() === "resend" ? resend : fake);
  await send(m);
}
