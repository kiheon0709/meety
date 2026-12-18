// Discord 음성 연결 쪽: 음성 채널 들어가기, 사람마다 소리 받기, 미티 소리 내기 (@discordjs/voice 0.19, DAVE 종단 암호화 지원)
import {
  AudioPlayerStatus,
  createAudioPlayer,
  createAudioResource,
  EndBehaviorType,
  entersState,
  joinVoiceChannel,
  NoSubscriberBehavior,
  StreamType,
  VoiceConnectionStatus,
  type AudioPlayer,
  type AudioPlayerState,
  type VoiceConnection,
} from "@discordjs/voice";
import type { VoiceBasedChannel } from "discord.js";
import type { Clip } from "../../src/components/live/client";
import { rawStream, type Player } from "./call";
import { Up48Stereo } from "./pcm";

// 미티 소리 → Discord. first는 재생기가 실제로 틀기 시작할 때, done은 다 틀었을 때(true) 또는 멈췄을 때(false)
export function discordPlayer(ap: AudioPlayer): Player {
  return (body, rate): Clip => {
    const up = new Up48Stereo(rate);
    const s = rawStream(body, (b) => up.push(b));
    const res = createAudioResource(s.src, { inputType: StreamType.Raw });
    let firstR!: () => void;
    const first = new Promise<void>((r) => (firstR = r));
    let doneR!: (ok: boolean) => void;
    const done = new Promise<boolean>((r) => (doneR = r));
    let over = false;
    const finish = (ok: boolean) => {
      if (over) return;
      over = true;
      ap.off("stateChange", onState);
      firstR();
      doneR(ok);
    };
    const onState = (o: AudioPlayerState, n: AudioPlayerState) => {
      const was = "resource" in o ? o.resource : undefined;
      const now = "resource" in n ? n.resource : undefined;
      if (n.status === AudioPlayerStatus.Playing && now === res) firstR();
      // 다 틀었다 (Idle), 또는 다음 소리가 이 소리를 밀어냈다
      if (was === res && now !== res) finish(true);
    };
    ap.on("stateChange", onState);
    ap.play(res);
    return {
      first,
      done,
      stop() {
        if (over) return;
        finish(false); // 먼저: 아래에서 흐름을 닫으면 재생기가 "다 틀었다"(Idle)를 곧바로 낸다
        s.cancel();
        if ("resource" in ap.state && ap.state.resource === res) ap.stop(true); // 사람이 끼어들었다: 남은 소리를 바로 버린다
      },
    };
  };
}

export interface Joined {
  conn: VoiceConnection;
  player: AudioPlayer;
  close(): void;
}

// 음성 채널에 들어간다. onOpus: 사람마다 Opus 꾸러미 (봇 자기 소리는 뺀다)
export async function joinChannel(ch: VoiceBasedChannel, botId: string, onOpus: (userId: string, packet: Buffer) => void, log?: (k: string, d?: unknown) => void): Promise<Joined> {
  const conn = joinVoiceChannel({
    channelId: ch.id,
    guildId: ch.guild.id,
    adapterCreator: ch.guild.voiceAdapterCreator,
    selfDeaf: false, // 들어야 한다
    selfMute: false,
  });
  try {
    await entersState(conn, VoiceConnectionStatus.Ready, 20_000);
  } catch (e) {
    conn.destroy();
    throw e;
  }
  // 소리가 잠깐 늦게 와도 (목소리 조각 사이) 1초까지는 조용한 조각으로 메우고 끊지 않는다 (기본 5조각 = 0.1초면 문장이 잘린다)
  const player = createAudioPlayer({ behaviors: { noSubscriber: NoSubscriberBehavior.Play, maxMissedFrames: 50 } });
  conn.subscribe(player);
  player.on("error", (e) => log?.("player_error", String(e)));
  player.on("stateChange", (a, b) => a.status !== b.status && log?.("player", b.status));
  conn.on("stateChange", (a, b) => a.status !== b.status && log?.("voice_conn", b.status));
  const subs = new Set<string>();
  conn.receiver.speaking.on("start", (userId) => {
    if (userId === botId || subs.has(userId)) return; // 봇이 낸 소리는 다시 듣지 않는다
    subs.add(userId);
    const st = conn.receiver.subscribe(userId, { end: { behavior: EndBehaviorType.AfterSilence, duration: 1000 } });
    st.on("data", (p: Buffer) => onOpus(userId, p));
    st.on("error", (e) => log?.("receive_error", String(e)));
    st.on("end", () => subs.delete(userId));
    st.on("close", () => subs.delete(userId));
  });
  return {
    conn,
    player,
    close() {
      player.stop(true);
      if (conn.state.status !== VoiceConnectionStatus.Destroyed) conn.destroy();
    },
  };
}
