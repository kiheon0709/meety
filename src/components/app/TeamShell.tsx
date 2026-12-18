"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { CalendarDays, GitCommitVertical, Settings } from "lucide-react";
import { Wordmark, cn } from "@/components/ds";
import type { TeamTime } from "@/lib/client-api";
import { QuickStart } from "./QuickStart";
import { ToastProvider } from "@/components/ds";
import { NAV, activeNav, chromeOf, type NavKey } from "./nav";

const ICON: Record<NavKey, typeof CalendarDays> = { meetings: CalendarDays, decisions: GitCommitVertical, settings: Settings };

export function TeamShell({ team, me, children }: { team: { id: string; name: string; teamTime?: TeamTime | null }; me: { name: string; owner: boolean }; children: React.ReactNode }) {
  const pathname = usePathname() ?? "";
  const active = activeNav(pathname, team.id);
  const chrome = chromeOf(pathname);
  const base = `/t/${team.id}`;
  if (!chrome.shell) return <ToastProvider>{children}</ToastProvider>;
  return (
    <ToastProvider>
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[70] focus:rounded-control focus:bg-surface focus:px-4 focus:py-2 focus:shadow-float">
        본문으로 건너뛰기
      </a>
      <div className="min-h-dvh lg:grid lg:grid-cols-[248px_1fr]">
        {/* 데스크톱 왼쪽 메뉴 */}
        <aside aria-label="팀" className="hidden border-r border-line bg-surface lg:sticky lg:top-0 lg:flex lg:h-dvh lg:flex-col lg:px-4 lg:py-5">
          <Link href={base} className="mb-6 flex h-9 items-center px-2">
            <Wordmark />
          </Link>
          <div className="mb-4 px-2">
            <p className="text-micro text-ink-3">팀</p>
            <p className="truncate text-label font-semibold text-ink">{team.name}</p>
          </div>
          <QuickStart teamId={team.id} teamTime={team.teamTime} block compact className="mb-5" />
          <nav aria-label="팀 메뉴" className="flex flex-col gap-0.5">
            {NAV.map((n) => {
              const Icon = ICON[n.key];
              const on = n.key === active;
              return (
                <Link
                  key={n.key}
                  href={base + n.path}
                  aria-current={on ? "page" : undefined}
                  className={cn("flex h-10 items-center gap-3 rounded-[10px] px-3 text-label transition-colors", on ? "bg-surface-2 text-ink" : "text-ink-2 hover:bg-surface-2/60 hover:text-ink")}
                >
                  <Icon className="h-[18px] w-[18px]" aria-hidden strokeWidth={on ? 2.2 : 1.8} />
                  {n.label}
                </Link>
              );
            })}
          </nav>
          <Link href={`${base}/settings/account`} className="mt-auto flex items-center gap-2.5 rounded-[10px] px-2 py-2 hover:bg-surface-2/60">
            <span aria-hidden className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-line bg-surface-2 text-caption font-semibold text-ink-2">
              {me.name.slice(0, 1)}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-label text-ink">{me.name}</span>
              <span className="block truncate text-micro text-ink-3">{me.owner ? "팀장" : "팀원"}</span>
            </span>
          </Link>
        </aside>

        <main id="main" className={cn("min-w-0", chrome.tabBar && "pb-[calc(64px+env(safe-area-inset-bottom))] lg:pb-0")}>
          {children}
        </main>
      </div>

      {/* 폰 아래 탭 */}
      {chrome.tabBar && (
        <nav aria-label="팀 메뉴" className="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-surface/95 pb-safe backdrop-blur lg:hidden">
          <ul className="mx-auto flex h-16 max-w-md">
            {NAV.map((n) => {
              const Icon = ICON[n.key];
              const on = n.key === active;
              return (
                <li key={n.key} className="flex-1">
                  <Link href={base + n.path} aria-current={on ? "page" : undefined} className={cn("flex h-full flex-col items-center justify-center gap-1 text-micro", on ? "text-ink" : "text-ink-3")}>
                    <Icon className="h-[22px] w-[22px]" aria-hidden strokeWidth={on ? 2.2 : 1.7} />
                    {n.label}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
      )}
    </ToastProvider>
  );
}

// 폰 화면 위 띠: 제목 + 오른쪽 동작. 데스크톱에서는 본문 제목으로 보인다.
export function PageHeader({ title, sub, action, back }: { title: React.ReactNode; sub?: React.ReactNode; action?: React.ReactNode; back?: { href: string; label: string } }) {
  return (
    <header className="mb-6 pt-4 lg:mb-8 lg:pt-10">
      {back && (
        <Link href={back.href} className="-ml-1 mb-2 inline-flex h-9 items-center gap-1 rounded-[8px] px-1 text-label text-ink-2 hover:text-ink">
          <span aria-hidden>‹</span> {back.label}
        </Link>
      )}
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-title-1 text-ink">{title}</h1>
          {sub && <p className="mt-1 text-body text-ink-2">{sub}</p>}
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </div>
    </header>
  );
}
