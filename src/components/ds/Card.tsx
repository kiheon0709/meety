import Link from "next/link";
import { cn } from "./cn";

// 기본은 테두리 카드. 그림자는 떠 있는 것(시트, 토스트)에만 쓴다.
export function Card({ className, as: Tag = "div", ...rest }: React.HTMLAttributes<HTMLElement> & { as?: "div" | "section" | "article" | "li" }) {
  return <Tag className={cn("rounded-card border border-line bg-surface", className)} {...rest} />;
}

export function CardLink({ className, ...rest }: React.ComponentProps<typeof Link>) {
  return <Link className={cn("block rounded-card border border-line bg-surface transition-colors duration-[var(--dur-fast)] hover:border-line-strong hover:bg-surface-2/40", className as string)} {...rest} />;
}

// 칸 제목: 평범한 소제목 + 오른쪽 동작
export function SectionHead({ title, action, className, id }: { title: React.ReactNode; action?: React.ReactNode; className?: string; id?: string }) {
  return (
    <div className={cn("mb-3 flex min-h-9 items-center justify-between gap-3", className)}>
      <h2 id={id} className="text-title-3 text-ink">
        {title}
      </h2>
      {action}
    </div>
  );
}
