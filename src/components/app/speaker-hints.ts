// 회의 중에 고른 임시 화자 이름 ("화자 1" → 준영). 이 기기에만 두고, 회의 뒤 고치기 칸에 미리 채운다.
// 두뇌와 회의 기록은 회의 뒤 고치기(POST speakers)로만 바뀐다. 저장이 막힌 브라우저면 그냥 없는 것으로.
const key = (meetingId: string) => `meety:speakers:${meetingId}`;

export function saveSpeakerHint(meetingId: string, label: string, name: string) {
  try {
    const cur = JSON.parse(localStorage.getItem(key(meetingId)) ?? "{}") as Record<string, string>;
    localStorage.setItem(key(meetingId), JSON.stringify({ ...cur, [label]: name }));
  } catch {
    // 저장 못 하면 회의 뒤에 다시 고르면 된다
  }
}

// useSyncExternalStore용 글 (객체를 매번 새로 만들면 다시 그리기가 멈추지 않아 글로 돌려준다)
export function speakerHintsRaw(meetingId: string): string {
  try {
    return localStorage.getItem(key(meetingId)) ?? "{}";
  } catch {
    return "{}";
  }
}
