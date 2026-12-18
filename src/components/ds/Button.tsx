import Link from "next/link";
import { forwardRef } from "react";
import { cn } from "./cn";

export type ButtonVariant = "primary" | "secondary" | "quiet" | "danger";
export type ButtonSize = "sm" | "md" | "lg";

const VARIANT: Record<ButtonVariant, string> = {
  primary: "bg-brand text-brand-ink hover:bg-brand-hover",
  secondary: "bg-surface text-ink border border-line-strong hover:bg-surface-2",
  quiet: "text-ink-2 hover:text-ink hover:bg-surface-2",
  danger: "bg-surface text-danger border border-line-strong hover:bg-danger-soft",
};
// 누르는 곳은 최소 44px. sm(36)은 표 안이나 줄 끝처럼 둘레에 여유가 있는 곳만.
const SIZE: Record<ButtonSize, string> = {
  sm: "h-9 px-3 text-label gap-1.5",
  md: "h-11 px-4 text-label gap-2",
  lg: "h-13 px-5 text-[16px] font-semibold gap-2",
};

export function buttonClass({ variant = "primary", size = "md", block = false, className }: { variant?: ButtonVariant; size?: ButtonSize; block?: boolean; className?: string } = {}) {
  return cn(
    "inline-flex shrink-0 select-none items-center justify-center whitespace-nowrap rounded-control font-medium",
    "transition-colors duration-[var(--dur-fast)] ease-[var(--ease)] active:opacity-80",
    "disabled:pointer-events-none disabled:opacity-45 aria-disabled:pointer-events-none aria-disabled:opacity-45",
    VARIANT[variant],
    SIZE[size],
    block && "w-full",
    className,
  );
}

type Common = { variant?: ButtonVariant; size?: ButtonSize; block?: boolean; loading?: boolean };

export const Button = forwardRef<HTMLButtonElement, React.ButtonHTMLAttributes<HTMLButtonElement> & Common>(function Button(
  { variant, size, block, loading, className, children, disabled, type = "button", ...rest },
  ref,
) {
  return (
    <button ref={ref} type={type} className={buttonClass({ variant, size, block, className })} disabled={disabled || loading} aria-busy={loading || undefined} {...rest}>
      {loading && <Spin />}
      {children}
    </button>
  );
});

export function ButtonLink({ href, variant, size, block, className, children, ...rest }: React.ComponentProps<typeof Link> & Common) {
  return (
    <Link href={href} className={buttonClass({ variant, size, block, className: className as string | undefined })} {...rest}>
      {children}
    </Link>
  );
}

// 글자 없이 그림만 있는 버튼. aria-label 필수.
export function IconButton({ label, className, children, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button type="button" aria-label={label} title={label} className={cn("inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-control text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink", className)} {...rest}>
      {children}
    </button>
  );
}

function Spin() {
  return <span aria-hidden className="h-4 w-4 animate-spin rounded-full border-2 border-current border-r-transparent motion-reduce:animate-none" />;
}
