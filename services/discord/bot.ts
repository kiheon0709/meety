// 미티 Discord 봇: 빗금 명령으로 음성 채널에 들어가 회의 하나를 열고, 나갈 때 끝내고 정리를 글로 올린다.
//   /미티 들어와   명령을 친 사람이 있는 음성 채널로 들어가 회의를 시작한다
//   /미티 나가     회의를 끝내고 나간다. 정리가 끝나면 그 채널에 요약과 미티 웹 주소를 올린다
//   /미티 연결 <코드>  이 Discord 서버를 미티 팀과 잇는다 (서버 관리 권한)
//   /미티 말해     미티가 참고 있던 말(손든 카드, 글 채팅에 올라옴)을 듣는다
//   @Meety <물음>  회의 중 그 음성 채널 글 채팅에서 글로 묻고 글로 답받는다
// 회의는 같은 프로세스의 실시간 작업자에 연다: POST /internal/start (폰 화면의 Next가 하는 것과 같은 길), 호스트 입장권으로 /rt에 붙는다.
// 인텐트는 Guilds, GuildVoiceStates, GuildMessages (특권 인텐트 없음. 글 내용은 봇을 @로 부른 글만 받는다)
import {
  ChannelType,
  Client,
  Events,
  GatewayIntentBits,
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type GuildMember,
  type Message,
  type VoiceBasedChannel,
} from "discord.js";
import type { StartMeetingReq, StartMeetingRes } from "../../src/lib/live/contract";
import { retention } from "../../src/server/retention-config";
import { signTicket } from "../realtime/ticket";
import { Call } from "./call";
import { Presence, presenceOpts, type PresenceOpts } from "./presence";
import { ChatRelay } from "./chat";
import { textAnswer } from "../../src/lib/live/brain/text-ask";
import { textOutbound } from "../../src/lib/live/text-guard";
import { fileLinks, readLinkCode, type LinkStore } from "./link";
import { DISCORD_HELLO, LEAVE, handText, joinFailText, noticeText, REPLY, summaryText, timeLeftText } from "./text";
import { teamMaxMinutes } from "../../src/lib/live/time-limit";
import { discordPlayer, joinChannel, type Joined } from "./voice";

export interface BotOpts {
  token: string;
  rtUrl: string; // 작업자 ws://127.0.0.1:포트/rt
  ticketSecret: string; // RT_TICKET_SECRET
  internalToken: string; // RT_INTERNAL_TOKEN
  links?: LinkStore;
  appUrl?: string; // 미티 웹 주소 (요약에 붙일 링크)
  mode?: string; // MEETY_DEFAULT_MODE
  presence?: PresenceOpts; // 빈 채널, 말 없음에 스스로 나가기 (presence.ts, DISCORD_EMPTY_S, DISCORD_IDLE_MIN)
  log?: (kind: string, data?: unknown) => void;
  debug?: boolean; // 재생기, 음성 연결 상태도 로그로 (DISCORD_DEBUG=1)
  nickname?: string; // 들어갈 때 서버 별명을 이것으로 (DISCORD_NICKNAME). 없으면 안 바꾼다
}

const MODES = ["decision", "brainstorm", "presentation"];

// 끝났지만 요약을 아직 안 올린 회의 (작업자 /health가 회의 수에 더한다, index.ts busy)
export const pendingSummaries = new Set<string>();

export const COMMAND = new SlashCommandBuilder()
  .setName("미티")
  .setDescription("미티를 회의에 부르거나 내보내요")
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((s) => s.setName("들어와").setDescription("내가 있는 음성 채널에 미티가 들어와 회의를 시작해요"))
  .addSubcommand((s) => s.setName("나가").setDescription("회의를 끝내고 미티가 나가요"))
  .addSubcommand((s) => s.setName("말해").setDescription("미티가 참고 있던 말을 들어요"))
  .addSubcommand((s) =>
    s
      .setName("연결")
      .setDescription("이 서버를 미티 팀과 이어요 (서버 관리 권한)")
      .addStringOption((o) => o.setName("코드").setDescription("미티 웹 설정 → 연동과 자료에서 만든 연결 코드").setRequired(true)),
  );

interface Live {
  guildId: string;
  channel: VoiceBasedChannel;
  teamId: string;
  meetingId: string;
  call: Call;
  joined: Joined;
  presence: Presence; // 사람 수와 말 없음 (빈 채널이면 끝낸다)
  hand: string | null; // 미티가 손든 말 (가장 최근)
  ending: Promise<void> | null;
  chat: ChatRelay; // 미티 → 이 채널 글 채팅 (chat.ts)
  asking: boolean; // @Meety 글 물음에 답하는 중 (한 번에 하나)
}

export interface Bot {
  client: Client;
  ready: Promise<void>;
  // 시험: 사람이 빗금 명령을 치지 않고 정한 음성 채널에 들어간다 (services/discord/live-test.ts)
  openIn(ch: VoiceBasedChannel, teamId: string, hostName: string): Promise<{ meetingId: string }>;
  end(guildId: string, why?: string): Promise<void>;
  summary(meetingId: string): Promise<unknown> | undefined;
  stop(): Promise<void>;
}

export async function startBot(o: BotOpts): Promise<Bot> {
  const log = o.log ?? ((k, d) => console.log(`[discord] ${k}`, d ?? ""));
  const links = o.links ?? fileLinks("data/discord-links.json");
  const lives = new Map<string, Live>(); // 길드마다 회의 하나
  const summaries = new Map<string, Promise<unknown>>(); // 회의 번호 → 요약 올리기 (시험 스크립트가 기다린다)
  let readyR!: () => void;
  const ready = new Promise<void>((r) => (readyR = r));
  const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates, GatewayIntentBits.GuildMessages] });
  const http = o.rtUrl.replace(/^ws/, "http").replace(/\/rt$/, "");

  client.once(Events.ClientReady, async (c) => {
    log("ready", { user: c.user.tag, guilds: c.guilds.cache.size });
    await c.application.commands.set([COMMAND.toJSON()]).then(
      (cs) => log("commands", { count: cs.size }),
      (e) => log("commands_error", String(e)),
    );
    leaveStale(c);
    readyR();
  });

  // 앞 프로세스가 채널을 못 나가고 꺼졌으면(강제로 꺼짐 등) Discord에 미티가 남아 보인다. 켜질 때 열린 회의가 없는 채널에서 나온다
  function leaveStale(c: Client<true>) {
    for (const g of c.guilds.cache.values()) {
      const chId = g.members.me?.voice.channelId;
      if (!chId || lives.has(g.id)) continue;
      const a = g.voiceAdapterCreator({ onVoiceServerUpdate() {}, onVoiceStateUpdate() {}, destroy() {} });
      a.sendPayload({ op: 4, d: { guild_id: g.id, channel_id: null, self_mute: false, self_deaf: false } });
      a.destroy();
      const ch = g.channels.cache.get(chId);
      if (ch?.isVoiceBased()) void say(ch, LEAVE.stale);
      log("stale_leave", { guild: g.id, channel: chId });
    }
  }

  // 회의 시작 (작업자 /internal/start). Postgres면 팀 한 달 한도와 회의 비용 상한을 Next 시작 라우트와 같게 본다
  async function startMeeting(teamId: string, title: string, participants: string[], host: string, venue: StartMeetingReq["venue"]): Promise<StartMeetingRes> {
    const b: StartMeetingReq = { spaceId: teamId, title, agenda: [], intensity: "mid", participants, host, venue, ...(o.mode && MODES.includes(o.mode) ? { mode: o.mode as StartMeetingReq["mode"] } : {}) };
    const { storeKind } = await import("../../src/server/store");
    if (storeKind() === "postgres") {
      const { assertCanStartMeeting, meetingBudgetUsd } = await import("../../src/server/usage");
      await assertCanStartMeeting(teamId);
      b.budgetUsd = await meetingBudgetUsd(teamId);
    }
    const r = await fetch(`${http}/internal/start`, { method: "POST", headers: { "content-type": "application/json", "x-rt-internal": o.internalToken }, body: JSON.stringify(b) });
    const j = (await r.json().catch(() => ({}))) as Partial<StartMeetingRes> & { error?: string };
    if (!r.ok || !j.meetingId || !j.controlToken) throw new Error(j.error ?? `회의를 열지 못했어요 (${r.status})`);
    return j as StartMeetingRes;
  }

  const humans = (ch: VoiceBasedChannel) => [...ch.members.values()].filter((m) => !m.user.bot);
  // 미티 글은 아무도 부르지 않는다 (모델 글에 @everyone 같은 것이 섞여도)
  const say = (ch: VoiceBasedChannel, text: string) => (ch.isTextBased() ? ch.send({ content: text, allowedMentions: { parse: [] } }).catch((e) => log("send_error", String(e))) : undefined);

  async function join(i: ChatInputCommandInteraction) {
    const g = i.guild!;
    const teamId = await links.team(g.id);
    if (!teamId) return i.reply({ content: REPLY.notLinked, flags: MessageFlags.Ephemeral });
    const me = (await g.members.fetch(i.user.id)) as GuildMember;
    const ch = me.voice.channel;
    if (!ch) return i.reply({ content: REPLY.noVoice, flags: MessageFlags.Ephemeral });
    if (ch.type === ChannelType.GuildStageVoice) return i.reply({ content: REPLY.stage, flags: MessageFlags.Ephemeral });
    if (lives.has(g.id)) return i.reply({ content: REPLY.already(lives.get(g.id)!.channel.name), flags: MessageFlags.Ephemeral });
    await i.deferReply();
    try {
      await open(ch, teamId, me.displayName);
      await i.editReply(REPLY.joined(ch.name));
    } catch (e) {
      await i.editReply(joinFailText(e)).catch(() => {});
    }
  }

  // 음성 채널에 들어가 회의를 연다 (빗금 명령과 시험 스크립트가 같이 쓴다). 안 되면 치우고 throw
  async function open(ch: VoiceBasedChannel, teamId: string, hostName: string): Promise<Live> {
    const g = ch.guild;
    // 서버 별명 (DISCORD_NICKNAME, 예 "미티"). 기본은 바꾸지 않는다: 남의 서버 설정을 봇이 바꾸지 않게. 앱 이름을 미티로 바꾸는 것이 낫다
    if (o.nickname && g.members.me && g.members.me.displayName !== o.nickname) await g.members.me.setNickname(o.nickname).catch((e) => log("nickname_error", String(e)));
    const names = humans(ch).map((m) => m.displayName);
    const title = `Discord ${ch.name} ${new Date().toLocaleDateString("ko-KR", { timeZone: "Asia/Seoul" })}`;
    let joined: Joined | null = null;
    try {
      const m = await startMeeting(teamId, title, names, hostName, { kind: "discord", guild: g.name, channel: ch.name });
      const ticket = signTicket({ m: m.meetingId, k: m.controlToken, r: "host", t: teamId, p: names, title }, o.ticketSecret, 60_000);
      let call: Call | null = null;
      // 사람마다 Opus → 그 사람 이름으로 (서버 별명이 있으면 별명)
      const nameOf = (id: string) => ch.members.get(id)?.displayName ?? g.members.cache.get(id)?.displayName ?? client.users.cache.get(id)?.username ?? "참석자";
      joined = await joinChannel(ch, client.user!.id, (id, p) => call?.opus(id, nameOf(id), p), (k, d) => (o.debug || k.endsWith("error") ? log(k, d) : undefined));
      call = new Call({
        meetingId: m.meetingId,
        url: o.rtUrl,
        ticket,
        player: discordPlayer(joined.player),
        hello: DISCORD_HELLO,
        log: (k, d) => (k === "rt_error" || k === "toast" ? log(k, d) : undefined),
        onEnded: () => void end(g.id, "brain"),
        onCard: (a) => {
          const live = lives.get(g.id);
          if (!live) return;
          // 사람이 말로 "채팅에 올려 줘" (Discord 이름이 붙은 final, 미티 자기 소리는 뺀다)
          if (a.src === "voice" && a.ev.type === "final" && !a.ev.echo && a.ev.text) {
            live.presence.talk();
            return void live.chat.heard(a.ev.text);
          }
          if (a.src !== "agent") return;
          const ev = a.ev;
          const left = ev as unknown as { type: string; seconds?: number };
          if (left.type === "time_left" && typeof left.seconds === "number") return void say(ch, timeLeftText(left.seconds));
          // 모두에게 든 손만 (호스트나 한 사람에게만 가는 사설은 채널에 올리지 않는다)
          if (ev.type === "hand_raise" && (!ev.audience || ev.audience === "all")) {
            live.hand = ev.actionId;
            void say(ch, handText(ev.preview));
          } else if (ev.type === "cancel" && live.hand === ev.actionId) live.hand = null;
          else live.chat.agent(ev); // 카드, 리서치 근거, 부탁받은 말 (chat.ts)
        },
      });
      const live: Live = { guildId: g.id, channel: ch, teamId, meetingId: m.meetingId, call, joined, hand: null, ending: null, chat: new ChatRelay((t) => void say(ch, t)), asking: false, presence: new Presence(ch.id, o.presence ?? presenceOpts({}), {
          warn: () => void say(ch, LEAVE.idleWarn(o.presence?.graceMs ?? 120_000)),
          empty: () => void say(ch, LEAVE.emptySoon(o.presence?.emptyMs ?? 60_000)),
          leave: (why) => void Promise.resolve(why === "idle" ? say(ch, LEAVE.idle) : undefined).then(() => end(g.id, why)),
        }) };
      live.presence.start(humans(ch).map((x) => x.id));
      lives.set(g.id, live);
      // 봇이 채널에서 밀려나면 (끊김이 5초 넘게 이어지면) 회의를 끝낸다
      joined.conn.on("stateChange", (_o, n) => {
        if (n.status === "disconnected") setTimeout(() => joined?.conn.state.status === "disconnected" && void end(g.id, "kicked"), 5000);
      });
      await call.start();
      await say(ch, noticeText(retention(), teamMaxMinutes()));
      log("join", { guild: g.id, channel: ch.id, meeting: m.meetingId, people: names.length });
      return live;
    } catch (e) {
      log("join_error", String(e));
      const live = lives.get(g.id);
      live?.call.close();
      lives.delete(g.id);
      joined?.close();
      throw e;
    }
  }

  // 회의 끝: 두뇌가 체크리스트를 내고 정리로 넘긴다 → 채널을 나가고 → 정리가 끝나면 요약을 올린다
  // 채널은 먼저 나간다 (끝내기는 두뇌가 체크리스트를 낼 때까지 몇 초 걸린다). 내릴 때(shutdown)는 짧게 기다린다
  function end(guildId: string, why: string): Promise<void> {
    const live = lives.get(guildId);
    if (!live) return Promise.resolve();
    live.ending ??= (async () => {
      live.presence.stop();
      const st = live.call.stats();
      log("end", { guild: guildId, meeting: live.meetingId, why, frames: st.frames, dropped: st.dropped, interrupts: st.interrupts, people: Object.keys(st.heard).length }); // 이름은 로그에 안 남긴다
      live.joined.close();
      const r = await live.call.end(why === "shutdown" ? 5000 : undefined).catch(() => ({ sessionId: undefined, items: undefined }));
      lives.delete(guildId);
      pendingSummaries.add(live.meetingId);
      summaries.set(
        live.meetingId,
        postSummary(live, r.sessionId, r.items)
          .catch((e) => log("summary_error", String(e)))
          .finally(() => pendingSummaries.delete(live.meetingId)),
      );
    })();
    return live.ending;
  }

  async function postSummary(live: Live, sessionId: string | undefined, items: Parameters<typeof summaryText>[0]["items"]) {
    const url = o.appUrl ? `${o.appUrl.replace(/\/$/, "")}/t/${encodeURIComponent(live.teamId)}/meetings/${encodeURIComponent(live.meetingId)}` : undefined;
    let topics: { topics?: string[]; one_line?: string } | null = null;
    // 정리(회의 뒤 파이프라인)가 끝나기를 5분까지 기다린다
    if (sessionId) {
      const { liveStore } = await import("../../src/server/live-store");
      for (let k = 0; k < 30 && !topics?.one_line; k++) {
        await new Promise((r) => setTimeout(r, 10_000));
        topics = await liveStore()
          .getTopics(sessionId)
          .catch(() => null);
      }
    }
    await say(live.channel, textOutbound(summaryText({ url, oneLine: topics?.one_line, topics: topics?.topics, items, done: !!topics?.one_line, empty: !sessionId }), { meetingId: live.meetingId, teamId: live.teamId, via: "discord" }));
  }

  async function leave(i: ChatInputCommandInteraction) {
    const live = lives.get(i.guildId!);
    if (!live) return i.reply({ content: REPLY.noMeeting, flags: MessageFlags.Ephemeral });
    await i.reply(REPLY.leaving(live.channel.name));
    await end(i.guildId!, "command");
  }

  async function sayIt(i: ChatInputCommandInteraction) {
    const live = lives.get(i.guildId!);
    if (!live?.hand) return i.reply({ content: REPLY.noHand, flags: MessageFlags.Ephemeral });
    live.call.respond(live.hand, true);
    live.hand = null;
    return i.reply({ content: REPLY.saying, flags: MessageFlags.Ephemeral });
  }

  async function link(i: ChatInputCommandInteraction) {
    if (!i.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) return i.reply({ content: REPLY.linkNoPerm, flags: MessageFlags.Ephemeral });
    const team = readLinkCode(i.options.getString("코드", true), o.ticketSecret);
    if (!team) return i.reply({ content: REPLY.linkBadCode, flags: MessageFlags.Ephemeral });
    const before = await links.team(i.guildId!).catch(() => undefined);
    try {
      await links.set(i.guildId!, team);
    } catch (e) {
      log("link_error", String(e));
      return i.reply({ content: REPLY.linkFailed, flags: MessageFlags.Ephemeral });
    }
    log("link", { guild: i.guildId, team });
    return i.reply({ content: REPLY.linked(!!before && before !== team), flags: MessageFlags.Ephemeral });
  }

  client.on(Events.InteractionCreate, async (i) => {
    if (!i.isChatInputCommand() || i.commandName !== "미티" || !i.inGuild()) return;
    const sub = i.options.getSubcommand();
    try {
      if (sub === "들어와") await join(i);
      else if (sub === "나가") await leave(i);
      else if (sub === "연결") await link(i);
      else if (sub === "말해") await sayIt(i);
    } catch (e) {
      log("command_error", String(e));
    }
  });

  // 글 채팅에서 @Meety로 묻기 (회의 중, 그 음성 채널 글 채팅에서만). 글로만 답하고 소리로는 말하지 않는다 (두뇌 text-ask.ts).
  // 특권 인텐트(MessageContent) 없이 받는 글: 봇을 @로 부른 글(사람 @, 봇 역할 @, @가 켜진 답글). @를 끈 답글은 내용이 비어 온다
  async function onMessage(msg: Message) {
    if (msg.author.bot || !msg.inGuild() || !client.user) return;
    const me = client.user.id;
    const called = msg.mentions.users.has(me) || msg.mentions.roles.some((r) => r.tags?.botId === me);
    const repliedToMe = msg.mentions.repliedUser?.id === me;
    if (!called && !repliedToMe) return;
    // 답글은 "메시지 기록 보기" 권한이 있어야 한다 (초대 권한 36703232엔 없고 보통 @everyone이 가진다). 안 되면 그냥 글로
    const who = msg.member?.displayName ?? msg.author.username;
    const answer = (content: string) =>
      msg.reply({ content, allowedMentions: { parse: [], repliedUser: false } }).catch(() => msg.channel.send({ content: `${who} 님, ${content}`.slice(0, 2000), allowedMentions: { parse: [] } }));
    const live = lives.get(msg.guildId);
    if (!live || msg.channelId !== live.channel.id) return void (called ? await answer(REPLY.askOutside) : undefined);
    const q = msg.content.replace(/<@[!&]?\d+>/g, " ").trim();
    if (!q) return void (await answer(REPLY.askEmpty));
    if (live.asking) return void (await answer(REPLY.askBusy));
    live.asking = true;
    try {
      await msg.channel.sendTyping().catch(() => {});
      await answer(textOutbound(await textAnswer(live.meetingId, who, q), { meetingId: live.meetingId, teamId: live.teamId, via: "discord" }));
      log("text_ask", { guild: msg.guildId, meeting: live.meetingId, chars: q.length }); // 글 내용은 로그에 안 남긴다
    } finally {
      live.asking = false;
    }
  }
  client.on(Events.MessageCreate, (msg) => void onMessage(msg).catch((e) => log("message_error", String(e))));

  // 음성 상태 바뀜: 사람 수를 세고(0명이면 잠깐 뒤 끝냄, presence.ts), 나간 사람 소리 줄은 치운다.
  // 미티 자신이 그 채널에서 빠지면(다른 채널로 옮겨짐, 연결 끊김) 바로 끝낸다
  client.on(Events.VoiceStateUpdate, (before, after) => {
    const live = lives.get(after.guild.id);
    if (!live || live.ending) return;
    if (after.id === client.user?.id) {
      if (after.channelId !== live.channel.id) void end(live.guildId, after.channelId ? "moved" : "disconnected");
      return;
    }
    if (before.channelId === live.channel.id && after.channelId !== live.channel.id) live.call.leave(after.id);
    live.presence.voice(after.id, !!(after.member?.user.bot ?? before.member?.user.bot), before.channelId, after.channelId);
  });
  // 서버에서 쫓겨남
  client.on(Events.GuildDelete, (g) => void end(g.id, "removed"));

  await client.login(o.token);
  return {
    client,
    ready,
    openIn: async (ch, teamId, hostName) => ({ meetingId: (await open(ch, teamId, hostName)).meetingId }),
    end: (g, why = "test") => end(g, why),
    summary: (m) => summaries.get(m),
    // 내릴 때: 한 줄 알리고 채널을 나가고 회의를 끝낸다 (demo.sh는 몇 초 뒤 강제로 끈다)
    async stop() {
      await Promise.all([...lives.values()].map((l) => (l.ending ? null : say(l.channel, LEAVE.shutdown))));
      await Promise.all([...lives.keys()].map((g) => end(g, "shutdown")));
      await client.destroy();
    },
  };
}
