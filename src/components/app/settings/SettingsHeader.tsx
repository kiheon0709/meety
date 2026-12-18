import { PageHeader } from "../TeamShell";

export function SettingsHeader({ teamId, title, sub }: { teamId: string; title: string; sub?: string }) {
  return <PageHeader back={{ href: `/t/${teamId}/settings`, label: "설정" }} title={title} sub={sub} />;
}

// 팀장만 바꿀 수 있는 곳에 다는 한 줄
export function OwnerOnly() {
  return <p className="mb-4 rounded-control bg-surface-2 px-4 py-3 text-caption text-ink-2">팀장만 바꿀 수 있어요. 보기만 할 수 있어요.</p>;
}
