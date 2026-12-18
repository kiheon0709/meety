// 멈추기 규칙 (Discord만): 미티가 말을 시작할 때 이미 말하던 사람이 그 뒤로도 계속 말하면 미티가 멈춘다.
// 미티가 말하는 중에 새로 시작한 말은 음성 서버의 끼어들기(barge_in)가 잡는다. 그런데 미티보다 먼저 시작한 말은
// 음성 서버가 끼어들기로 보지 않아, 그 사람이 말을 마칠 때까지 미티가 위에 덮어 말했다 (11/14 다시 듣기).
// Discord는 사람마다 소리를 따로 주니 "누가 지금 말하나"를 바로 안다. 그것으로 이 빈틈만 메운다 (두 번 멈추지 않게).

const MIN_LEVEL = 300; // 이보다 작은 소리는 말이 아니다 (숨, 잡음)
const LIVE_MS = 120; // 미티 첫 소리 때 이만큼 안에 소리를 냈으면 "말하던 사람"
const GAP_MS = 300; // 그 사람이 이만큼 조용하면 말을 멈춘 것으로 보고 더 지켜보지 않는다 (다시 말하면 음성 서버가 잡는다)
const HOLD_MS = 500; // 미티 첫 소리 뒤 이만큼 이어서 말하면 멈춘다 (짧은 "네"는 넘어간다)

export class TalkOver {
  private lastLoud = new Map<string, number>(); // 사람마다 마지막으로 소리를 낸 때
  private watch: { start: number; who: Set<string>; fired: boolean } | null = null;

  constructor(private o: { holdMs?: number; gapMs?: number } = {}) {}

  // 20ms 조각마다. 멈춰야 하면 true (미티 말 하나에 한 번만)
  frame(now: number, levels: Map<string, number>): boolean {
    for (const [who, lv] of levels) if (lv >= MIN_LEVEL) this.lastLoud.set(who, now);
    const w = this.watch;
    if (!w || w.fired) return false;
    for (const who of [...w.who]) if (now - (this.lastLoud.get(who) ?? 0) > (this.o.gapMs ?? GAP_MS)) w.who.delete(who);
    if (!w.who.size) {
      this.watch = null;
      return false;
    }
    if (now - w.start >= (this.o.holdMs ?? HOLD_MS)) {
      w.fired = true;
      return true;
    }
    return false;
  }

  // 미티 소리가 나가기 시작했다
  started(now: number) {
    const who = new Set([...this.lastLoud].filter(([, t]) => now - t <= LIVE_MS).map(([w]) => w));
    this.watch = who.size ? { start: now, who, fired: false } : null;
  }

  // 미티 소리가 끝났거나 멈췄다
  stopped() {
    this.watch = null;
  }
}
