import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { cn } from "./cn";

// 무리로 묶인 줄 목록. 폰 설정 화면처럼 테두리 상자 안에 줄을 나눔선으로.
export function ListGroup({ title, children, className, footer }: { title?: string; children: React.ReactNode; className?: string; footer?: React.ReactNode }) {
  return (
    <section className={className}>
      {title && <h2 className="mb-2 px-1 text-caption font-medium text-ink-3">{title}</h2>}
      <ul className="divide-y divide-line overflow-hidden rounded-card border border-line bg-surface">{children}</ul>
      {footer && <p className="mt-2 px-1 text-caption text-ink-3">{footer}</p>}
    </section>
  );
}

type RowProps = {
  title: React.ReactNode;
  sub?: React.ReactNode;
  lead?: React.ReactNode;
  trail?: React.ReactNode;
  href?: string;
  onClick?: () => void;
  className?: string;
};

export function ListRow({ title, sub, lead, trail, href, onClick, className }: RowProps) {
  const body = (
    <>
      {lead && <span className="shrink-0">{lead}</span>}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-body font-medium text-ink">{title}</span>
        {sub && <span className="mt-0.5 block truncate text-caption text-ink-3">{sub}</span>}
      </span>
      {trail && <span className="shrink-0 text-caption text-ink-2">{trail}</span>}
      {(href || onClick) && <ChevronRight aria-hidden className="h-4 w-4 shrink-0 text-ink-3" />}
    </>
  );
  const cls = cn("flex min-h-14 w-full items-center gap-3 px-4 py-3 text-left", (href || onClick) && "transition-colors hover:bg-surface-2/60", className);
  return (
    <li>
      {href ? (
        <Link href={href} className={cls}>
          {body}
        </Link>
      ) : onClick ? (
        <button type="button" onClick={onClick} className={cls}>
          {body}
        </button>
      ) : (
        <div className={cls}>{body}</div>
      )}
    </li>
  );
}
