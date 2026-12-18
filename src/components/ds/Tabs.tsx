"use client";
import { useId, useRef } from "react";
import { cn } from "./cn";

export type TabItem<K extends string> = { key: K; label: React.ReactNode; count?: number };

// 본문 안 밑줄 탭. 화살표 왼쪽/오른쪽, Home/End로 옮긴다 (WAI-ARIA tabs).
// 탭 판(panel)은 부르는 쪽이 그린다: <div role="tabpanel" id={panelId(key)} aria-labelledby={tabId(key)}>
export function Tabs<K extends string>({ items, value, onChange, label, className, idBase }: { items: TabItem<K>[]; value: K; onChange: (k: K) => void; label: string; className?: string; idBase?: string }) {
  const auto = useId();
  const base = idBase ?? auto;
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const move = (i: number) => {
    const n = (i + items.length) % items.length;
    refs.current[n]?.focus();
    onChange(items[n].key);
  };
  return (
    <div role="tablist" aria-label={label} className={cn("flex gap-1 overflow-x-auto border-b border-line [scrollbar-width:none]", className)}>
      {items.map((t, i) => {
        const on = t.key === value;
        return (
          <button
            key={t.key}
            ref={(el) => {
              refs.current[i] = el;
            }}
            role="tab"
            type="button"
            id={`${base}-tab-${t.key}`}
            aria-selected={on}
            aria-controls={`${base}-panel-${t.key}`}
            tabIndex={on ? 0 : -1}
            onClick={() => onChange(t.key)}
            onKeyDown={(e) => {
              if (e.key === "ArrowRight") move(i + 1);
              else if (e.key === "ArrowLeft") move(i - 1);
              else if (e.key === "Home") move(0);
              else if (e.key === "End") move(items.length - 1);
              else return;
              e.preventDefault();
            }}
            className={cn(
              "relative -mb-px flex h-11 shrink-0 items-center gap-1.5 border-b-2 px-3 text-label transition-colors",
              on ? "border-ink text-ink" : "border-transparent text-ink-3 hover:text-ink-2",
            )}
          >
            {t.label}
            {t.count !== undefined && <span className={cn("tabular-nums text-micro", on ? "text-ink-2" : "text-ink-3")}>{t.count}</span>}
          </button>
        );
      })}
    </div>
  );
}

export const tabPanelProps = (base: string, key: string) => ({ role: "tabpanel" as const, id: `${base}-panel-${key}`, "aria-labelledby": `${base}-tab-${key}`, tabIndex: 0 });

// 둘셋 중 하나 고르기 (보기 바꾸기, 회의 종류)
export function Segmented<K extends string>({ items, value, onChange, label, className }: { items: { key: K; label: React.ReactNode }[]; value: K; onChange: (k: K) => void; label: string; className?: string }) {
  return (
    <div role="radiogroup" aria-label={label} className={cn("inline-flex rounded-control bg-surface-2 p-1", className)}>
      {items.map((it) => {
        const on = it.key === value;
        return (
          <button
            key={it.key}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onChange(it.key)}
            className={cn("h-9 flex-1 rounded-[9px] px-3 text-label transition-colors", on ? "bg-surface text-ink shadow-[0_0_0_1px_var(--line)]" : "text-ink-3 hover:text-ink-2")}
          >
            {it.label}
          </button>
        );
      })}
    </div>
  );
}
