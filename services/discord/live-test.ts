// 진짜 Discord 서버에서 봇 한 바퀴 (사람이 빗금 명령을 치지 않아도): 켜기 → 음성 채널 들어가기 → 알림 글, 첫인사 소리 → 나가기 → 요약 글
// 사람 목소리로 묻고 듣는 것은 이 스크립트가 못 한다 (그건 기헌이 5분 시험으로).
// 실행 (저장소 맨 위에서, 음성 서버를 먼저 띄우고):
//   MEETY_ENV_FILE=<.env.local> RT_VOICE_URL=ws://127.0.0.1:8834/ws GALPI_DB_PATH=<시험 DB 사본> npx tsx services/discord/live-test.ts
//   DISCORD_TEST_CHANNEL=<음성 채널 번호> (없으면 사람이 없는 첫 음성 채널. 사람이 있는 채널에는 들어가지 않는다)
//   TEST_TEAM=<팀 번호>: 그 팀의 연결 코드를 만들어 /미티 연결과 같은 길(readLinkCode → 잇기 저장)로 길드를 잇는다
//   STAY_S=머무는 초(기본 20), WAIT_GUILD_S=서버 초대를 기다리는 초(기본 0), WAIT_EMPTY_S=빈 음성 채널을 기다리는 초(기본 0)
// 남의 서버에서 돌릴 수 있으니 글은 그 음성 채널 글 채팅에만 (알림, 요약), 채널이나 설정은 건드리지 않는다
import crypto from "node:crypto";
import fs from "node:fs";
import { ChannelType, type VoiceBasedChannel } from "discord.js";

const envFile = process.env.MEETY_ENV_FILE;
if (envFile && fs.existsSync(envFile))
  for (const line of fs.readFileSync(envFile, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
process.env.RT_TICKET_SECRET ||= crypto.randomBytes(16).toString("hex");
process.env.RT_INTERNAL_TOKEN ||= crypto.randomBytes(16).toString("hex");
process.env.DISCORD_DEBUG ||= "1";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const note = (s: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}] ${s}`);

async function main() {
  if (!process.env.DISCORD_BOT_TOKEN) throw new Error("DISCORD_BOT_TOKEN이 없어요");
  const { startWorker } = await import("../realtime/worker");
  const { discordWorkerOpts, startDiscord } = await import("./index");
  const { rt, store } = await startWorker({ ...process.env, RT_PORT: process.env.RT_PORT ?? "0", RT_STORE: process.env.RT_STORE ?? "memory" }, discordWorkerOpts(process.env));
  const bot = await startDiscord(process.env, rt);
  if (!bot) throw new Error("봇이 안 켜졌어요");
  await bot.ready;
  note(`봇 켜짐, 서버 ${bot.client.guilds.cache.size}개`);
  const waitUntil = Date.now() + Number(process.env.WAIT_GUILD_S ?? 0) * 1000;
  while (!bot.client.guilds.cache.size && Date.now() < waitUntil) await sleep(5000);
  const g = process.env.DISCORD_TEST_GUILD ? bot.client.guilds.cache.get(process.env.DISCORD_TEST_GUILD) : bot.client.guilds.cache.first();
  if (!g) {
    note("봇이 들어간 서버가 없어요. 초대 주소로 시험 서버에 초대한 뒤 다시 돌려 주세요");
    return finish(0);
  }
  const chans = [...(await g.channels.fetch()).values()].filter((c): c is VoiceBasedChannel => !!c && c.type === ChannelType.GuildVoice);
  const humans = (c: VoiceBasedChannel) => [...c.members.values()].filter((m) => !m.user.bot).length;
  const pick = () => (process.env.DISCORD_TEST_CHANNEL ? chans.find((c) => c.id === process.env.DISCORD_TEST_CHANNEL) : chans.find((c) => humans(c) === 0)) ?? null;
  note(`음성 채널 ${chans.length}개: ${chans.map((c) => `${c.name}(사람 ${humans(c)})`).join(", ")}`);
  // 빈 채널이 생길 때까지 기다린다 (WAIT_EMPTY_S, 기본 0)
  const emptyBy = Date.now() + Number(process.env.WAIT_EMPTY_S ?? 0) * 1000;
  while ((!pick() || humans(pick()!) > 0) && Date.now() < emptyBy) await sleep(10_000);
  const ch = pick();
  if (!ch || humans(ch) > 0) {
    note(ch ? `${ch.name}에 사람이 있어 들어가지 않아요` : "빈 음성 채널이 없어요");
    return finish(1);
  }
  note(`서버 ${g.name}, 음성 채널 ${ch.name} (사람 ${humans(ch)}명)`);
  const team = process.env.TEST_TEAM ?? process.env.REPLAY_SPACE ?? "sp_jlinufaz";
  // 연결 코드로 잇기: 웹 단추가 만드는 코드 → 봇의 /미티 연결이 읽는 길 그대로
  const { makeLinkCode, readLinkCode, fileLinks, pgLinks } = await import("./link");
  const links = process.env.RT_STORE === "postgres" ? pgLinks() : fileLinks(process.env.DISCORD_LINKS_FILE || "data/discord-links.json");
  const read = readLinkCode(makeLinkCode(team, process.env.RT_TICKET_SECRET!), process.env.RT_TICKET_SECRET!);
  if (read !== team) throw new Error("연결 코드를 못 읽었어요");
  await links.set(g.id, read);
  note(`연결 코드로 길드를 팀 ${team}에 이음 (저장 ${process.env.RT_STORE === "postgres" ? "Postgres" : "파일"}): 다시 읽으면 ${await links.team(g.id)}`);
  const { meetingId } = await bot.openIn(ch, team, "시험");
  note(`들어감, 회의 ${meetingId}. ${process.env.STAY_S ?? 20}초 머문다 (첫인사 소리)`);
  await sleep(Number(process.env.STAY_S ?? 20) * 1000);
  await bot.end(g.id, "test");
  note("나감. 요약 올리기를 기다린다 (정리가 끝나거나 5분)");
  await bot.summary(meetingId);
  const msgs = ch.isTextBased() ? await ch.messages.fetch({ limit: 6 }).catch((e) => (note(`글 읽기 실패 ${String(e)}`), null)) : null;
  for (const m of [...(msgs?.values() ?? [])].reverse()) if (m.author.id === bot.client.user?.id) note(`올린 글:\n${m.content}\n`);
  return finish(0);

  async function finish(code: number) {
    await bot!.stop();
    await rt.close();
    await store.close();
    process.exit(code);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
