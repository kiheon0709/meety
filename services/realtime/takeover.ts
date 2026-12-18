// 이어받기 (설계 4-4): 작업자가 죽거나 내려가면 다른 작업자가 저장소의 스냅샷과 그 뒤 이벤트로 회의 두뇌를 되살린다.
// 두뇌 쪽 함수(durableState, restoreMeeting)는 3번 세션이 meeting.ts에 넣었다 (7e7cbb7). 여기는 저장소 기록을 그 꼴로 옮길 뿐이다.
import type { LiveAction } from "../../src/components/live/state";
import type { StartMeetingReq } from "../../src/lib/live/contract";
import { durableState, getMeeting, restoreMeeting, type DurableState, type RestoreEvent } from "../../src/lib/live/meeting";
import type { RtStore, StoredEvent } from "./store";

export interface MeetingSnapshot {
  v: 1;
  setup: StartMeetingReq & { budgetUsd?: number };
  state: DurableState;
}

export function snapshotOf(meetingId: string, setup: (StartMeetingReq & { budgetUsd?: number }) | undefined): MeetingSnapshot | null {
  const m = getMeeting(meetingId);
  if (!m || m.ended || !setup) return null;
  return { v: 1, setup, state: durableState(m) };
}

// 작업자 기록 → 두뇌 되살리기 이벤트: 두뇌로 넣은 말(in brain:utterance), 두뇌가 낸 것(out agent:*)
export function toRestoreEvents(rows: StoredEvent[]): RestoreEvent[] {
  const out: RestoreEvent[] = [];
  for (const r of rows) {
    if (r.dir === "in" && r.type === "brain:utterance") out.push({ dir: "in", type: "utterance", body: r.body });
    else if (r.dir === "in" && r.type === "brain:speaker") out.push({ dir: "in", type: "speaker", body: r.body });
    else if (r.dir === "out") {
      const a = r.body as LiveAction;
      if (a?.src === "agent") out.push({ dir: "out", type: a.ev.type, body: a.ev });
    }
  }
  return out;
}

// 이 프로세스에 없는 회의면 저장소에서 되살린다. 되살렸으면 그 시작 설정을 돌려준다 (다음 스냅샷에 쓰게)
export async function restoreFromStore(store: RtStore, meetingId: string): Promise<MeetingSnapshot["setup"] | null> {
  if (getMeeting(meetingId)) return null;
  const snap = await store.loadSnapshot(meetingId);
  const s = snap?.snapshot as MeetingSnapshot | undefined;
  if (!snap || s?.v !== 1) return null;
  const events = toRestoreEvents(await store.eventsAfter(meetingId, snap.seq));
  restoreMeeting(s.setup, s.state, events);
  return s.setup;
}
