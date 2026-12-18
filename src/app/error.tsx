"use client";
import { Button, ButtonLink, ErrorState } from "@/components/ds";

// 화면이 깨졌을 때. 기록은 이미 저장돼 있으니 잃는 건 없다.
export default function ErrorPage({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="mx-auto max-w-md px-5 py-20">
      <ErrorState
        title="화면을 그리다가 멈췄어요"
        action={
          <>
            <Button onClick={reset}>다시 열기</Button>
            <ButtonLink href="/" variant="secondary">
              처음으로
            </ButtonLink>
          </>
        }
      />
    </div>
  );
}
