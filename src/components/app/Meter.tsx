import { cn } from "@/components/ds";

// 쓴 양 / 한도 막대. 80%를 넘으면 주황, 다 쓰면 빨강. 글로도 같이 적는다.
export function Meter({ label, used, limit, text }: { label: string; used: number; limit: number; text: string }) {
  const pct = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  const tone = pct >= 100 ? "bg-danger" : pct >= 80 ? "bg-warn" : "bg-brand";
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-label text-ink">{label}</span>
        <span className="text-caption tabular-nums text-ink-2">{text}</span>
      </div>
      <div role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={limit} aria-valuenow={used} aria-valuetext={text} className="mt-2 h-2 overflow-hidden rounded-full bg-surface-3">
        <div className={cn("h-full rounded-full", tone)} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}
