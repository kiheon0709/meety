"use client";
import { useEffect, useRef } from "react";
import { X } from "lucide-react";
import { cn } from "./cn";

// 시트: 폰은 아래에서 올라오고, 데스크톱(sm 이상)은 오른쪽에서 나온다.
// 브라우저 <dialog>를 써서 포커스 가두기, Esc 닫기, 바깥 비활성화를 그대로 얻는다.
export function Sheet({ open, onClose, title, children, footer, side = "auto", className }: { open: boolean; onClose: () => void; title: string; children: React.ReactNode; footer?: React.ReactNode; side?: "auto" | "bottom"; className?: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal?.();
    if (!open && d.open) d.close?.();
  }, [open]);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onClose={onClose}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === ref.current) onClose(); // 바깥(배경) 누름
      }}
      className={cn(
        "sheet m-0 max-h-[90dvh] w-full max-w-none bg-surface p-0 text-ink backdrop:bg-[var(--scrim)]",
        "fixed inset-x-0 bottom-0 top-auto rounded-t-sheet",
        side === "auto" && "sm:inset-y-0 sm:left-auto sm:right-0 sm:top-0 sm:h-dvh sm:max-h-none sm:w-[420px] sm:rounded-none sm:rounded-l-sheet",
        className,
      )}
    >
      <div className="flex max-h-[inherit] flex-col sm:h-full">
        <div className={cn("mx-auto mt-2 h-1 w-9 rounded-full bg-line-strong", side === "auto" && "sm:hidden")} aria-hidden />
        <header className="flex items-center justify-between gap-3 px-5 pb-2 pt-3">
          {/* 열리면 제목에 먼저 포커스 (닫기 버튼에 테두리가 바로 생기지 않게, 화면 읽기는 제목부터) */}
          <h2 autoFocus tabIndex={-1} className="text-title-3 outline-none">
            {title}
          </h2>
          <button type="button" onClick={onClose} aria-label="닫기" className="-mr-1 inline-flex h-11 w-11 items-center justify-center rounded-control text-ink-2 hover:bg-surface-2">
            <X className="h-5 w-5" aria-hidden />
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-[max(20px,env(safe-area-inset-bottom))]">{children}</div>
        {footer && <footer className="border-t border-line px-5 py-3 pb-[max(12px,env(safe-area-inset-bottom))]">{footer}</footer>}
      </div>
    </dialog>
  );
}
