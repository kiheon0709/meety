"use client";
import { useId } from "react";
import { cn } from "./cn";

const CONTROL =
  "w-full rounded-control border border-line bg-surface px-3.5 text-body text-ink placeholder:text-ink-3 transition-colors duration-[var(--dur-fast)] hover:border-line-strong focus:border-brand focus:outline-none focus-visible:outline-none focus:ring-2 focus:ring-[color-mix(in_oklab,var(--brand)_25%,transparent)] disabled:opacity-50 aria-[invalid=true]:border-danger";

type FieldProps = { label: string; help?: string; error?: string; hideLabel?: boolean; className?: string };

function Frame({ id, label, help, error, hideLabel, className, children }: FieldProps & { id: string; children: React.ReactNode }) {
  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <label htmlFor={id} className={cn("text-label text-ink", hideLabel && "sr-only")}>
        {label}
      </label>
      {children}
      {error ? (
        <p id={`${id}-msg`} className="text-caption text-danger">
          {error}
        </p>
      ) : help ? (
        <p id={`${id}-msg`} className="text-caption text-ink-3">
          {help}
        </p>
      ) : null}
    </div>
  );
}

export function Input({ label, help, error, hideLabel, className, ...rest }: FieldProps & React.InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  return (
    <Frame id={rest.id ?? id} label={label} help={help} error={error} hideLabel={hideLabel} className={className}>
      <input id={rest.id ?? id} className={cn(CONTROL, "h-12")} aria-invalid={!!error || undefined} aria-describedby={error || help ? `${rest.id ?? id}-msg` : undefined} {...rest} />
    </Frame>
  );
}

export function Textarea({ label, help, error, hideLabel, className, ...rest }: FieldProps & React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const id = useId();
  return (
    <Frame id={rest.id ?? id} label={label} help={help} error={error} hideLabel={hideLabel} className={className}>
      <textarea id={rest.id ?? id} className={cn(CONTROL, "min-h-24 py-3 leading-[1.6]")} aria-invalid={!!error || undefined} aria-describedby={error || help ? `${rest.id ?? id}-msg` : undefined} {...rest} />
    </Frame>
  );
}

export function Select({ label, help, error, hideLabel, className, children, ...rest }: FieldProps & React.SelectHTMLAttributes<HTMLSelectElement>) {
  const id = useId();
  return (
    <Frame id={rest.id ?? id} label={label} help={help} error={error} hideLabel={hideLabel} className={className}>
      <select id={rest.id ?? id} className={cn(CONTROL, "h-12 appearance-none bg-[length:16px] bg-[right_12px_center] bg-no-repeat pr-10")} style={{ backgroundImage: CHEVRON }} aria-invalid={!!error || undefined} {...rest}>
        {children}
      </select>
    </Frame>
  );
}
const CHEVRON = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='%23636b67' stroke-width='1.6'%3E%3Cpath d='M4 6l4 4 4-4'/%3E%3C/svg%3E")`;
