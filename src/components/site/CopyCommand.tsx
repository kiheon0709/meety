"use client";
// 디스코드 명령을 눌러서 복사. 복사가 막힌 브라우저면 글자를 길게 눌러 복사하게 둔다(글자는 고를 수 있게).
import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { cn } from "@/components/ds";

export function CopyCommand({ cmd, className }: { cmd: string; className?: string }) {
  const [done, setDone] = useState(false);
  const copy = () =>
    void navigator.clipboard?.writeText(cmd).then(
      () => {
        setDone(true);
        setTimeout(() => setDone(false), 1600);
      },
      () => {},
    );
  return (
    <span className={cn("inline-flex h-11 items-center overflow-hidden rounded-control border border-line-strong bg-surface", className)}>
      <code className="select-all px-3.5 font-sans text-[16px] font-semibold text-ink">{cmd}</code>
      <button type="button" onClick={copy} aria-label={`${cmd} 복사`} className="inline-flex h-full items-center gap-1.5 border-l border-line px-3 text-label text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink">
        {done ? <Check className="size-4 text-ok" aria-hidden /> : <Copy className="size-4" aria-hidden />}
        <span aria-live="polite">{done ? "복사함" : "복사"}</span>
      </button>
    </span>
  );
}
