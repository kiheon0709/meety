"use client";
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { cn } from "./cn";

export type ToastTone = "plain" | "ok" | "warn" | "danger";
type ToastItem = { id: number; text: string; tone: ToastTone; action?: { label: string; onClick: () => void } };

const Ctx = createContext<(text: string, opts?: { tone?: ToastTone; action?: ToastItem["action"] }) => void>(() => {});
export const useToast = () => useContext(Ctx);

// 아래 가운데에 4초. 화면 읽기 프로그램에는 aria-live로 읽힌다.
export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const seq = useRef(0);
  const push = useCallback((text: string, opts?: { tone?: ToastTone; action?: ToastItem["action"] }) => {
    const id = ++seq.current;
    setItems((xs) => [...xs.slice(-2), { id, text, tone: opts?.tone ?? "plain", action: opts?.action }]);
  }, []);
  const drop = useCallback((id: number) => setItems((xs) => xs.filter((x) => x.id !== id)), []);
  return (
    <Ctx.Provider value={push}>
      {children}
      <div aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-[calc(76px+env(safe-area-inset-bottom))] z-[60] flex flex-col items-center gap-2 px-4 lg:bottom-6">
        {items.map((t) => (
          <ToastView key={t.id} item={t} onDone={() => drop(t.id)} />
        ))}
      </div>
    </Ctx.Provider>
  );
}

const DOT: Record<ToastTone, string> = { plain: "bg-ink-3", ok: "bg-ok", warn: "bg-warn", danger: "bg-danger" };

export function ToastView({ item, onDone }: { item: ToastItem; onDone?: () => void }) {
  useEffect(() => {
    if (!onDone) return;
    const t = setTimeout(onDone, 4000);
    return () => clearTimeout(t);
  }, [onDone]);
  return (
    <div role="status" className="toast-in pointer-events-auto flex min-h-12 w-full max-w-sm items-center gap-3 rounded-control bg-surface px-4 py-2.5 text-label text-ink shadow-float">
      <span aria-hidden className={cn("h-2 w-2 shrink-0 rounded-full", DOT[item.tone])} />
      <span className="flex-1">{item.text}</span>
      {item.action && (
        <button type="button" className="-mr-1 h-9 rounded-[8px] px-2 font-semibold text-brand hover:bg-brand-soft" onClick={item.action.onClick}>
          {item.action.label}
        </button>
      )}
    </div>
  );
}
