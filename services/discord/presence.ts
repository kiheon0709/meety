// 미티가 언제 스스로 나가나 (11/14 06시 기헌: "디코 끝나서 난 나왔는데, 미티는 왜 안 나오냐").
// 회의가 열린 채 남으면 팀 시간이 계속 줄고, 맥미니 자동 받기(npm run beta:auto)도 "회의 중"이라 새 판을 못 받는다.
//   - 빈 채널: 음성 상태 이벤트(GUILD_VOICE_STATES)로 사람(봇 아님) 수를 센다. 0명이 되면 바로 알리고(왜 남아 있는지 보이게) emptyMs(기본 60초, 기헌이 정함) 기다렸다 끝낸다.
//     그 사이 누가 오면 이어 간다. (11/14 맥미니 로그: 전부터 있던 60초 끝내기는 돌았는데, 그 60초 사이 기헌이 "왜 안 나오냐"고 봄)
//   - 말 없음: 사람이 있어도 idleMs(기본 10분) 동안 받아쓴 사람 말이 없으면 "아직 계세요?"를 올리고, graceMs(2분) 더 없으면 끝낸다
//   - 미티 자신이 채널에서 빠짐(다른 채널로 옮겨짐, 연결 끊김, 서버에서 쫓겨남)은 bot.ts가 바로 끝낸다
export interface PresenceOpts {
  emptyMs: number;
  idleMs: number; // 0이면 안 본다
  graceMs: number;
}
export type LeaveWhy = "empty" | "idle";

export function presenceOpts(env: Record<string, string | undefined>): PresenceOpts {
  const num = (v: string | undefined, d: number) => (v !== undefined && v.trim() !== "" && Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : d);
  return { emptyMs: num(env.DISCORD_EMPTY_S, 60) * 1000, idleMs: num(env.DISCORD_IDLE_MIN, 10) * 60_000, graceMs: num(env.DISCORD_IDLE_GRACE_S, 120) * 1000 };
}

export class Presence {
  private humans = new Set<string>();
  private emptyTimer: ReturnType<typeof setTimeout> | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private graceTimer: ReturnType<typeof setTimeout> | null = null;
  private done = false;

  constructor(
    readonly channelId: string,
    private o: PresenceOpts,
    private on: { warn: () => void; leave: (why: LeaveWhy) => void; empty?: () => void },
  ) {}

  // 들어갈 때 채널에 있던 사람들 (봇은 뺀 것)
  start(humanIds: string[]) {
    for (const id of humanIds) this.humans.add(id);
    this.check();
    this.talk();
  }

  // 음성 상태 바뀜 하나 (이 서버의). before/after는 그 사람이 있던/간 채널
  voice(userId: string, isBot: boolean, before: string | null, after: string | null) {
    if (isBot || this.done) return;
    if (after === this.channelId) this.humans.add(userId);
    else if (before === this.channelId || this.humans.has(userId)) this.humans.delete(userId);
    this.check();
  }

  // 사람 말이 받아써졌다
  talk() {
    if (this.done || !this.o.idleMs) return;
    if (this.graceTimer) clearTimeout(this.graceTimer);
    this.graceTimer = null;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      if (this.done) return;
      this.on.warn();
      this.graceTimer = setTimeout(() => this.leave("idle"), this.o.graceMs);
    }, this.o.idleMs);
  }

  count() {
    return this.humans.size;
  }

  stop() {
    this.done = true;
    for (const t of [this.emptyTimer, this.idleTimer, this.graceTimer]) if (t) clearTimeout(t);
    this.emptyTimer = this.idleTimer = this.graceTimer = null;
  }

  private check() {
    if (this.done) return;
    if (this.humans.size === 0 && !this.emptyTimer) {
      this.emptyTimer = setTimeout(() => this.leave("empty"), this.o.emptyMs);
      this.on.empty?.();
    }
    else if (this.humans.size > 0 && this.emptyTimer) {
      clearTimeout(this.emptyTimer);
      this.emptyTimer = null;
    }
  }

  private leave(why: LeaveWhy) {
    if (this.done) return;
    this.stop();
    this.on.leave(why);
  }
}
