import { useId } from "react";
import { cn } from "./cn";

// 미티 2D 얼굴: 3D 마스코트(틸 무광 점토 젤리, 눈 둘)와 같은 모양을 평면으로.
// 쓰는 곳은 정해져 있다: 미티가 한 말과 한 일 옆(24~32), 빈 화면(64~96), 로고(24). docs/plan/design-direction.md §2.
export function MeetyFace({ size = 28, className, title }: { size?: number; className?: string; title?: string }) {
  const id = useId().replace(/:/g, "");
  return (
    <svg viewBox="0 0 48 48" width={size} height={size} className={cn("shrink-0", className)} role={title ? "img" : undefined} aria-label={title} aria-hidden={title ? undefined : true}>
      <defs>
        <radialGradient id={`${id}b`} cx="0.36" cy="0.28" r="0.85">
          <stop offset="0" stopColor="#5fd9c9" />
          <stop offset="0.5" stopColor="#14b8a6" />
          <stop offset="1" stopColor="#0e9486" />
        </radialGradient>
      </defs>
      <path d="M24 5.5c10.2 0 17.5 8.3 17.5 18.6 0 10-7.9 17.4-17.5 17.4S6.5 34.1 6.5 24.1C6.5 13.8 13.8 5.5 24 5.5z" fill={`url(#${id}b)`} />
      <ellipse cx="18.6" cy="25" rx="2.5" ry="3.4" fill="#10201e" />
      <ellipse cx="29.4" cy="25" rx="2.5" ry="3.4" fill="#10201e" />
      <circle cx="19.4" cy="23.7" r="0.85" fill="#fff" opacity="0.9" />
      <circle cx="30.2" cy="23.7" r="0.85" fill="#fff" opacity="0.9" />
    </svg>
  );
}

// 로고: 얼굴 + 이름
export function Wordmark({ className, size = 24 }: { className?: string; size?: number }) {
  return (
    <span className={cn("inline-flex items-center gap-2 text-[17px] font-bold tracking-[-0.02em] text-ink", className)}>
      <MeetyFace size={size} />
      미티
    </span>
  );
}
