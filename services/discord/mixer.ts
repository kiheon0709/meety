// 사람마다 따로 오는 소리를 한 줄로 섞는다 (음성 서버 연결 하나, Soniox 받아쓰기 연결 하나로 회의 하나).
// 20ms(16kHz 320표본)마다 한 조각을 낸다. 아무도 말하지 않으면 조용한 조각을 낸다:
// 음성 서버는 받은 소리 길이로 시계를 세고 말 끝을 판단하니, 폰처럼 끊김 없이 흘려야 한다.

export const FRAME = 320; // 16kHz 20ms
const PRIME = 2; // 비었다가 다시 오는 사람은 이만큼 쌓인 뒤 꺼낸다 (Discord 꾸러미가 들쭉날쭉 와도 말 가운데 구멍이 덜 난다)
const MAX_QUEUE = 15; // 300ms 넘게 밀리면 (꾸러미가 몰려 옴) 앞을 버리고 따라잡는다
const KEEP_AFTER_DROP = 3;

export interface MixedFrame {
  pcm: Int16Array; // FRAME 표본
  levels: Map<string, number>; // 이 조각에 소리를 낸 사람과 그 크기 (RMS)
}

export class Mixer {
  private queues = new Map<string, { q: Int16Array[]; rest: Int16Array; primed: boolean }>();
  dropped = 0; // 밀려서 버린 조각 수 (보고용)

  // who: 사람 (Discord 사용자 이름). pcm: 16kHz 모노 (길이 아무거나)
  push(who: string, pcm: Int16Array) {
    let u = this.queues.get(who);
    if (!u) this.queues.set(who, (u = { q: [], rest: new Int16Array(0), primed: false }));
    let all = pcm;
    if (u.rest.length) {
      all = new Int16Array(u.rest.length + pcm.length);
      all.set(u.rest);
      all.set(pcm, u.rest.length);
    }
    let o = 0;
    for (; o + FRAME <= all.length; o += FRAME) u.q.push(all.slice(o, o + FRAME));
    u.rest = all.slice(o);
    if (u.q.length > MAX_QUEUE) {
      this.dropped += u.q.length - KEEP_AFTER_DROP;
      u.q.splice(0, u.q.length - KEEP_AFTER_DROP);
    }
  }

  // 사람이 나갔다
  forget(who: string) {
    this.queues.delete(who);
  }

  tick(): MixedFrame {
    const acc = new Int32Array(FRAME);
    const levels = new Map<string, number>();
    for (const [who, u] of this.queues) {
      if (!u.primed) {
        if (u.q.length < PRIME) continue;
        u.primed = true;
      }
      const f = u.q.shift();
      if (!f) {
        u.primed = false; // 다 썼다: 다음에 다시 쌓일 때까지 기다린다
        continue;
      }
      let s = 0;
      for (let i = 0; i < FRAME; i++) {
        acc[i] += f[i];
        s += f[i] * f[i];
      }
      levels.set(who, Math.sqrt(s / FRAME));
    }
    const pcm = new Int16Array(FRAME);
    for (let i = 0; i < FRAME; i++) pcm[i] = acc[i] > 32767 ? 32767 : acc[i] < -32768 ? -32768 : acc[i];
    return { pcm, levels };
  }
}

// 20ms 시계: setInterval은 밀리니, 시작부터 흐른 시간만큼 조각을 낸다 (늦으면 몰아서)
export function frameClock(onFrame: () => void, now: () => number = Date.now): { stop(): void } {
  const t0 = now();
  let sent = 0;
  const timer = setInterval(() => {
    const due = Math.floor((now() - t0) / 20);
    // 컴퓨터가 잠들었다 깨는 등 너무 밀리면 (1초 넘게) 그만큼은 건너뛴다
    if (due - sent > 50) sent = due - 1;
    while (sent < due) {
      sent++;
      onFrame();
    }
  }, 10);
  return { stop: () => clearInterval(timer) };
}
