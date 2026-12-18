// 입구 시험의 회의 돌리기. 진짜 발화 길(onUtterance)에 한 줄씩 흘리고, 줄마다 두뇌가 잠잠해질 때까지 기다린다.
// 시각은 진짜 시계라 회의 사이 숫자(발화 id, 시각)는 고르게 맞춰 견준다
import { addMember, createSpace } from "../../../src/lib/service";
import { onGap, onUtterance, startMeeting, subscribe, TIMING, type Meeting, type OutEvent } from "../../../src/lib/live/meeting";
import type { CorpusItem } from "./corpus";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export async function settle(m: Meeting, extraMs = 2) {
  await sleep(extraMs);
  while (m.busy > 0) await sleep(2);
  await m.chain.catch(() => undefined);
}

export type Fed = { id: number; speaker?: string; text: string; echo?: boolean; echoSim?: number };
// 회의 하나를 연다. 말은 feed로 하나씩 넣는다
export async function openMeeting(item: Pick<CorpusItem, "id" | "participants" | "intensity" | "mode" | "roles">) {
  const sp = createSpace(`입구 ${item.id}`);
  for (const n of item.participants) addMember(sp.id, n);
  const m = startMeeting({ spaceId: sp.id, title: item.id, agenda: [], intensity: item.intensity, participants: item.participants, ...(item.mode ? { mode: item.mode } : {}), ...(item.roles ? { roles: item.roles } : {}) });
  const events: OutEvent[] = [];
  subscribe(m, (e) => events.push(e));
  await m.templatesReady;
  let t = 0;
  const feed = async (u: Fed, settleMs = 2) => {
    const t0 = t;
    t += Math.max(0.6, u.text.replace(/\s/g, "").length * 0.16);
    onGap(m, u.id - 1, 300);
    onUtterance(m, { id: u.id, t0, t1: t, text: u.text, ...(u.speaker ? { speaker: u.speaker } : {}), ...(u.echo ? { echo: true } : {}), ...(u.echoSim !== undefined ? { echoSim: u.echoSim } : {}) } as Parameters<typeof onUtterance>[1]);
    onGap(m, u.id, 800);
    await settle(m, settleMs);
  };
  return { m, events, feed };
}

export async function runItem(item: CorpusItem, settleMs = 2) {
  const { m, events, feed } = await openMeeting(item);
  let id = 0;
  for (const l of item.lines) {
    if (m.ended) break;
    id++;
    await feed({ id, ...(l.speaker ? { speaker: l.speaker } : {}), text: l.text }, settleMs);
  }
  return { m, events };
}

// 갈래 채우기 회의 (edges.ts). 기다림 시간은 TIMING을 바꿔 끼운다 (부르는 쪽 시험이 되돌린다)
export async function runEdge(e: import("./edges").EdgeMeeting, settleMs = 2) {
  if (e.followMs !== undefined) TIMING.callFollowMs = e.followMs;
  if (e.holdMs !== undefined) TIMING.callHoldMs = e.holdMs;
  const { m, events, feed } = await openMeeting(e);
  e.setup?.(m);
  let id = 0;
  for (const l of e.lines) {
    if (m.ended) break;
    if (l.waitMs) await sleep(l.waitMs);
    id++;
    await feed({ id, ...(l.speaker ? { speaker: l.speaker } : {}), text: typeof l.text === "function" ? l.text(m) : l.text, ...(l.echo ? { echo: true } : {}), ...(l.echoSim !== undefined ? { echoSim: l.echoSim } : {}) }, settleMs);
  }
  return { m, events };
}
