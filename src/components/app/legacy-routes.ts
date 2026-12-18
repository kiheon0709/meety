// 옛 화면 주소 → 새 화면 주소. 대회 때 SQLite 화면(/home, /s/[id] …)은 새 화면(/t/[팀] …)으로 바뀌었다.
// 옮긴 데이터는 팀 번호와 회의 번호가 그대로라(sp_…, se_…) 주소만 바꾸면 된다. 대응하는 새 화면이 없으면 null(옛 화면 그대로, 위에 "옛 화면" 띠).
// ?old=1 이면 옮기지 않는다(옛 화면을 일부러 볼 때).
export function newPathOf(pathname: string): string | null {
  if (pathname === "/home" || pathname === "/projects" || pathname === "/notifications") return "/t";
  if (pathname === "/live/new") return "/t";
  const m = pathname.match(/^\/s\/([^/]+)(\/.*)?$/);
  if (!m) return null;
  const team = `/t/${m[1]}`;
  const rest = (m[2] ?? "").replace(/\/$/, "");
  if (rest === "" || rest === "/sessions") return team;
  if (rest === "/sessions/new") return `${team}/meetings/new`;
  if (rest === "/decisions") return `${team}/decisions`;
  if (rest === "/todos") return `${team}/decisions?view=todo`;
  if (rest === "/issues") return `${team}/decisions?view=open`;
  if (rest === "/settings") return `${team}/settings`;
  if (rest === "/members") return `${team}/settings/members`;
  if (rest === "/docs") return `${team}/settings/integrations`;
  const one = rest.match(/^\/(?:sessions)\/([^/]+)$/);
  if (one) return `${team}/meetings/${one[1]}`;
  const node = rest.match(/^\/(?:n|issues)\/([^/]+)$/);
  if (node) return `${team}/decisions/${node[1]}`;
  return null; // ask, briefing, c, history, record, state: 새 화면에 아직 없음
}
