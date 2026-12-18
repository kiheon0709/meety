import { Skeleton } from "@/components/ds";

// 팀 화면 불러오는 동안: 제목 한 줄 + 카드 몇 장 모양
export function PageSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="mx-auto w-full max-w-[1120px] px-5 lg:px-10" aria-busy="true" aria-live="polite">
      <span className="sr-only">불러오는 중</span>
      <div className="mb-6 pt-4 lg:mb-8 lg:pt-10">
        <Skeleton className="h-8 w-40" />
        <Skeleton className="mt-3 h-4 w-56" />
      </div>
      <div className="space-y-3">
        {Array.from({ length: rows }, (_, i) => (
          <div key={i} className="rounded-card border border-line bg-surface p-5">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="mt-3 h-5 w-3/4" />
            <Skeleton className="mt-2 h-4 w-1/2" />
          </div>
        ))}
      </div>
    </div>
  );
}
