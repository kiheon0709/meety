// Discord 서버(길드)와 미티 팀 잇기.
//   연결 코드: 팀 번호와 만료를 RT_TICKET_SECRET으로 서명한 짧은 글. 미티 웹(Next)과 작업자가 같은 비밀을 가져 저장소 없이 확인한다.
//   만드는 곳: 웹 설정 → 연동과 자료 → 디스코드 음성 채널 (팀장), 또는 npx tsx services/discord/link-code.ts <팀 번호>
//   넣는 곳: Discord에서 /미티 연결 <코드> (서버 관리 권한이 있는 사람만)
//   이은 결과: Postgres면 connections 표(전부 지우기가 같이 지운다), 아니면 파일 하나 (DISCORD_LINKS_FILE, 기본 data/discord-links.json)
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const b64 = (b: Buffer | string) => Buffer.from(b).toString("base64url");
const mac = (body: string, secret: string) => b64(crypto.createHmac("sha256", `discord-link:${secret}`).update(body).digest()).slice(0, 22);

// 꼴: base64url({t, e}).서명22자. 기본 30분 동안 쓸 수 있다
export function makeLinkCode(teamId: string, secret: string, ttlMs = 30 * 60_000, now = Date.now()): string {
  if (!secret) throw new Error("RT_TICKET_SECRET이 없어요");
  const body = b64(JSON.stringify({ t: teamId, e: now + ttlMs }));
  return `${body}.${mac(body, secret)}`;
}

// 맞으면 팀 번호, 아니면 null
export function readLinkCode(code: string, secret: string, now = Date.now()): string | null {
  // 화면에서 "/미티 연결 <코드>" 줄을 통째로 붙여 넣어도 마지막 낱말(코드)만 본다
  const [body, sig] = (code.trim().split(/\s+/).pop() ?? "").split(".");
  if (!body || !sig || !secret) return null;
  const want = mac(body, secret);
  if (sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return null;
  try {
    const j = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as { t?: unknown; e?: unknown };
    return typeof j.t === "string" && j.t && typeof j.e === "number" && j.e >= now ? j.t : null;
  } catch {
    return null;
  }
}

export interface LinkStore {
  team(guildId: string): Promise<string | undefined>;
  set(guildId: string, teamId: string): Promise<void>;
}

// Postgres 판 (베타, 배포): connections 표. 웹의 전부 지우기가 같이 지운다 (src/server/discord-link.ts)
export function pgLinks(): LinkStore {
  const m = import("../../src/server/discord-link");
  return {
    team: async (g) => (await m).discordTeamOf(g),
    set: async (g, t) => (await m).linkDiscordGuild(g, t),
  };
}

// 파일 판 (sqlite로 혼자 돌릴 때): 파일 하나에 {길드: 팀}. 봇 하나가 쓰니 잠금은 두지 않는다
export function fileLinks(file: string): LinkStore {
  const read = (): Record<string, string> => {
    try {
      return JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, string>;
    } catch {
      return {};
    }
  };
  return {
    team: async (g) => read()[g],
    async set(g, t) {
      const all = read();
      all[g] = t;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(all, null, 2));
    },
  };
}
