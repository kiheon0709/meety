// 미티 Discord 봇 켜기. DISCORD_BOT_TOKEN이 있을 때만 켜지고, 없으면 작업자는 예전 그대로다.
//   작업자 실행(services/realtime/main.ts)이 이 둘을 부른다:
//   discordWorkerOpts: 작업자 안 지휘가 음성 서버에 여는 소켓을 감싼다 (Discord 회의면 받아쓰기에 Discord 이름을 붙인다. 폰 회의는 그대로)
//   startDiscord: 봇을 띄운다 (회의는 같은 작업자에 연다)
// 설정: DISCORD_BOT_TOKEN, RT_TICKET_SECRET, RT_INTERNAL_TOKEN(같은 프로세스 두뇌), APP_URL 또는 BETTER_AUTH_URL(요약 링크),
//   서버와 팀 잇기: Postgres면 connections 표, 아니면 DISCORD_LINKS_FILE(기본 data/discord-links.json), MEETY_DEFAULT_MODE
import type { VoiceSocket } from "../../src/components/live/client";
import type { RtServer, RtServerOpts } from "../realtime/server";
import { pendingSummaries, startBot } from "./bot";
import { fileLinks, pgLinks } from "./link";
import { presenceOpts } from "./presence";
import { tapVoice } from "./speakers";

type Env = Record<string, string | undefined>;

export function discordWorkerOpts(env: Env): Partial<RtServerOpts> {
  if (!env.DISCORD_BOT_TOKEN) return {};
  // busy: 끝났지만 요약을 아직 안 올린 Discord 회의 (정리가 끝나길 기다림). 자동 받기가 이 사이에 다시 켜지 않게
  return { session: { client: { openVoice: tapVoice((u) => new WebSocket(u) as unknown as VoiceSocket) } }, busy: () => pendingSummaries.size };
}

export async function startDiscord(env: Env, rt: RtServer) {
  if (!env.DISCORD_BOT_TOKEN) return null;
  if (!env.RT_TICKET_SECRET || !env.RT_INTERNAL_TOKEN) {
    console.warn("[discord] RT_TICKET_SECRET, RT_INTERNAL_TOKEN이 있어야 봇이 회의를 열어요. 봇을 켜지 않아요");
    return null;
  }
  if (env.RT_BRAIN === "http") {
    console.warn("[discord] RT_BRAIN=http에서는 봇이 회의를 열 수 없어요 (작업자 안 두뇌가 필요해요). 봇을 켜지 않아요");
    return null;
  }
  return startBot({
    token: env.DISCORD_BOT_TOKEN,
    rtUrl: rt.url,
    ticketSecret: env.RT_TICKET_SECRET,
    internalToken: env.RT_INTERNAL_TOKEN,
    links: env.RT_STORE === "postgres" || env.MEETY_STORE === "postgres" ? pgLinks() : fileLinks(env.DISCORD_LINKS_FILE || "data/discord-links.json"),
    appUrl: env.APP_URL || env.BETTER_AUTH_URL,
    mode: env.MEETY_DEFAULT_MODE,
    debug: env.DISCORD_DEBUG === "1",
    nickname: env.DISCORD_NICKNAME || undefined,
    presence: presenceOpts(env),
  });
}
