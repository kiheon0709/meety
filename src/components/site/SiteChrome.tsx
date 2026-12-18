// 첫 화면과 사용법 화면이 같이 쓰는 위 막대와 아래 띠. 로그인 없이 보는 화면용.
import Link from "next/link";
import { ChevronDown } from "lucide-react";
import { ButtonLink, Wordmark, cn } from "@/components/ds";
import { BRAND } from "@/lib/brand";

export function SiteHeader({ current }: { current?: "guide" }) {
  return (
    <header className="glass hairline-b sticky top-0 z-30">
      <div className="mx-auto flex h-14 max-w-[1080px] items-center justify-between gap-2 px-4 sm:h-16 sm:px-6 lg:px-8">
        <Link href="/" aria-label="미티 처음으로" className="flex h-11 items-center rounded-control">
          <Wordmark />
        </Link>
        <nav aria-label="사이트" className="flex items-center gap-0.5 sm:gap-1">
          <Link
            href="/guide"
            aria-current={current === "guide" ? "page" : undefined}
            className={cn("inline-flex h-11 items-center rounded-control px-2.5 text-label sm:px-3", current === "guide" ? "text-ink" : "text-ink-2 hover:text-ink")}
          >
            사용법
          </Link>
          <Link href="/login" className="inline-flex h-11 items-center rounded-control px-2.5 text-label text-ink-2 hover:text-ink sm:px-3">
            로그인
          </Link>
          <ButtonLink href="/signup" size="sm" className="ml-1 h-10">
            시작하기
          </ButtonLink>
        </nav>
      </div>
    </header>
  );
}

export function SiteFooter() {
  return (
    <footer className="border-t border-line">
      <div className="mx-auto flex max-w-[1080px] flex-col gap-4 px-5 py-10 text-caption text-ink-3 sm:flex-row sm:items-center sm:justify-between sm:px-6 lg:px-8">
        <div className="flex items-center gap-3">
          <Wordmark size={20} className="text-label text-ink-2" />
          <span>{BRAND.tagline}</span>
        </div>
        <nav aria-label="아래 메뉴" className="-ml-2 flex gap-1 sm:ml-0">
          <Link href="/guide" className="inline-flex h-11 items-center px-2 hover:text-ink">
            사용법
          </Link>
          <Link href="/login" className="inline-flex h-11 items-center px-2 hover:text-ink">
            로그인
          </Link>
          <Link href="/signup" className="inline-flex h-11 items-center px-2 hover:text-ink">
            가입
          </Link>
        </nav>
      </div>
    </footer>
  );
}

// 접었다 펴기: 브라우저 <details>라 키보드(Tab, Enter, Space)와 화면 읽기가 그대로 된다
export function Fold({ q, children, id }: { q: string; children: React.ReactNode; id?: string }) {
  return (
    <details id={id} className="site-fold group border-b border-line last:border-b-0">
      <summary className="flex min-h-14 cursor-pointer list-none items-center justify-between gap-4 py-4 text-left text-[16px] font-medium text-ink sm:text-[17px]">
        {q}
        <ChevronDown aria-hidden className="size-5 shrink-0 text-ink-3 transition-transform duration-[var(--dur)] ease-[var(--ease)] group-open:rotate-180 motion-reduce:transition-none" />
      </summary>
      <div className="pb-5 pr-9 text-body text-ink-2">{children}</div>
    </details>
  );
}
