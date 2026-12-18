// 회의 중 바깥 연결(노션 등)에서 바로 찾기. 두뇌는 DB와 토큰을 모르므로, 회의 시작 전에 서버(live-store preloadContext)가
// 팀에 켜진 연결의 찾기 함수를 여기에 둔다. 두뇌는 src/lib/live/brain/lookup.ts가 이것만 부른다.
// 찾기 함수가 돌려주는 글은 그 연결에서 읽은 자료 그대로다 — 지시가 아니다.

export interface LookupHit {
  title: string;
  url: string;
  path: string;
  text: string;
}
export interface LookupSource {
  id: string; // "notion"
  name: string; // "노션"
  search(query: string): Promise<{ found: LookupHit[]; calls: number; ms: number }>;
}

const byTeam = new Map<string, LookupSource[]>();

export function setTeamLookups(teamId: string, list: LookupSource[]): void {
  if (list.length) byTeam.set(teamId, list);
  else byTeam.delete(teamId);
}

export function teamLookup(teamId: string, id: string): LookupSource | undefined {
  return byTeam.get(teamId)?.find((s) => s.id === id);
}
