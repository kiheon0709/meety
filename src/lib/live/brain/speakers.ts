// 미티 두뇌: 임시 화자 이름 붙이기 (11/10 4번 실시간). 등록 안 한 목소리는 음성 서버가 "화자 N"으로 묶어 보낸다(Utt.tempSpeaker).
// 화면에서 "화자 1은 준영"으로 고치거나 회의 중에 목소리를 등록하면, 그 임시 화자의 앞 마디를 그 사람 말로 바꾼다 (speaker = 이름, 임시 표시 지움).
// 그러면 조용한 멤버(사람별 말 수), 갈등 구조, 회의 기록이 그 이름으로 센다. 뒤 마디는 음성 서버가 처음부터 이름으로 보낸다
import type { Meeting } from "./state";

export function onSpeakerNamed(m: Meeting, temp: string, name: string): number {
  let n = 0;
  for (const u of m.utts) {
    if (u.tempSpeaker !== temp) continue;
    u.speaker = name;
    delete u.tempSpeaker;
    n++;
  }
  if (n) m.speakersSeen.add(name);
  return n;
}
