// 베타 팀 시간 한도. 회의를 열 때 받은 팀의 남은 시간(secondsLeft)만큼 회의 시작(startMeeting)부터 잰다.
// 끝나기 1분 전에 화면에 time_left를 한 번 내고, 시간이 되면 말로 끝낼 때와 같은 길(endMeeting: 체크리스트, 정리)로 끝낸다.
// 화면, 실시간 작업자, Discord가 모두 이 두뇌를 거쳐서 한 곳에서 다 걸린다.
// 이어받은 회의(restoreMeeting)는 startedAt을 기록 값으로 바꾸니 첫 확인부터 그 시각으로 잰다. 바뀐 회의 객체나 끝난 회의면 멈춘다
import { WARN_BEFORE_MS, teamMaxMinutes, type TimeLeftEvent } from "../time-limit";
import { meetings, type Meeting, type OutEvent } from "./state";
import { emit } from "./runtime";
import { endMeeting } from "./finish";

export function watchTimeLimit(m: Meeting, secondsLeft: number | undefined, tickMs = 1000, teamMin = teamMaxMinutes()): void {
  if (secondsLeft === undefined || !Number.isFinite(secondsLeft)) return;
  const limitMs = Math.max(0, secondsLeft) * 1000;
  const warnAt = Math.max(0, limitMs - WARN_BEFORE_MS);
  let warned = false;
  const t = setInterval(() => {
    if (m.ended || meetings.get(m.id) !== m) return clearInterval(t);
    const used = Date.now() - m.startedAt;
    if (!warned && used >= warnAt && used < limitMs) {
      warned = true;
      const ev: TimeLeftEvent = { type: "time_left", seconds: Math.round((limitMs - used) / 1000), teamMin, endsAt: m.startedAt + limitMs };
      emit(m, ev as unknown as OutEvent);
    }
    if (used >= limitMs) {
      clearInterval(t);
      void endMeeting(m).catch(() => {}); // finish가 안에서 실패를 적는다
    }
  }, tickMs);
  t.unref?.();
}
