// 팀 화면 메뉴. 폰은 아래 탭, 데스크톱은 왼쪽 메뉴. 순서와 이름은 여기서만 정한다.
export type NavKey = "meetings" | "decisions" | "settings";
export const NAV: { key: NavKey; label: string; path: string }[] = [
  { key: "meetings", label: "회의", path: "" },
  { key: "decisions", label: "결정", path: "/decisions" },
  { key: "settings", label: "설정", path: "/settings" },
];

// 지금 주소가 어느 메뉴에 속하는지
export function activeNav(pathname: string, teamId: string): NavKey {
  const rest = pathname.replace(`/t/${teamId}`, "");
  if (rest.startsWith("/decisions")) return "decisions";
  if (rest.startsWith("/settings")) return "settings";
  return "meetings";
}

// 껍데기(메뉴)를 숨기는 화면: 회의 중은 화면 전체를 쓴다. 회의 준비는 폰에서 아래 탭 대신 시작 버튼을 고정한다.
export function chromeOf(pathname: string): { shell: boolean; tabBar: boolean } {
  if (/\/meetings\/[^/]+\/(live|watch)$/.test(pathname)) return { shell: false, tabBar: false }; // 회의 중 화면 (호스트, 같이 보기)
  if (/\/meetings\/new$/.test(pathname)) return { shell: true, tabBar: false };
  return { shell: true, tabBar: true };
}
