import { cn } from "./cn";
import { MeetyFace } from "./MeetyFace";

// 사람 아바타: 색 없이 이니셜. 미티는 MeetyFace를 쓴다.
export function Avatar({ name, size = 32, className }: { name: string; size?: number; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn("inline-flex shrink-0 items-center justify-center rounded-full border border-line bg-surface-2 font-semibold text-ink-2", className)}
      style={{ width: size, height: size, fontSize: Math.max(11, Math.round(size * 0.4)) }}
    >
      {name.slice(0, 1)}
    </span>
  );
}

export function AvatarStack({ names, max = 4, size = 28 }: { names: string[]; max?: number; size?: number }) {
  const shown = names.slice(0, max);
  const rest = names.length - shown.length;
  return (
    <span className="inline-flex items-center" role="img" aria-label={names.join(", ")}>
      {shown.map((n, i) => (
        <Avatar key={n + i} name={n} size={size} className={cn(i > 0 && "-ml-1.5", "ring-2 ring-surface")} />
      ))}
      {rest > 0 && <span className="ml-1.5 text-caption text-ink-3">+{rest}</span>}
    </span>
  );
}

export type BadgeTone = "neutral" | "brand" | "warn" | "ok" | "danger";
const TONE: Record<BadgeTone, string> = {
  neutral: "bg-surface-2 text-ink-2",
  brand: "bg-brand-soft text-brand",
  warn: "bg-warn-soft text-warn",
  ok: "bg-ok-soft text-ok",
  danger: "bg-danger-soft text-danger",
};
// 꼬리표: 상태를 글자로. 점은 선택.
export function Badge({ tone = "neutral", dot, children, className }: { tone?: BadgeTone; dot?: boolean; children: React.ReactNode; className?: string }) {
  return (
    <span className={cn("inline-flex h-6 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-tag px-2 text-micro", TONE[tone], className)}>
      {dot && <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-current" />}
      {children}
    </span>
  );
}

// 켜기/끄기
export function Toggle({ checked, onChange, label, className, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; className?: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn("relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors duration-[var(--dur)] disabled:opacity-45", checked ? "bg-brand" : "bg-line-strong", className)}
    >
      <span aria-hidden className={cn("h-6 w-6 rounded-full bg-white shadow-sm transition-transform duration-[var(--dur)] ease-[var(--ease)]", checked ? "translate-x-[22px]" : "translate-x-0.5")} />
    </button>
  );
}

// 빈 화면: 미티 얼굴 하나 + 한 줄 + 버튼 하나
export function EmptyState({ title, body, action, face = true, className, heading }: { title: string; body?: string; action?: React.ReactNode; face?: boolean; className?: string; heading?: "h1" | "h2" }) {
  const Title = heading ?? "p"; // 화면에 제목이 이것뿐이면(없음 화면 등) h1로
  return (
    <div className={cn("flex flex-col items-center px-6 py-12 text-center", className)}>
      {face && <MeetyFace size={64} className="mb-4" />}
      <Title className="text-title-3 text-ink">{title}</Title>
      {body && <p className="mt-1.5 max-w-sm text-body text-ink-2">{body}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

// 로딩: 뼈대
export function Skeleton({ className }: { className?: string }) {
  return <span aria-hidden className={cn("skeleton block rounded-[8px] bg-surface-2", className)} />;
}

export function Spinner({ label = "불러오는 중", className }: { label?: string; className?: string }) {
  return (
    <span role="status" className={cn("inline-flex items-center gap-2 text-caption text-ink-3", className)}>
      <span aria-hidden className="h-4 w-4 animate-spin rounded-full border-2 border-line-strong border-t-brand motion-reduce:animate-none" />
      <span className="sr-only">{label}</span>
    </span>
  );
}

// 숫자 하나 + 이름 (회의 뒤 요약 칸)
export function Stat({ label, value, tone }: { label: string; value: React.ReactNode; tone?: "warn" }) {
  return (
    <div className="min-w-0">
      <div className={cn("text-title-2 tabular-nums", tone === "warn" ? "text-warn" : "text-ink")}>{value}</div>
      <div className="text-caption text-ink-3">{label}</div>
    </div>
  );
}

// 불러오기 실패: 무엇이 안 됐는지 한 줄 + 다시 시도. 저장된 건 그대로라는 걸 먼저 말한다.
export function ErrorState({ title = "불러오지 못했어요", body = "저장된 내용은 그대로예요. 잠시 뒤 다시 해 주세요.", action, className }: { title?: string; body?: string; action?: React.ReactNode; className?: string }) {
  return (
    <div role="alert" className={cn("flex flex-col items-center px-6 py-12 text-center", className)}>
      <span aria-hidden className="mb-4 inline-flex h-12 w-12 items-center justify-center rounded-full bg-danger-soft text-title-2 text-danger">
        !
      </span>
      <p className="text-title-3 text-ink">{title}</p>
      <p className="mt-1.5 max-w-sm text-body text-ink-2">{body}</p>
      {action && <div className="mt-5 flex gap-2">{action}</div>}
    </div>
  );
}
