import Link from "next/link";
import { cn } from "@/components/ds";

// 주소로 바뀌는 탭(보기 고르기). 지금 보기는 aria-current.
export function LinkTabs({ items, value, label }: { items: { key: string; label: string; href: string; count?: number }[]; value: string; label: string }) {
  return (
    <nav aria-label={label} className="no-scrollbar -mx-5 mb-6 flex gap-1 overflow-x-auto border-b border-line px-5 lg:mx-0 lg:px-0">
      {items.map((t) => {
        const on = t.key === value;
        return (
          <Link
            key={t.key}
            href={t.href}
            aria-current={on ? "page" : undefined}
            className={cn("-mb-px flex h-11 shrink-0 items-center gap-1.5 border-b-2 px-3 text-label transition-colors", on ? "border-ink text-ink" : "border-transparent text-ink-3 hover:text-ink-2")}
          >
            {t.label}
            {t.count !== undefined && <span className={cn("tabular-nums text-micro", on ? "text-ink-2" : "text-ink-3")}>{t.count}</span>}
          </Link>
        );
      })}
    </nav>
  );
}
