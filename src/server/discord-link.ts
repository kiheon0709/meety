// Discord 서버(길드)와 미티 팀 잇기 (Postgres connections 표, connector "discord_bot", root {guildId}).
// 웹(연결 코드 만들기, 전부 지우기)과 실시간 작업자 안 Discord 봇(/미티 연결, /미티 들어와)이 같은 표를 본다.
// 길드 하나는 팀 하나에만 잇는다 (다른 팀이 같은 길드를 이으면 앞 연결을 지운다)
import { and, eq, sql } from "drizzle-orm";
import { makeLinkCode } from "../../services/discord/link";
import { getDb, schema } from "./db";
import { HttpError } from "./http";
import { genId } from "./teams";

const { connections } = schema;
const CONNECTOR = "discord_bot";

export async function discordTeamOf(guildId: string): Promise<string | undefined> {
  const [r] = await getDb()
    .select({ teamId: connections.teamId })
    .from(connections)
    .where(and(eq(connections.connector, CONNECTOR), sql`${connections.root}->>'guildId' = ${guildId}`));
  return r?.teamId;
}

export async function linkDiscordGuild(guildId: string, teamId: string): Promise<void> {
  await getDb().transaction(async (tx) => {
    await tx.delete(connections).where(and(eq(connections.connector, CONNECTOR), sql`${connections.root}->>'guildId' = ${guildId}`));
    await tx
      .insert(connections)
      .values({ id: genId("cn"), teamId, connector: CONNECTOR, root: { guildId } })
      .onConflictDoUpdate({ target: [connections.teamId, connections.connector], set: { root: { guildId }, status: "ok", updatedAt: new Date() } });
  });
}

// 전부 지우기와 팀 지우기 때 (src/server/retention.ts purgeTeamData)
export async function unlinkDiscord(teamId: string): Promise<void> {
  await getDb()
    .delete(connections)
    .where(and(eq(connections.teamId, teamId), eq(connections.connector, CONNECTOR)));
}

// 팀장이 화면에서 받는 연결 코드 (Discord에서 /미티 연결 <코드>). 30분 동안 쓸 수 있다
export function discordLinkCode(teamId: string): { code: string; expiresAt: string } {
  const secret = process.env.RT_TICKET_SECRET;
  if (!secret) throw new HttpError("unavailable", "Discord 봇이 설정되지 않았어요");
  const ttl = 30 * 60_000;
  return { code: makeLinkCode(teamId, secret, ttl), expiresAt: new Date(Date.now() + ttl).toISOString() };
}

// 봇 초대 주소. 권한: 채널 보기, 메시지 보내기, 연결, 말하기, 음성 감지 사용 (36703232). 앱 ID는 DISCORD_APP_ID,
// 없으면 봇 토큰 앞 조각(봇 사용자 번호 = 앱 ID)에서. 둘 다 없으면 null (화면이 초대 단계를 숨긴다)
export function discordInviteUrl(env: Record<string, string | undefined> = process.env): string | null {
  let id = env.DISCORD_APP_ID?.trim();
  if (!id && env.DISCORD_BOT_TOKEN) {
    try {
      id = Buffer.from(env.DISCORD_BOT_TOKEN.split(".")[0], "base64").toString("utf8");
    } catch {
      id = undefined;
    }
  }
  if (!id || !/^\d{15,25}$/.test(id)) return null;
  return `https://discord.com/oauth2/authorize?client_id=${id}&scope=bot%20applications.commands&permissions=36703232`;
}

// 설정 화면의 "디스코드에서 쓰기": 이 팀이 Discord 서버와 이어졌나, 초대 주소
export async function discordStatus(teamId: string): Promise<{ linked: boolean; inviteUrl: string | null }> {
  const [r] = await getDb()
    .select({ id: connections.id })
    .from(connections)
    .where(and(eq(connections.teamId, teamId), eq(connections.connector, CONNECTOR)));
  return { linked: !!r, inviteUrl: discordInviteUrl() };
}

